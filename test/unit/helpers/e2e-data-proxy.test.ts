import { decode, encode } from "@msgpack/msgpack";
import { createHttpClient, createRealtimeClient } from "@ably/pubsub-server";
import type * as Ably from "@ably/pubsub-server";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fromStored,
  proxyClientOptions,
  readDataCassette,
  startDataProxy,
  toStored,
  type DataProxy,
  type TimelineEvent,
} from "../../helpers/e2e-data-proxy.js";

const CONNECTED = 4;
const CLOSE = 7;
const CLOSED = 8;
const ATTACH = 10;
const ATTACHED = 11;
const MESSAGE = 15;
// Presence, publish, subscribe and presence-subscribe channel modes.
const ALL_MODES = 0xf_00_00;

interface FakeAbly {
  url: string;
  upgrades: string[];
  requests: string[];
  close(): Promise<void>;
}

interface Attached {
  socket: WebSocket;
  binary: boolean;
  channels: Set<string>;
}

let dir: string;
let upstream: FakeAbly;
const proxies: DataProxy[] = [];
const sockets: WebSocket[] = [];
const clients: Array<{ close(): void }> = [];

function pack(value: unknown, binary: boolean): Buffer | string {
  return binary ? Buffer.from(encode(value)) : JSON.stringify(value);
}

function unpack(data: RawData, binary: boolean): Record<string, unknown> {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data as Buffer);
  return (binary ? decode(buffer) : JSON.parse(buffer.toString())) as Record<
    string,
    unknown
  >;
}

function connectedFrame(connectionId: string, clientId?: string) {
  return {
    action: CONNECTED,
    connectionId,
    connectionDetails: {
      clientId,
      connectionKey: `${connectionId}!key`,
      maxIdleInterval: 15_000,
      connectionStateTtl: 120_000,
      maxMessageSize: 65_536,
      serverId: "fake",
    },
  };
}

function handleFakeFrame(
  live: Attached,
  everyone: Set<Attached>,
  frame: Record<string, unknown>,
): void {
  switch (frame.action) {
    case ATTACH: {
      live.channels.add(String(frame.channel));
      live.socket.send(
        pack(
          { action: ATTACHED, channel: frame.channel, flags: ALL_MODES },
          live.binary,
        ),
      );

      break;
    }
    case CLOSE: {
      live.socket.send(pack({ action: CLOSED }, live.binary));
      live.socket.close(1000);

      break;
    }
    case MESSAGE: {
      broadcast(everyone, String(frame.channel), frame.messages);

      break;
    }
    // No default
  }
}

function broadcast(
  everyone: Set<Attached>,
  channel: string,
  messages: unknown,
): void {
  for (const other of everyone) {
    if (!other.channels.has(channel)) continue;
    other.socket.send(
      pack(
        {
          action: MESSAGE,
          channel,
          id: "fakeconn:0",
          connectionId: "fakeconn",
          timestamp: 1_700_000_000_000,
          messages: [messages].flat(),
        },
        other.binary,
      ),
    );
  }
}

function handleFakeRequest(
  req: http.IncomingMessage,
  body: Buffer,
  everyone: Set<Attached>,
  res: http.ServerResponse,
): void {
  const binary = String(req.headers["content-type"]).includes("msgpack");
  const parsed = body.length > 0 ? unpack(body, binary) : null;
  const channel = /^\/channels\/([^/]+)\/messages/.exec(req.url ?? "");
  let reply: unknown = { ok: true };
  if (channel && req.method === "POST") {
    broadcast(everyone, decodeURIComponent(channel[1]!), parsed);
    reply = { serials: ["serial-1"] };
  } else if (req.url?.includes("/requestToken")) {
    reply = { token: "secret-token-value", keyName: "app.key" };
  }
  res
    .writeHead(201, {
      "content-type": binary ? "application/x-msgpack" : "application/json",
    })
    .end(pack(reply, binary));
}

async function startFakeAbly(): Promise<FakeAbly> {
  const upgrades: string[] = [];
  const requests: string[] = [];
  const everyone = new Set<Attached>();
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      requests.push(
        `${req.method} ${req.url} ${req.headers.authorization ?? ""}`,
      );
      handleFakeRequest(req, Buffer.concat(chunks), everyone, res);
    });
  });
  const wss = new WebSocketServer({ server });
  let count = 0;
  wss.on("connection", (socket, req) => {
    upgrades.push(req.url ?? "");
    const query = new URL(req.url ?? "/", "http://x").searchParams;
    const live: Attached = {
      socket,
      binary: query.get("format") === "msgpack",
      channels: new Set(),
    };
    everyone.add(live);
    socket.on("close", () => everyone.delete(live));
    socket.on("message", (data, isBinary) =>
      handleFakeFrame(live, everyone, unpack(data, isBinary)),
    );
    socket.send(
      pack(
        connectedFrame(`conn-${count++}`, query.get("clientId") ?? undefined),
        live.binary,
      ),
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    upgrades,
    requests,
    close: async () => {
      for (const c of wss.clients) c.terminate();
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

async function waitFor<T>(
  read: () => T | undefined,
  timeoutMs = 3000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
}

async function proxy(
  mode: "record" | "replay",
  cassette: string,
  extra: {
    stallMs?: number;
    idleMs?: number;
    log?: (line: string) => void;
  } = {},
): Promise<DataProxy> {
  const started = await startDataProxy({
    mode,
    cassettePath: path.join(dir, cassette),
    upstream: upstream.url,
    ...extra,
  });
  proxies.push(started);
  return started;
}

function writeCassette(name: string, events: TimelineEvent[]): void {
  fs.writeFileSync(
    path.join(dir, name),
    JSON.stringify({ version: 1, events }),
  );
}

interface Socket {
  socket: WebSocket;
  frames: Array<Record<string, unknown>>;
  closeCode?: number;
}

async function openSocket(url: string, query: string): Promise<Socket> {
  const socket = new WebSocket(`${url.replace("http", "ws")}/?${query}`);
  sockets.push(socket);
  const out: Socket = { socket, frames: [] };
  socket.on("message", (data, isBinary) =>
    out.frames.push(unpack(data, isBinary)),
  );
  socket.on("close", (code) => (out.closeCode = code));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return out;
}

function frameWith(socket: Socket, action: number) {
  return socket.frames.find((f) => f.action === action);
}

function track<T extends { close(): void }>(client: T): T {
  clients.push(client);
  return client;
}

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-data-proxy-"));
  upstream = await startFakeAbly();
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const s of sockets.splice(0)) s.terminate();
  for (const p of proxies.splice(0)) await p.stop();
  await upstream.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const subscriberTimeline: TimelineEvent[] = [
  { test: "(hooks)", type: "test" },
  { test: "t", type: "test" },
  { test: "t", type: "open", conn: 0, path: "/", query: { format: "json" } },
  {
    test: "t",
    type: "server",
    conn: 0,
    encoding: "json",
    frame: connectedFrame("rec-conn-0", "rec-client-aaaa1111"),
  },
  { test: "t", type: "open", conn: 1, path: "/", query: { format: "json" } },
  {
    test: "t",
    type: "server",
    conn: 1,
    encoding: "json",
    frame: connectedFrame("rec-conn-1"),
  },
  {
    test: "t",
    type: "client",
    conn: 0,
    encoding: "json",
    frame: {
      action: MESSAGE,
      channel: "chan-rec-1111",
      messages: [{ data: "payload-rec-1111" }],
    },
  },
  {
    test: "t",
    type: "server",
    conn: 1,
    encoding: "json",
    frame: {
      action: MESSAGE,
      channel: "chan-rec-1111",
      messages: [{ data: "payload-rec-1111", clientId: "rec-client-aaaa1111" }],
    },
  },
];

describe("e2e data proxy", () => {
  it("records one redacted timeline across REST and WebSockets", async () => {
    const rec = await proxy("record", "rec.json");
    rec.setTest("t");
    const ws = await openSocket(
      rec.url,
      "format=msgpack&key=app.key:superSecret&accessToken=tok-secret&clientId=c1",
    );
    await waitFor(() => frameWith(ws, CONNECTED));
    ws.socket.send(encode({ action: ATTACH, channel: "ch-1" }));
    await waitFor(() => frameWith(ws, ATTACHED));
    const res = await fetch(`${rec.url}/keys/app.key/requestToken`, {
      method: "POST",
      headers: {
        authorization: "Basic c2VjcmV0",
        "content-type": "application/json",
      },
      body: JSON.stringify({ keyName: "app.key", mac: "mac-secret" }),
    });
    expect(await res.json()).toEqual({
      token: "secret-token-value",
      keyName: "app.key",
    });
    ws.socket.close(1000);
    await waitFor(() => ws.closeCode);
    await rec.stop();

    expect(upstream.requests).toEqual([
      "POST /keys/app.key/requestToken Basic c2VjcmV0",
    ]);
    expect(upstream.upgrades[0]).toContain("key=app.key:superSecret");
    const { events } = readDataCassette(path.join(dir, "rec.json"));
    expect(events.map((e) => e.type)).toEqual([
      "test",
      "test",
      "open",
      "server",
      "client",
      "server",
      "request",
      "response",
      "close",
    ]);
    expect(events[2]).toMatchObject({
      test: "t",
      query: { key: "REDACTED", accessToken: "REDACTED", clientId: "c1" },
    });
    expect(events[4]).toMatchObject({
      encoding: "msgpack",
      frame: { action: ATTACH, channel: "ch-1" },
    });
    expect(events[6]).toMatchObject({ body: { mac: "REDACTED" } });
    expect(events[7]).toMatchObject({ body: { token: "REDACTED" } });
    const text = JSON.stringify(events);
    for (const secret of [
      "superSecret",
      "tok-secret",
      "mac-secret",
      "secret-token-value",
      "c2VjcmV0",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("replays REST from the cassette without the network", async () => {
    writeCassette("rest.json", [
      { test: "(hooks)", type: "test" },
      { test: "t", type: "test" },
      {
        test: "t",
        type: "request",
        id: 0,
        method: "POST",
        path: "/channels/chan-rec-1111/messages",
        encoding: "msgpack",
        body: { name: "e", data: "hello-rec-1111" },
      },
      {
        test: "t",
        type: "response",
        id: 0,
        status: 201,
        headers: { "content-type": "application/x-msgpack" },
        encoding: "msgpack",
        body: { channel: "chan-rec-1111", serials: ["s1"] },
      },
    ]);
    const replay = await proxy("replay", "rest.json");
    replay.setTest("t");
    const res = await fetch(`${replay.url}/channels/chan-live-2222/messages`, {
      method: "POST",
      headers: { "content-type": "application/x-msgpack" },
      body: encode({ name: "e", data: "hello-live-2222" }),
    });

    expect(res.status).toBe(201);
    expect(decode(Buffer.from(await res.arrayBuffer()))).toEqual({
      channel: "chan-live-2222",
      serials: ["s1"],
    });
    expect(upstream.requests).toEqual([]);
    expect(replay.takeMisses()).toEqual([]);
  });

  it("holds a frame for one socket until the input on another arrives, with this run's names", async () => {
    writeCassette("fanout.json", subscriberTimeline);
    const replay = await proxy("replay", "fanout.json");
    replay.setTest("t");
    const a = await openSocket(replay.url, "format=json&key=x:REDACTED");
    const b = await openSocket(replay.url, "format=json");
    await waitFor(() => frameWith(a, CONNECTED));
    await waitFor(() => frameWith(b, CONNECTED));
    await new Promise((r) => setTimeout(r, 200));
    expect(frameWith(b, MESSAGE)).toBeUndefined();

    a.socket.send(
      JSON.stringify({
        action: MESSAGE,
        channel: "chan-live-2222",
        messages: [{ data: "payload-live-2222" }],
      }),
    );
    const message = await waitFor(() => frameWith(b, MESSAGE));

    expect(message).toEqual({
      action: MESSAGE,
      channel: "chan-live-2222",
      messages: [
        { data: "payload-live-2222", clientId: "rec-client-aaaa1111" },
      ],
    });
    expect(upstream.upgrades).toEqual([]);
    expect(replay.takeMisses()).toEqual([]);
  });

  it("skips a recorded input that never arrives instead of deadlocking", async () => {
    writeCassette("stall.json", subscriberTimeline);
    const lines: string[] = [];
    const replay = await proxy("replay", "stall.json", {
      stallMs: 100,
      idleMs: 300,
      log: (line) => lines.push(line),
    });
    replay.setTest("t");
    await openSocket(replay.url, "format=json");
    const b = await openSocket(replay.url, "format=json");

    const message = await waitFor(() => frameWith(b, MESSAGE));

    expect(message.channel).toBe("chan-rec-1111");
    expect(lines.join("\n")).toContain(
      "skipped recorded frame action=15 channel=chan-rec-1111",
    );
  });

  it("waits for a slow input while nothing later has arrived", async () => {
    writeCassette("slow.json", subscriberTimeline);
    const lines: string[] = [];
    const replay = await proxy("replay", "slow.json", {
      stallMs: 100,
      idleMs: 5000,
      log: (line) => lines.push(line),
    });
    replay.setTest("t");
    await openSocket(replay.url, "format=json");
    await new Promise((r) => setTimeout(r, 400));
    const b = await openSocket(replay.url, "format=json");

    const connected = await waitFor(() => frameWith(b, CONNECTED));

    expect(connected.connectionId).toBe("rec-conn-1");
    expect(lines.filter((l) => l.includes("skipped"))).toEqual([]);
  });

  it("skips a missing input soon once a later one has arrived", async () => {
    writeCassette("later.json", [
      ...subscriberTimeline.slice(0, 7),
      {
        test: "t",
        type: "client",
        conn: 1,
        encoding: "json",
        frame: { action: ATTACH, channel: "chan-rec-1111" },
      },
      ...subscriberTimeline.slice(7),
    ]);
    const replay = await proxy("replay", "later.json", {
      stallMs: 100,
      idleMs: 5000,
    });
    replay.setTest("t");
    await openSocket(replay.url, "format=json");
    const b = await openSocket(replay.url, "format=json");
    await waitFor(() => frameWith(b, CONNECTED));
    b.socket.send(JSON.stringify({ action: ATTACH, channel: "chan-live-1" }));

    const message = await waitFor(() => frameWith(b, MESSAGE), 1000);

    expect(message.channel).toBe("chan-live-1");
  });

  it("answers extra frames from a client the recording shows was killed", async () => {
    writeCassette("killed.json", [
      ...subscriberTimeline.slice(0, 4),
      { test: "t", type: "close", conn: 0, by: "client", code: 1006 },
    ]);
    const replay = await proxy("replay", "killed.json");
    replay.setTest("t");
    const a = await openSocket(replay.url, "format=json");
    await waitFor(() => frameWith(a, CONNECTED));
    a.socket.send(
      JSON.stringify({ action: 14, channel: "ch-1", msgSerial: 3 }),
    );
    a.socket.send(JSON.stringify({ action: 12, channel: "ch-1" }));
    a.socket.send(JSON.stringify({ action: CLOSE }));

    await waitFor(() => a.closeCode);

    expect(a.frames.slice(1)).toEqual([
      { action: 1, msgSerial: 3, count: 1 },
      { action: 13, channel: "ch-1" },
      { action: CLOSED },
    ]);
    expect(replay.takeMisses()).toEqual([]);
  });

  it("acks a repeat of a frame the connection already sent", async () => {
    writeCassette("repeat.json", subscriberTimeline);
    const replay = await proxy("replay", "repeat.json");
    replay.setTest("t");
    const a = await openSocket(replay.url, "format=json");
    const b = await openSocket(replay.url, "format=json");
    await waitFor(() => frameWith(b, CONNECTED));
    const publish = {
      action: MESSAGE,
      channel: "chan-live-2222",
      messages: [{ data: "payload-live-2222" }],
    };
    a.socket.send(JSON.stringify({ ...publish, msgSerial: 0 }));
    await waitFor(() => frameWith(b, MESSAGE));
    a.socket.send(JSON.stringify({ ...publish, msgSerial: 1 }));

    const ack = await waitFor(() => frameWith(a, 1));

    expect(ack).toEqual({ action: 1, msgSerial: 1, count: 1 });
    expect(replay.takeMisses()).toEqual([]);
  });

  it("fails requests, connections and frames it has no recording for", async () => {
    writeCassette("miss.json", subscriberTimeline.slice(0, 4));
    const replay = await proxy("replay", "miss.json");
    replay.setTest("t");
    const res = await fetch(`${replay.url}/channels/x-1/messages`, {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json" },
    });
    const a = await openSocket(replay.url, "format=json&key=x:secret");
    await waitFor(() => frameWith(a, CONNECTED));
    a.socket.send(JSON.stringify({ action: ATTACH, channel: "ch-9" }));
    const b = await openSocket(replay.url, "format=json");
    const code = await waitFor(() => b.closeCode);
    await new Promise((r) => setTimeout(r, 50));

    expect(res.status).toBe(500);
    expect(code).toBe(1011);
    expect(replay.takeMisses().toSorted()).toEqual([
      "POST /channels/x-1/messages (test: t)",
      "WebSocket frame action=10 channel=ch-9 on recorded #0 (test: t)",
      "WebSocket open format=json (test: t)",
    ]);
  });

  it("keeps msgpack binary and string values apart in the cassette", () => {
    const stored = toStored(
      decode(encode({ s: "text", b: new Uint8Array([1, 2]) })),
    );
    expect(stored).toEqual({ s: "text", b: { $bin: "AQI=" } });
    const back = decode(encode(fromStored(stored))) as Record<string, unknown>;
    expect(typeof back.s).toBe("string");
    expect(back.b).toBeInstanceOf(Uint8Array);
  });

  it("routes a real SDK client to the proxy, records it, then replays it offline", async () => {
    const recorder = await proxy("record", "sdk.json");
    recorder.setTest("sdk");
    const recorded = await publishThroughSdk(recorder.url, "sdk-chan-0001");
    await recorder.stop();

    expect(recorded).toBe("hello-0001");
    expect(upstream.upgrades).toHaveLength(1);
    expect(upstream.upgrades[0]).toMatch(/^\/\?.*format=msgpack/);
    expect(upstream.requests[0]).toMatch(
      /^POST \/channels\/sdk-chan-0001\/messages /,
    );
    const types = readDataCassette(path.join(dir, "sdk.json")).events.map(
      (e) => e.type,
    );
    expect(types).toContain("open");
    expect(types).toContain("request");

    upstream.upgrades.length = 0;
    upstream.requests.length = 0;
    const replay = await proxy("replay", "sdk.json");
    replay.setTest("sdk");
    const replayed = await publishThroughSdk(replay.url, "sdk-chan-0002");

    expect(replayed).toBe("hello-0002");
    expect(upstream.upgrades).toEqual([]);
    expect(upstream.requests).toEqual([]);
    expect(replay.takeMisses()).toEqual([]);
  });

  it("builds no client options when no proxy is set", () => {
    expect(proxyClientOptions("")).toBeUndefined();
    expect(proxyClientOptions("http://localhost:4567")).toEqual({
      endpoint: "localhost",
      port: 4567,
      tls: false,
    });
  });
});

async function publishThroughSdk(
  url: string,
  channelName: string,
): Promise<unknown> {
  const options = {
    key: "app.key:secret",
    clientId: "sdk-client",
    ...proxyClientOptions(url),
  };
  const realtime = track(createRealtimeClient(options));
  const rest = createHttpClient(options);
  const channel = realtime.channels.get(channelName);
  const received = new Promise<unknown>((resolve) => {
    void channel.subscribe((m: Ably.InboundMessage) => resolve(m.data));
  });
  await channel.attach();
  await rest.channels
    .get(channelName)
    .publish("greeting", `hello-${channelName.slice(-4)}`);
  const data = await received;
  realtime.close();
  return data;
}

const SHAPES_SCRIPT = path.resolve(
  import.meta.dirname,
  "../../../scripts/compare-cassette-shapes.mjs",
);

function dataCassette(frame: unknown, body: unknown): string {
  const events: TimelineEvent[] = [
    { test: "t", type: "test" },
    {
      test: "t",
      type: "request",
      id: 0,
      method: "GET",
      path: "/channels/chan-1234/messages?limit=1",
      encoding: "msgpack",
      body: null,
    },
    {
      test: "t",
      type: "response",
      id: 0,
      status: 200,
      headers: {},
      encoding: "msgpack",
      body,
    },
    { test: "t", type: "server", conn: 0, encoding: "msgpack", frame },
  ];
  return JSON.stringify({ version: 1, events });
}

function compareDataShapes(
  before: [unknown, unknown],
  after: [unknown, unknown],
) {
  for (const [name, [frame, body]] of [
    ["committed", before],
    ["fresh", after],
  ] as const) {
    fs.mkdirSync(path.join(dir, name, "data"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, name, "data", "x.json"),
      dataCassette(frame, body),
    );
  }
  return spawnSync(
    process.execPath,
    [SHAPES_SCRIPT, path.join(dir, "committed"), path.join(dir, "fresh")],
    { encoding: "utf8" },
  );
}

describe("data cassette shape comparison", () => {
  it("passes when only values changed", () => {
    const result = compareDataShapes(
      [{ action: 15, channel: "a" }, [{ data: "x" }]],
      [{ action: 15, channel: "b" }, [{ data: "y" }]],
    );
    expect(result.stdout).toContain("unchanged");
    expect(result.status).toBe(0);
  });

  it("names the frame or response whose shape moved", () => {
    const result = compareDataShapes(
      [{ action: 15, channel: "a" }, [{ data: "x" }]],
      [{ action: 15, channel: 1 }, [{ data: "y", extra: true }]],
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("data/x.json: t :: frame action=15");
    expect(result.stdout).toContain(
      "data/x.json: t :: GET /channels/:id/messages",
    );
  });
});
