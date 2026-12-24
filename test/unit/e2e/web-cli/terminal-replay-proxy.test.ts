import * as fs from "node:fs";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import {
  TEST_COOKIE,
  cassettePath,
  checkAuthFrame,
  classifyClientFrame,
  readTerminalCassette,
  scrub,
  startTerminalProxy,
  testId,
  type TerminalCassette,
  type TerminalProxy,
  type TestReport,
} from "../../../e2e/web-cli/terminal-replay-proxy.js";

const CONTROL = "\u0000\u0000ABLY_CTRL:";
const API_KEY = "appId.keyId:superSecretKeyValue0123456789abcdef";
const SIGNING_SECRET = "signing-secret-never-stored";
const SPEC = "example";
const TITLE = "Suite > runs a command";
const ID = testId(SPEC, TITLE);

interface Client {
  socket: WebSocket;
  next(): Promise<{ text: string; binary: boolean }>;
  closed: Promise<{ code: number; reason: string }>;
}

let dir: string;
let proxy: TerminalProxy | undefined;
let upstream: WebSocketServer | undefined;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "web-cli-replay-"));
});

afterEach(async () => {
  await proxy?.stop();
  proxy = undefined;
  if (upstream) {
    for (const socket of upstream.clients) socket.terminate();
    await new Promise<void>((resolve) => upstream!.close(() => resolve()));
    upstream = undefined;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

function connect(url: string, id: string | null = ID): Promise<Client> {
  const socket = new WebSocket(url, {
    headers: id ? { cookie: `${TEST_COOKIE}=${encodeURIComponent(id)}` } : {},
  });
  const queue: { text: string; binary: boolean }[] = [];
  const waiters: ((message: { text: string; binary: boolean }) => void)[] = [];
  socket.on("message", (data, binary) => {
    const message = { text: (data as Buffer).toString("utf8"), binary };
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    socket.on("close", (code, reason) =>
      resolve({ code, reason: reason.toString() }),
    );
  });
  return new Promise((resolve, reject) => {
    socket.on("open", () =>
      resolve({
        socket,
        closed,
        next: () => {
          const queued = queue.shift();
          if (queued) return Promise.resolve(queued);
          return new Promise((r) => waiters.push(r));
        },
      }),
    );
    socket.on("error", reject);
  });
}

async function nextText(client: Client): Promise<string> {
  const frame = await client.next();
  return frame.text;
}

async function begin(control: string, id = ID): Promise<void> {
  await fetch(`${control}/__e2e/begin?test=${encodeURIComponent(id)}`, {
    method: "POST",
  });
}

async function end(control: string, id = ID): Promise<TestReport> {
  const response = await fetch(
    `${control}/__e2e/end?test=${encodeURIComponent(id)}`,
  );
  return (await response.json()) as TestReport;
}

function authFrame(sessionId?: string): string {
  const config = JSON.stringify({ apiKey: API_KEY, timestamp: 1 });
  return JSON.stringify({
    environmentVariables: { ABLY_WEB_CLI_MODE: "true", PS1: "ably> " },
    config,
    signature: "f".repeat(64),
    apiKey: API_KEY,
    ciAuthToken: "ci-token-value-1234",
    ...(sessionId ? { sessionId } : {}),
  });
}

/** Behaves like the terminal server: status, hello after auth, echo, exit. */
async function startFakeTerminalServer(): Promise<string> {
  upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  upstream.on("connection", (socket) => {
    socket.send(`${CONTROL}{"type":"status","payload":"connecting"}`);
    socket.on("message", (data) => {
      const text = (data as Buffer).toString("utf8");
      if (text.startsWith("{")) {
        socket.send(`${CONTROL}{"type":"hello","sessionId":"session-1"}`);
        // PTY output arrives binary; echo the key to prove it gets scrubbed.
        socket.send(Buffer.from(`ably> key is ${API_KEY}\r\n`), {
          binary: true,
        });
        return;
      }
      if (text === "exit\r") {
        socket.close(4000, "user-exit");
        return;
      }
      socket.send(Buffer.from(`out:${text}`), { binary: true });
    });
  });
  await new Promise((resolve) => upstream!.on("listening", resolve));
  return `ws://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
}

function writeCassette(cassette: TerminalCassette): void {
  fs.writeFileSync(cassettePath(dir, SPEC), JSON.stringify(cassette));
}

const recordedTimeline: TerminalCassette = {
  version: 1,
  tests: {
    [TITLE]: [
      { at: 0, connection: 0, type: "open", url: "/" },
      {
        at: 1,
        connection: 0,
        type: "server",
        data: `${CONTROL}{"type":"status","payload":"connecting"}`,
      },
      { at: 5, connection: 0, type: "client", kind: "auth", data: "{}" },
      {
        at: 9,
        connection: 0,
        type: "server",
        data: `${CONTROL}{"type":"hello","sessionId":"session-1"}`,
      },
      { at: 20, connection: 0, type: "client", kind: "input", data: "ls\r" },
      {
        at: 30,
        connection: 0,
        type: "server",
        data: "b3V0Omxz",
        encoding: "base64",
        binary: true,
      },
      {
        at: 40,
        connection: 0,
        type: "close",
        by: "server",
        code: 4000,
        reason: "user-exit",
      },
    ],
  },
};

describe("classifyClientFrame", () => {
  it("tells auth, resume, control messages and keystrokes apart", () => {
    expect(classifyClientFrame(authFrame())).toBe("auth");
    expect(classifyClientFrame(authFrame("s1"))).toBe("auth-resume");
    expect(
      classifyClientFrame(
        JSON.stringify({ type: "readline-control", action: "complete" }),
      ),
    ).toBe("readline-control:complete");
    expect(classifyClientFrame("ls\r")).toBe("input");
    expect(classifyClientFrame("42")).toBe("input");
  });
});

describe("scrub", () => {
  it("removes emails and client locations from terminal text", () => {
    expect(scrub('Email: jane@corp.io {"sourceIp":"203.0.113.9"}', [])).toBe(
      'Email: user@example.com {"sourceIp":"REDACTED"}',
    );
  });
});

describe("checkAuthFrame", () => {
  const recorded = JSON.stringify({
    config: "REDACTED",
    signature: "REDACTED",
    apiKey: "REDACTED",
    sessionId: "recorded-1",
  });

  it("accepts a frame carrying every recorded field and the same session", () => {
    expect(checkAuthFrame(recorded, authFrame("recorded-1"))).toBeUndefined();
  });

  it("names the fields a frame is missing", () => {
    const live = JSON.stringify({ config: "c", sessionId: "recorded-1" });
    expect(checkAuthFrame(recorded, live)).toBe("has no signature, apiKey");
  });

  it("rejects a resume with a different session", () => {
    expect(checkAuthFrame(recorded, authFrame("bogus"))).toBe(
      'resumed session "bogus", recording has "recorded-1"',
    );
  });
});

describe("record", () => {
  it("writes a redacted timeline per test with no secret stored", async () => {
    const upstreamUrl = await startFakeTerminalServer();
    proxy = await startTerminalProxy({
      mode: "record",
      cassetteDir: dir,
      upstream: upstreamUrl,
      secrets: [SIGNING_SECRET],
    });
    await begin(proxy.controlUrl);
    const client = await connect(`${proxy.url}/?apiKey=${API_KEY}`);
    expect(await nextText(client)).toContain('"connecting"');
    client.socket.send(authFrame());
    expect(await nextText(client)).toContain('"hello"');
    const output = await client.next();
    expect(output.binary).toBe(true);
    client.socket.send("ls\r");
    expect(await nextText(client)).toBe("out:ls\r");
    client.socket.send("exit\r");
    expect(await client.closed).toEqual({ code: 4000, reason: "user-exit" });
    expect(await end(proxy.controlUrl)).toEqual({ misses: [], stalls: [] });

    const raw = fs.readFileSync(cassettePath(dir, SPEC), "utf8");
    expect(raw).not.toContain("superSecretKeyValue");
    expect(raw).not.toContain(SIGNING_SECRET);
    expect(raw).not.toContain("f".repeat(64));
    expect(raw).not.toContain("ci-token-value");

    const events = readTerminalCassette(cassettePath(dir, SPEC)).tests[TITLE]!;
    expect(events.map((e) => e.type)).toEqual([
      "open",
      "server",
      "client",
      "server",
      "server",
      "client",
      "server",
      "client",
      "close",
    ]);
    expect(events[0]).toMatchObject({ url: "/?apiKey=REDACTED" });
    const auth = events[2] as { kind: string; data: string };
    expect(auth.kind).toBe("auth");
    expect(JSON.parse(auth.data)).toMatchObject({
      config: "REDACTED",
      signature: "REDACTED",
      apiKey: "REDACTED",
      ciAuthToken: "REDACTED",
      environmentVariables: { PS1: "ably> " },
    });
    expect(events[3]).toMatchObject({
      data: expect.stringContaining("session-1"),
    });
    expect(events[4]).toMatchObject({
      binary: true,
      data: "ably> key is appId.keyId:REDACTED\r\n",
    });
    expect(events[5]).toMatchObject({ kind: "input", data: "ls\r" });
    expect(events.at(-1)).toMatchObject({
      type: "close",
      by: "server",
      code: 4000,
      reason: "user-exit",
    });
  });

  it("keeps other tests already in the cassette", async () => {
    const upstreamUrl = await startFakeTerminalServer();
    writeCassette({ version: 1, tests: { "Suite > other": [] } });
    proxy = await startTerminalProxy({
      mode: "record",
      cassetteDir: dir,
      upstream: upstreamUrl,
    });
    await begin(proxy.controlUrl);
    const client = await connect(proxy.url);
    await client.next();
    client.socket.close();
    await client.closed;
    await end(proxy.controlUrl);
    const tests = readTerminalCassette(cassettePath(dir, SPEC)).tests;
    expect(Object.keys(tests)).toEqual(["Suite > other", TITLE]);
  });
});

describe("replay", () => {
  it("releases server frames only after the recorded client input", async () => {
    writeCassette(recordedTimeline);
    proxy = await startTerminalProxy({
      mode: "replay",
      cassetteDir: dir,
      stallMs: 10_000,
    });
    await begin(proxy.controlUrl);
    const client = await connect(proxy.url);
    expect(await nextText(client)).toContain('"connecting"');

    // Nothing more until the auth frame arrives.
    const early = await Promise.race([
      client.next().then(() => "frame"),
      new Promise((resolve) => setTimeout(() => resolve("waiting"), 150)),
    ]);
    expect(early).toBe("waiting");
    client.socket.send(authFrame());
    // The racing next() above is the one that gets hello.
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Keystrokes match in order even when split differently.
    client.socket.send("l");
    client.socket.send("s\r");
    const output = await client.next();
    expect(output).toEqual({ text: "out:ls", binary: true });
    expect(await client.closed).toEqual({ code: 4000, reason: "user-exit" });
    expect(await end(proxy.controlUrl)).toEqual({ misses: [], stalls: [] });
  });

  it("hands back the recorded sessionId so a resumed connection matches", async () => {
    writeCassette({
      version: 1,
      tests: {
        [TITLE]: [
          { at: 0, connection: 0, type: "open", url: "/" },
          { at: 1, connection: 0, type: "client", kind: "auth", data: "{}" },
          {
            at: 2,
            connection: 0,
            type: "server",
            data: `${CONTROL}{"type":"hello","sessionId":"recorded-1"}`,
          },
          {
            at: 3,
            connection: 0,
            type: "close",
            by: "client",
            code: 1000,
            reason: "",
          },
          { at: 4, connection: 1, type: "open", url: "/" },
          {
            at: 5,
            connection: 1,
            type: "client",
            kind: "auth-resume",
            data: "{}",
          },
          {
            at: 6,
            connection: 1,
            type: "server",
            data: `${CONTROL}{"type":"hello","sessionId":"recorded-1"}`,
          },
        ],
      },
    });
    proxy = await startTerminalProxy({ mode: "replay", cassetteDir: dir });
    await begin(proxy.controlUrl);
    const first = await connect(proxy.url);
    first.socket.send(authFrame());
    const helloText = await nextText(first);
    const hello = JSON.parse(helloText.slice(CONTROL.length)) as {
      sessionId: string;
    };
    first.socket.close(1000);
    await first.closed;

    const second = await connect(proxy.url);
    second.socket.send(authFrame(hello.sessionId));
    expect(await nextText(second)).toContain("recorded-1");
    second.socket.close();
    await second.closed;
    expect(await end(proxy.controlUrl)).toEqual({ misses: [], stalls: [] });
  });

  it("moves on after the stall timeout instead of hanging", async () => {
    writeCassette(recordedTimeline);
    proxy = await startTerminalProxy({
      mode: "replay",
      cassetteDir: dir,
      stallMs: 100,
    });
    await begin(proxy.controlUrl);
    const client = await connect(proxy.url);
    // Never authenticates or types: each wait times out and replay continues.
    await client.next();
    expect(await nextText(client)).toContain('"hello"');
    expect(await nextText(client)).toBe("out:ls");
    await client.closed;
    const report = await end(proxy.controlUrl);
    // A client that never logs in fails; a missing keystroke only warns.
    expect(report.misses).toHaveLength(1);
    expect(report.misses[0]).toMatch(/waited 100ms for client auth/);
    expect(report.stalls).toHaveLength(1);
    expect(report.stalls[0]).toMatch(/waited 100ms for client input "ls\\r"/);
  });

  it("fails an auth frame missing what the recording sent", async () => {
    const recorded = JSON.stringify({
      config: "REDACTED",
      signature: "REDACTED",
      apiKey: "REDACTED",
      sessionId: "recorded-1",
    });
    writeCassette({
      version: 1,
      tests: {
        [TITLE]: [
          { at: 0, connection: 0, type: "open", url: "/" },
          {
            at: 1,
            connection: 0,
            type: "client",
            kind: "auth-resume",
            data: recorded,
          },
          { at: 2, connection: 0, type: "server", data: "ok" },
        ],
      },
    });
    proxy = await startTerminalProxy({ mode: "replay", cassetteDir: dir });
    await begin(proxy.controlUrl);
    const client = await connect(proxy.url);
    client.socket.send(
      JSON.stringify({ config: "", sessionId: "bogus-session" }),
    );
    expect(await nextText(client)).toBe("ok");
    client.socket.close();
    await client.closed;
    const report = await end(proxy.controlUrl);
    expect(report.misses).toEqual([
      `${TITLE}: connection #0 sent auth-resume that has no config, signature, apiKey`,
    ]);
  });

  it("reports traffic with no recording", async () => {
    writeCassette(recordedTimeline);
    proxy = await startTerminalProxy({
      mode: "replay",
      cassetteDir: dir,
      stallMs: 10_000,
    });
    await begin(proxy.controlUrl);
    const client = await connect(proxy.url);
    await client.next();
    client.socket.send(authFrame());
    await client.next();
    client.socket.send(
      JSON.stringify({ type: "readline-control", action: "history-up" }),
    );
    client.socket.send("pwd\r");

    const extra = await connect(proxy.url);
    const refused = await extra.closed;
    expect(refused.code).toBe(1011);

    const unknown = testId(SPEC, "Suite > not recorded");
    await begin(proxy.controlUrl, unknown);
    const stray = await connect(proxy.url, unknown);
    await stray.closed;
    const untagged = await connect(proxy.url, null);
    await untagged.closed;

    client.socket.close();
    const report = await end(proxy.controlUrl);
    expect(report.misses).toEqual([
      `${TITLE}: connection #0 sent readline-control:history-up {"type":"readline-control","action":"history-up"} with no recording`,
      `${TITLE}: connection #0 typed "pwd\\r", recording has "ls\\r"`,
      `${TITLE}: connection #1 was not recorded (the recording has 1)`,
      "socket to / had no ably_e2e_test cookie",
    ]);
    const unknownReport = await end(proxy.controlUrl, unknown);
    expect(unknownReport.misses).toEqual([
      "Suite > not recorded: no recording in example.json",
    ]);
  });
});

const COMPARE_SCRIPT = path.resolve(
  import.meta.dirname,
  "../../../e2e/web-cli/compare-terminal-cassettes.mjs",
);

function compareShapes(before: TerminalCassette, after: TerminalCassette) {
  for (const [name, cassette] of [
    ["committed", before],
    ["fresh", after],
  ] as const) {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, "x.json"), JSON.stringify(cassette));
  }
  return spawnSync(
    process.execPath,
    [COMPARE_SCRIPT, path.join(dir, "committed"), path.join(dir, "fresh")],
    { encoding: "utf8" },
  );
}

describe("cassette shape comparison", () => {
  it("passes when only output text and sessionIds changed", () => {
    const fresh = structuredClone(recordedTimeline);
    const events = fresh.tests[TITLE]!;
    events[3] = {
      at: 9,
      connection: 0,
      type: "server",
      data: `${CONTROL}{"type":"hello","sessionId":"other"}`,
    };
    // Output split into two frames is the same shape.
    events.splice(
      5,
      1,
      { at: 30, connection: 0, type: "server", data: "out" },
      { at: 31, connection: 0, type: "server", data: ":ls" },
    );
    const result = compareShapes(recordedTimeline, fresh);
    expect(result.stdout).toContain("unchanged");
    expect(result.status).toBe(0);
  });

  it("fails and names the test when the protocol moved", () => {
    const fresh = structuredClone(recordedTimeline);
    fresh.tests[TITLE]!.splice(1, 1);
    const result = compareShapes(recordedTimeline, fresh);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`x.json: ${TITLE}`);
  });
});
