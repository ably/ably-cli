import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { scrubPersonal } from "../../helpers/e2e-control-proxy.js";

/**
 * Record and replay of terminal server WebSocket traffic for the Web CLI
 * Playwright tests (docs/decisions/0001-record-and-replay-control-api-e2e.md,
 * "Web CLI").
 *
 * The browser app connects here through its `serverUrl` query parameter.
 * Record mode forwards to the real terminal server and keeps one timeline per
 * test; replay mode answers from that timeline with no network at all.
 */

export type TerminalProxyMode = "record" | "replay";

export type TimelineEvent =
  | { at: number; connection: number; type: "open"; url: string }
  | {
      at: number;
      connection: number;
      type: "client" | "server";
      /** Client frames only: what the frame is, used to match on replay. */
      kind?: string;
      data: string;
      encoding?: "base64";
      binary?: true;
    }
  | {
      at: number;
      connection: number;
      type: "close";
      by: "client" | "server";
      code: number;
      reason: string;
    };

export interface TerminalCassette {
  version: 1;
  /** Keyed by test title path, e.g. "Describe > test name". */
  tests: Record<string, TimelineEvent[]>;
}

export interface TestReport {
  /** Client traffic replay had no recording for. These fail the test. */
  misses: string[];
  /** Replay waited too long for recorded client input and moved on. */
  stalls: string[];
}

export interface TerminalProxy {
  /** ws:// URL to hand the app as `serverUrl`. */
  url: string;
  /** http:// base of the control endpoints, also the cookie URL. */
  controlUrl: string;
  stop(): Promise<void>;
}

export interface TerminalProxyOptions {
  mode: TerminalProxyMode;
  cassetteDir: string;
  /** Real terminal server, used in record mode. */
  upstream?: string;
  /** Values to scrub from every recorded frame (keys, tokens, secrets). */
  secrets?: (string | undefined)[];
  stallMs?: number;
  maxGapMs?: number;
}

/** Cookie the test fixture sets so the proxy knows which test a socket is for. */
export const TEST_COOKIE = "ably_e2e_test";
const TEST_ID_SEPARATOR = "::";
const SECRET_FIELDS = new Set([
  "accessToken",
  "apiKey",
  "ciAuthToken",
  "config",
  "signature",
  "signedConfig",
  "token",
]);
const SECRET_QUERY_PARAMS =
  /^(?:apikey|accesstoken|token|signature|signedconfig|key)$/i;
// An Ably key is app.key:secret; secrets are long, so short "a.b:c" text survives.
const KEY_PATTERN = /\b([\w-]+\.[\w-]+):[\w+/=-]{20,}/g;
const UNSENDABLE_CODES = new Set([1005, 1006, 1015]);

export function testId(spec: string, title: string): string {
  return `${spec}${TEST_ID_SEPARATOR}${title}`;
}

function splitTestId(id: string): { spec: string; title: string } {
  const index = id.indexOf(TEST_ID_SEPARATOR);
  if (index === -1) return { spec: "unattributed", title: id };
  return {
    spec: id.slice(0, index),
    title: id.slice(index + TEST_ID_SEPARATOR.length),
  };
}

export function cassettePath(cassetteDir: string, spec: string): string {
  return path.join(cassetteDir, `${spec}.json`);
}

export function readTerminalCassette(file: string): TerminalCassette {
  if (!fs.existsSync(file)) return { version: 1, tests: {} };
  return JSON.parse(fs.readFileSync(file, "utf8")) as TerminalCassette;
}

/** What a client frame is: auth, auth-resume, a JSON message type, or input. */
export function classifyClientFrame(text: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return "input";
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "input";
  }
  const message = parsed as Record<string, unknown>;
  if (typeof message.type === "string") {
    return typeof message.action === "string"
      ? `${message.type}:${message.action}`
      : message.type;
  }
  if ("config" in message || "environmentVariables" in message) {
    return typeof message.sessionId === "string" ? "auth-resume" : "auth";
  }
  return "json";
}

/** Secret strings to scrub. An Ably key keeps its name, so only its secret half goes. */
export function expandSecrets(values: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const value of values) {
    if (!value || value.length < 8) continue;
    const keyName = /^[\w-]+\.[\w-]+:/.exec(value)?.[0];
    out.add(keyName ? value.slice(keyName.length) : value);
  }
  // Longest first, so a secret that contains another is replaced whole.
  return [...out].toSorted((a, b) => b.length - a.length);
}

export function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) out = out.split(secret).join("REDACTED");
  return scrubPersonal(out.replaceAll(KEY_PATTERN, "$1:REDACTED"));
}

/** Redacts the auth payload's signed config, signature, key and token. */
export function redactClientText(text: string, secrets: string[]): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return scrub(text, secrets);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return scrub(text, secrets);
  }
  const redacted = Object.fromEntries(
    Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [
      key,
      SECRET_FIELDS.has(key) && value !== undefined ? "REDACTED" : value,
    ]),
  );
  return scrub(JSON.stringify(redacted), secrets);
}

const AUTH_KINDS = new Set(["auth", "auth-resume"]);
const AUTH_FIELDS = ["config", "signature", "apiKey"];

function parseObject(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Why a live auth frame doesn't match the recorded one, or undefined if it does. */
export function checkAuthFrame(
  recorded: string,
  live: string,
): string | undefined {
  const want = parseObject(recorded);
  const got = parseObject(live);
  const missing = AUTH_FIELDS.filter(
    (field) =>
      field in want && (typeof got[field] !== "string" || got[field] === ""),
  );
  if (missing.length > 0) return `has no ${missing.join(", ")}`;
  if (typeof want.sessionId === "string" && got.sessionId !== want.sessionId) {
    return `resumed session ${shorten(String(got.sessionId))}, recording has ${shorten(want.sessionId)}`;
  }
  return undefined;
}

export function redactUrl(raw: string): string {
  const url = new URL(raw, "ws://proxy.invalid");
  for (const key of url.searchParams.keys()) {
    if (SECRET_QUERY_PARAMS.test(key)) url.searchParams.set(key, "REDACTED");
  }
  return `${url.pathname}${url.search}`;
}

function encodeFrame(
  data: Buffer,
  isBinary: boolean,
  secrets: string[],
): { data: string; encoding?: "base64"; binary?: true } {
  const flag = isBinary ? { binary: true as const } : {};
  const text = data.toString("utf8");
  if (Buffer.from(text, "utf8").equals(data)) {
    return { data: scrub(text, secrets), ...flag };
  }
  // Not valid UTF-8: scrub byte for byte (secrets are ASCII) and keep base64.
  const latin1 = scrub(data.toString("latin1"), secrets);
  return {
    data: Buffer.from(latin1, "latin1").toString("base64"),
    encoding: "base64",
    ...flag,
  };
}

function decodeFrame(event: { data: string; encoding?: "base64" }): Buffer {
  return event.encoding === "base64"
    ? Buffer.from(event.data, "base64")
    : Buffer.from(event.data, "utf8");
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function closeSocket(socket: WebSocket, code: number, reason: string): void {
  if (socket.readyState === WebSocket.CLOSED) return;
  if (code === 1006) {
    socket.terminate();
    return;
  }
  if (UNSENDABLE_CODES.has(code) || code < 1000) {
    socket.close();
    return;
  }
  socket.close(code, reason);
}

function readTestCookie(header: string | undefined): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === TEST_COOKIE) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

function shorten(text: string, max = 80): string {
  const json = JSON.stringify(text);
  return json.length > max ? `${json.slice(0, max)}..."` : json;
}

function isClientEvent(event: TimelineEvent): boolean {
  return (
    event.type === "client" || (event.type === "close" && event.by === "client")
  );
}

function describeEvent(event: TimelineEvent): string {
  return event.type === "client"
    ? `${event.kind} ${shorten(event.data)}`
    : "close";
}

interface TestState {
  startedAt: number;
  connections: number;
  open: Set<WebSocket>;
  timeline: TimelineEvent[];
  misses: string[];
  stalls: string[];
}

interface ReplayCursor {
  test: TestState;
  connection: number;
  events: TimelineEvent[];
  position: number;
  satisfied: Set<number>;
  recordedInput: string;
  inputEnds: Map<number, number>;
  liveInput: string;
  inputMissed: boolean;
  pumping: boolean;
  closed: boolean;
  stallTimer?: NodeJS.Timeout;
  stallPosition: number;
}

export async function startTerminalProxy(
  options: TerminalProxyOptions,
): Promise<TerminalProxy> {
  let secrets = expandSecrets(options.secrets ?? []);
  const stallMs = options.stallMs ?? 5000;
  const maxGapMs = options.maxGapMs ?? 250;
  const tests = new Map<string, TestState>();
  const orphans: string[] = [];
  const cassettes = new Map<string, TerminalCassette>();

  const stateFor = (id: string): TestState => {
    let state = tests.get(id);
    if (!state) {
      state = {
        startedAt: Date.now(),
        connections: 0,
        open: new Set(),
        timeline: [],
        misses: [],
        stalls: [],
      };
      tests.set(id, state);
    }
    return state;
  };

  const cassetteFor = (spec: string): TerminalCassette => {
    let cassette = cassettes.get(spec);
    if (!cassette) {
      cassette = readTerminalCassette(cassettePath(options.cassetteDir, spec));
      cassettes.set(spec, cassette);
    }
    return cassette;
  };

  const handleRecord = (
    client: WebSocket,
    request: http.IncomingMessage,
    id: string,
  ) => {
    const test = stateFor(id);
    const connection = test.connections++;
    const at = () => Date.now() - test.startedAt;
    const requestUrl = request.url ?? "/";
    test.timeline.push({
      at: at(),
      connection,
      type: "open",
      url: redactUrl(requestUrl),
    });
    test.open.add(client);

    // The app's path and query only point it at this proxy; the dev
    // server's load balancer answers 403 to a query holding a URL.
    const upstreamUrl = options.upstream;
    const headers: Record<string, string> = {};
    if (request.headers.origin) headers.origin = request.headers.origin;
    // The load balancer also answers 403 without a browser user agent.
    if (request.headers["user-agent"])
      headers["user-agent"] = request.headers["user-agent"];
    const upstream = new WebSocket(upstreamUrl, { headers });
    const pending: { data: Buffer; isBinary: boolean }[] = [];
    let closed = false;

    const finish = (by: "client" | "server", code: number, reason: string) => {
      if (closed) return;
      closed = true;
      test.timeline.push({
        at: at(),
        connection,
        type: "close",
        by,
        code,
        reason: scrub(reason, secrets),
      });
      test.open.delete(client);
      closeSocket(by === "client" ? upstream : client, code, reason);
    };

    client.on("message", (raw, isBinary) => {
      const data = toBuffer(raw);
      const text = data.toString("utf8");
      // Learn the live secrets from auth so frames that echo them get scrubbed.
      if (!isBinary && classifyClientFrame(text).startsWith("auth")) {
        const auth = JSON.parse(text) as Record<string, unknown>;
        const live = [auth.apiKey, auth.accessToken, auth.ciAuthToken].map(
          (value) => (typeof value === "string" ? value : undefined),
        );
        secrets = expandSecrets([...secrets, ...live]);
      }
      const frame = isBinary
        ? encodeFrame(data, true, secrets)
        : { data: redactClientText(text, secrets) };
      test.timeline.push({
        at: at(),
        connection,
        type: "client",
        kind: isBinary ? "binary" : classifyClientFrame(text),
        ...frame,
      });
      if (upstream.readyState === WebSocket.OPEN)
        upstream.send(data, { binary: isBinary });
      else pending.push({ data, isBinary });
    });
    client.on("close", (code, reason) =>
      finish("client", code, reason.toString()),
    );

    upstream.on("open", () => {
      for (const item of pending.splice(0))
        upstream.send(item.data, { binary: item.isBinary });
    });
    upstream.on("message", (raw, isBinary) => {
      const data = toBuffer(raw);
      test.timeline.push({
        at: at(),
        connection,
        type: "server",
        ...encodeFrame(data, isBinary, secrets),
      });
      client.send(data, { binary: isBinary });
    });
    upstream.on("close", (code, reason) =>
      finish("server", code, reason.toString()),
    );
    // A refused handshake (for example a 429) reaches the browser as 1006.
    upstream.on("unexpected-response", (_request, response) => {
      finish("server", 1006, `upstream HTTP ${response.statusCode ?? "error"}`);
    });
    upstream.on("error", (error) =>
      finish("server", 1006, `upstream error: ${error.message}`),
    );
  };

  const handleReplay = (client: WebSocket, id: string) => {
    const test = stateFor(id);
    const connection = test.connections++;
    const { spec, title } = splitTestId(id);
    const timeline = cassetteFor(spec).tests[title];
    const events = (timeline ?? []).filter(
      (e) => e.connection === connection && e.type !== "open",
    );
    const opened = timeline?.some(
      (e) => e.connection === connection && e.type === "open",
    );
    if (!opened) {
      test.misses.push(
        timeline
          ? `${title}: connection #${connection} was not recorded (the recording has ${new Set(timeline.map((e) => e.connection)).size})`
          : `${title}: no recording in ${spec}.json`,
      );
      closeSocket(client, 1011, "e2e replay: no recording");
      return;
    }

    const cursor: ReplayCursor = {
      test,
      connection,
      events,
      position: 0,
      satisfied: new Set(),
      recordedInput: "",
      inputEnds: new Map(),
      liveInput: "",
      inputMissed: false,
      pumping: false,
      closed: false,
      stallPosition: -1,
    };
    for (const [index, event] of events.entries()) {
      if (event.type === "client" && event.kind === "input") {
        cursor.recordedInput += event.data;
        cursor.inputEnds.set(index, cursor.recordedInput.length);
      }
    }
    test.open.add(client);

    const pump = async () => {
      if (cursor.pumping) return;
      cursor.pumping = true;
      try {
        while (!cursor.closed && cursor.position < events.length) {
          const event = events[cursor.position]!;
          if (isClientEvent(event)) {
            if (!cursor.satisfied.has(cursor.position)) {
              armStall(event);
              return;
            }
            cursor.position++;
            continue;
          }
          const previous = events[cursor.position - 1];
          const gap = previous
            ? Math.min(Math.max(event.at - previous.at, 0), maxGapMs)
            : 0;
          if (gap > 0) await new Promise((resolve) => setTimeout(resolve, gap));
          if (client.readyState !== WebSocket.OPEN) return;
          if (event.type === "server") {
            client.send(decodeFrame(event), { binary: event.binary === true });
          } else if (event.type === "close") {
            cursor.closed = true;
            closeSocket(client, event.code, event.reason);
          }
          cursor.position++;
        }
      } finally {
        cursor.pumping = false;
      }
    };

    const armStall = (event: TimelineEvent) => {
      const waitingAt = cursor.position;
      if (cursor.stallTimer && cursor.stallPosition === waitingAt) return;
      clearTimeout(cursor.stallTimer);
      cursor.stallPosition = waitingAt;
      cursor.stallTimer = setTimeout(() => {
        cursor.stallTimer = undefined;
        if (cursor.closed || cursor.position !== waitingAt) return;
        const message = `${title}: connection #${connection} waited ${stallMs}ms for client ${describeEvent(event)}, moved on`;
        // A missing auth frame means the client never logged in.
        if (event.type === "client" && AUTH_KINDS.has(event.kind)) {
          test.misses.push(message);
        } else {
          test.stalls.push(message);
        }
        cursor.satisfied.add(waitingAt);
        void pump();
      }, stallMs);
    };

    const matchInput = (text: string) => {
      cursor.liveInput += text;
      const expected = cursor.recordedInput.slice(0, cursor.liveInput.length);
      if (!cursor.inputMissed && expected !== cursor.liveInput) {
        cursor.inputMissed = true;
        test.misses.push(
          `${title}: connection #${connection} typed ${shorten(cursor.liveInput.slice(-40))}, recording has ${shorten(expected.slice(-40))}`,
        );
      }
      for (const [index, end] of cursor.inputEnds) {
        if (end <= cursor.liveInput.length) cursor.satisfied.add(index);
      }
    };

    client.on("message", (raw, isBinary) => {
      const text = toBuffer(raw).toString("utf8");
      const kind = isBinary ? "binary" : classifyClientFrame(text);
      if (kind === "input") {
        matchInput(text);
      } else {
        const index = events.findIndex(
          (e, i) =>
            e.type === "client" && e.kind === kind && !cursor.satisfied.has(i),
        );
        if (index === -1) {
          const sent = redactClientText(text, secrets).slice(0, 120);
          test.misses.push(
            `${title}: connection #${connection} sent ${kind} ${sent} with no recording`,
          );
        } else {
          cursor.satisfied.add(index);
          const recorded = events[index];
          const problem =
            AUTH_KINDS.has(kind) && recorded?.type === "client"
              ? checkAuthFrame(recorded.data, text)
              : undefined;
          if (problem) {
            test.misses.push(
              `${title}: connection #${connection} sent ${kind} that ${problem}`,
            );
          }
        }
      }
      void pump();
    });
    client.on("close", () => {
      cursor.closed = true;
      clearTimeout(cursor.stallTimer);
      test.open.delete(client);
    });
    void pump();
  };

  const persist = (id: string, test: TestState) => {
    const { spec, title } = splitTestId(id);
    const cassette = cassetteFor(spec);
    cassette.tests[title] = test.timeline;
    const sorted: TerminalCassette = {
      version: 1,
      tests: Object.fromEntries(
        Object.entries(cassette.tests).toSorted(([a], [b]) =>
          a.localeCompare(b),
        ),
      ),
    };
    const file = cassettePath(options.cassetteDir, spec);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(sorted, null, 2) + "\n");
  };

  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://proxy.invalid");
    const id = url.searchParams.get("test");
    if (!id) {
      response.writeHead(400).end("missing test");
      return;
    }
    if (url.pathname === "/__e2e/begin") {
      for (const socket of tests.get(id)?.open ?? []) socket.terminate();
      tests.delete(id);
      stateFor(id);
      response.writeHead(204).end();
      return;
    }
    if (url.pathname === "/__e2e/end") {
      void (async () => {
        const test = tests.get(id);
        // Let the page's closing frames land before the timeline is saved.
        for (
          let waited = 0;
          test && test.open.size > 0 && waited < 1000;
          waited += 50
        ) {
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (test && options.mode === "record") persist(id, test);
        const report: TestReport = {
          misses: [...(test ? new Set(test.misses) : []), ...orphans.splice(0)],
          stalls: test ? test.stalls : [],
        };
        tests.delete(id);
        response
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify(report));
      })();
      return;
    }
    response.writeHead(404).end();
  });

  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (client, request) => {
    const id = readTestCookie(request.headers.cookie);
    if (!id) {
      // No fixture tagged this socket, so no test could own its traffic.
      orphans.push(
        `socket to ${request.url ?? "/"} had no ${TEST_COOKIE} cookie`,
      );
      closeSocket(client, 1011, "e2e proxy: unknown test");
      return;
    }
    if (options.mode === "record") handleRecord(client, request, id);
    else handleReplay(client, id);
  });

  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `ws://localhost:${port}`,
    controlUrl: `http://localhost:${port}`,
    stop: async () => {
      for (const client of sockets.clients) client.terminate();
      await new Promise<void>((resolve) => sockets.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
