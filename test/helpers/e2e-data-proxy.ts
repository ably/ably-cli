import { decode, encode } from "@msgpack/msgpack";
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";
import type { Duplex } from "node:stream";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import {
  collectStrings,
  redact,
  UPSTREAM_TIMEOUT_MS,
  substitute,
  type ProxyMode,
} from "./e2e-control-proxy.js";

/**
 * Record and replay of data plane traffic (REST and realtime WebSocket) for
 * E2E tests (docs/decisions/0001-record-and-replay-control-api-e2e.md).
 *
 * The CLI subprocesses and the test's own SDK clients all reach Ably through
 * one local port set in ABLY_URL. Each test file gets one ordered timeline,
 * because a REST publish from one process shows up as a frame on another's
 * socket. Replay answers each output only once every input recorded before it
 * has arrived from a live client.
 */

export type Encoding = "msgpack" | "json" | "text";

interface EventBase {
  test: string;
}

/** Starts a test's segment of the timeline. */
export interface TestMarker extends EventBase {
  type: "test";
}

export interface RequestEvent extends EventBase {
  type: "request";
  id: number;
  method: string;
  path: string;
  encoding: Encoding;
  body: unknown;
}

export interface ResponseEvent extends EventBase {
  type: "response";
  id: number;
  status: number;
  headers: Record<string, string>;
  encoding: Encoding;
  body: unknown;
}

export interface OpenEvent extends EventBase {
  type: "open";
  conn: number;
  path: string;
  query: Record<string, string>;
}

export interface FrameEvent extends EventBase {
  type: "client" | "server";
  conn: number;
  encoding: Encoding;
  frame: unknown;
}

export interface CloseEvent extends EventBase {
  type: "close";
  conn: number;
  by: "client" | "server";
  code: number;
}

export type TimelineEvent =
  | TestMarker
  | RequestEvent
  | ResponseEvent
  | OpenEvent
  | FrameEvent
  | CloseEvent;

type WithoutTest<T> = T extends unknown ? Omit<T, "test"> : never;

export interface DataCassette {
  version: 1;
  events: TimelineEvent[];
}

export interface DataProxy {
  /** Value for ABLY_URL, e.g. "http://localhost:53211". */
  url: string;
  /** Starts the named test's segment of the timeline. */
  setTest(name: string): void;
  /** Live inputs replay had no recording for, cleared when read. */
  takeMisses(): string[];
  /** Stops the server and, when recording, writes the cassette. */
  stop(): Promise<void>;
}

export interface DataProxyOptions {
  mode: ProxyMode;
  cassettePath: string;
  upstream?: string;
  /** How long replay waits on a recorded input once a later one has arrived. */
  stallMs?: number;
  /** How long replay waits on a recorded input when nothing later has arrived. */
  idleMs?: number;
  log?: (line: string) => void;
}

// The SDK's default endpoint "main" resolves to this host for REST and realtime.
const DEFAULT_UPSTREAM = "https://main.realtime.ably.net";
const HOOKS = "(hooks)";
const SECRET_QUERY = new Set(["key", "accessToken", "access_token"]);
const SECRET_FIELDS = new Set(["mac"]);
const HEARTBEAT = 0;
const ACK = 1;
const CLOSE = 7;
const CLOSED = 8;
const ATTACH = 10;
const ATTACHED = 11;
const DETACH = 12;
const DETACHED = 13;
// Actions the server acknowledges by msgSerial: PRESENCE, MESSAGE, OBJECT, ANNOTATION.
const ACKED = new Set([14, 15, 19, 21]);
// An abnormal close: the process was killed rather than closing the socket.
const KILLED = 1006;
// Headers that undici refuses to forward, or that describe the hop itself.
const HOP_HEADERS = new Set([
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
]);
const KEPT_RESPONSE_HEADERS = [
  "content-type",
  "link",
  "x-ably-errorcode",
  "x-ably-errormessage",
];

function defaultLog(line: string): void {
  if (process.env.E2E_REPLAY_DEBUG) process.stderr.write(`${line}\n`);
}

/** Client options that send an in-process SDK client to the proxy. */
export function proxyClientOptions(
  url = process.env.ABLY_URL,
): { endpoint: string; port: number; tls: boolean } | undefined {
  if (!url) return undefined;
  const parsed = new URL(url);
  const tls = parsed.protocol === "https:";
  return {
    endpoint: parsed.hostname,
    port: Number(parsed.port || (tls ? 443 : 80)),
    tls,
  };
}

/** Turns msgpack binary into `{ $bin: base64 }` so it survives JSON. */
export function toStored(value: unknown): unknown {
  if (value instanceof Uint8Array) {
    return { $bin: Buffer.from(value).toString("base64") };
  }
  if (Array.isArray(value)) return value.map((v) => toStored(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, toStored(v)]),
    );
  }
  return value;
}

export function fromStored(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => fromStored(v));
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 1 && entries[0]?.[0] === "$bin") {
      return Buffer.from(String(entries[0][1]), "base64");
    }
    return Object.fromEntries(entries.map(([k, v]) => [k, fromStored(v)]));
  }
  return value;
}

export function encodingOf(contentType: string | undefined): Encoding {
  if (contentType?.includes("msgpack")) return "msgpack";
  if (contentType?.includes("json")) return "json";
  return "text";
}

export function decodePayload(data: Buffer, encoding: Encoding): unknown {
  if (data.length === 0) return null;
  try {
    if (encoding === "msgpack") return toStored(decode(data));
    if (encoding === "json") return JSON.parse(data.toString("utf8"));
  } catch {
    return { $bin: data.toString("base64") };
  }
  return data.toString("utf8");
}

export function encodePayload(value: unknown, encoding: Encoding): Buffer {
  if (value === null) return Buffer.alloc(0);
  if (encoding === "msgpack") return Buffer.from(encode(fromStored(value)));
  if (encoding === "json") return Buffer.from(JSON.stringify(value));
  return Buffer.from(typeof value === "string" ? value : String(value));
}

function maskFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => maskFields(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        SECRET_FIELDS.has(k) ? "REDACTED" : maskFields(v),
      ]),
    );
  }
  return value;
}

/** Masks key secrets, tokens, token MACs and emails. */
export function redactData(value: unknown): unknown {
  return redact(maskFields(value));
}

/** Query params with `key` and `accessToken` replaced, so they never reach a cassette. */
export function redactQuery(url: string): Record<string, string> {
  const query = new URL(url, "http://x").searchParams;
  const out: Record<string, string> = {};
  for (const [k, v] of query) out[k] = SECRET_QUERY.has(k) ? "REDACTED" : v;
  return out;
}

export function redactPath(url: string): string {
  const parsed = new URL(url, "http://x");
  const query = new URLSearchParams(redactQuery(url)).toString();
  return parsed.pathname + (query ? `?${query}` : "");
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// ws refuses to send the reserved codes it reports for abnormal closes.
function sendableCode(code: number): number {
  return code === 1000 || (code >= 3000 && code < 5000) || code === 1011
    ? code
    : 1000;
}

/** What the server would send back for a client frame, if anything. */
export function standardReply(frame: unknown): unknown {
  const action = frameAction(frame);
  const channel = frameChannel(frame);
  const { msgSerial, flags } = (frame ?? {}) as {
    msgSerial?: unknown;
    flags?: unknown;
  };
  if (action === ATTACH)
    return { action: ATTACHED, channel, flags: flags ?? 0 };
  if (action === DETACH) return { action: DETACHED, channel };
  if (action === CLOSE) return { action: CLOSED };
  if (
    action !== undefined &&
    ACKED.has(action) &&
    typeof msgSerial === "number"
  ) {
    return { action: ACK, msgSerial, count: 1 };
  }
  return undefined;
}

function frameAction(frame: unknown): number | undefined {
  const action = (frame as { action?: unknown } | null)?.action;
  return typeof action === "number" ? action : undefined;
}

function frameChannel(frame: unknown): string | undefined {
  const channel = (frame as { channel?: unknown } | null)?.channel;
  return typeof channel === "string" ? channel : undefined;
}

function isInput(e: TimelineEvent): boolean {
  return (
    e.type === "request" ||
    e.type === "open" ||
    e.type === "client" ||
    (e.type === "close" && e.by === "client")
  );
}

// Heartbeats and client closes depend on timing, so replay never waits on them.
function isBlocking(e: TimelineEvent): boolean {
  if (e.type === "request" || e.type === "open") return true;
  return e.type === "client" && frameAction(e.frame) !== HEARTBEAT;
}

function describeEvent(e: TimelineEvent): string {
  switch (e.type) {
    case "request": {
      return `${e.method} ${e.path}`;
    }
    case "open": {
      return `WebSocket open #${e.conn}`;
    }
    case "client": {
      return `frame action=${frameAction(e.frame)} channel=${frameChannel(e.frame) ?? "-"} on WebSocket #${e.conn}`;
    }
    default: {
      return e.type;
    }
  }
}

function withoutSecrets(query: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(query).filter(([k]) => !SECRET_QUERY.has(k)),
  );
}

function decodeSegments(p: string): string[] {
  return (p.split("?")[0] ?? "").split("/").map((s) => {
    try {
      return decodeURIComponent(s);
    } catch {
      return s;
    }
  });
}

function queryKeys(p: string): string {
  const query = p.split("?")[1] ?? "";
  return [...new URLSearchParams(query).keys()].toSorted().join("&");
}

// A generated name (channel, client ID) has a digit or separator in it.
// Fixed path words don't, so "messages" never stands in for "presence".
const GENERATED = /[^A-Za-z]/;

export function readDataCassette(cassettePath: string): DataCassette {
  if (!fs.existsSync(cassettePath)) return { version: 1, events: [] };
  return JSON.parse(fs.readFileSync(cassettePath, "utf8")) as DataCassette;
}

interface LiveConnection {
  socket: WebSocket;
  recorded: number | undefined;
  binary: boolean;
}

export async function startDataProxy(
  opts: DataProxyOptions,
): Promise<DataProxy> {
  const upstream = opts.upstream ?? DEFAULT_UPSTREAM;
  const wsUpstream = upstream.replace(/^http/, "ws");
  const started = Date.now();
  const file = path.basename(opts.cassettePath);
  const log = (line: string) =>
    (opts.log ?? defaultLog)(`${line} [${file} +${Date.now() - started}ms]`);
  const stallMs = opts.stallMs ?? 2000;
  const idleMs = opts.idleMs ?? 10_000;
  const wss = new WebSocketServer({ noServer: true });
  const misses: string[] = [];
  const sockets = new Set<WebSocket>();

  // Record state.
  const recorded: TimelineEvent[] = [];
  let label = HOOKS;
  let nextRequest = 0;
  let nextConnection = 0;
  const push = (e: WithoutTest<TimelineEvent>) => {
    recorded.push({ ...e, test: label });
  };
  if (opts.mode === "record") push({ type: "test" });

  // Replay state.
  const events =
    opts.mode === "replay" ? readDataCassette(opts.cassettePath).events : [];
  const status = new Map<number, "matched" | "skipped">();
  const killedInRecording = new Set(
    events.flatMap((e) =>
      e.type === "close" && e.by === "client" && e.code === KILLED
        ? [e.conn]
        : [],
    ),
  );
  const recordedToLive = new Map<string, string>();
  const liveToRecorded = new Map<string, string>();
  const liveByRecorded = new Map<number, LiveConnection>();
  const closedRecorded = new Set<number>();
  const waitingResponses = new Map<number, http.ServerResponse>();
  const parked = new Map<string, number[]>();
  let currentTest = HOOKS;
  let segmentStart = 0;
  let segmentEnd = 0;
  let pointer = 0;
  // Where the next test's marker search starts; a test with no recording
  // leaves it alone so later tests still find theirs.
  let searchFrom = 0;
  let stallTimer: NodeJS.Timeout | undefined;
  let stuck: { index: number; since: number } | undefined;

  const findSegment = (name: string) => {
    const marker = events.findIndex(
      (e, i) => i >= searchFrom && e.type === "test" && e.test === name,
    );
    if (marker === -1) return { start: searchFrom, end: searchFrom };
    const next = events.findIndex((e, i) => i > marker && e.type === "test");
    const end = next === -1 ? events.length : next;
    searchFrom = end;
    return { start: marker + 1, end };
  };

  const learn = (recordedValue: unknown, liveValue: unknown) => {
    const found = new Map<string, string>();
    collectStrings(recordedValue, liveValue, found);
    for (const [from, to] of found) {
      if (from.includes("REDACTED")) continue;
      recordedToLive.set(from, to);
      liveToRecorded.set(to, from);
    }
  };

  const liveName = (recorded: string | undefined) =>
    recorded === undefined
      ? undefined
      : (recordedToLive.get(recorded) ?? recorded);

  const unmatched = (i: number) => status.get(i) !== "matched";

  const park = (key: string, index: number) => {
    parked.set(key, [...(parked.get(key) ?? []), index]);
  };

  const sendResponse = (res: http.ServerResponse, e: ResponseEvent) => {
    const body = substitute(e.body, recordedToLive);
    const headers = substitute(e.headers, recordedToLive) as Record<
      string,
      string
    >;
    res.writeHead(e.status, headers).end(encodePayload(body, e.encoding));
  };

  // Sends an output to its live target, or holds it until the target appears.
  const deliver = (index: number) => {
    const e = events[index];
    if (!e) return;
    if (e.type === "response") {
      const res = waitingResponses.get(e.id);
      if (!res) {
        park(`request:${e.id}`, index);
        return;
      }
      waitingResponses.delete(e.id);
      sendResponse(res, e);
      return;
    }
    if (e.type !== "server" && e.type !== "close") return;
    const live = liveByRecorded.get(e.conn);
    if (!live) {
      if (!closedRecorded.has(e.conn)) park(`conn:${e.conn}`, index);
      return;
    }
    if (live.socket.readyState !== WebSocket.OPEN) return;
    if (e.type === "close") {
      live.socket.close(sendableCode(e.code));
      return;
    }
    const frame = substitute(e.frame, recordedToLive);
    live.socket.send(encodePayload(frame, live.binary ? "msgpack" : "json"), {
      binary: live.binary,
    });
  };

  const flushParked = (key: string) => {
    const indices = parked.get(key) ?? [];
    parked.delete(key);
    for (const i of indices) deliver(i);
  };

  // A slow process (a CLI subprocess starting up) only delays its inputs,
  // so replay waits for it. Skipping early is for inputs the live run has
  // clearly moved past: a later recorded input has already arrived.
  const shouldSkip = (waited: number) => {
    if (waited >= idleMs) return true;
    if (waited < stallMs) return false;
    for (let i = pointer + 1; i < segmentEnd; i++) {
      if (status.get(i) === "matched" && isBlocking(events[i]!)) return true;
    }
    return false;
  };

  const pump = () => {
    while (pointer < segmentEnd) {
      const e = events[pointer]!;
      if (isInput(e)) {
        if (isBlocking(e) && !status.has(pointer)) break;
      } else {
        deliver(pointer);
      }
      pointer++;
    }
    if (pointer >= segmentEnd) {
      clearTimeout(stallTimer);
      stallTimer = undefined;
      return;
    }
    if (stallTimer) return;
    if (stuck?.index !== pointer) stuck = { index: pointer, since: Date.now() };
    stallTimer = setTimeout(() => {
      stallTimer = undefined;
      if (stuck?.index === pointer && shouldSkip(Date.now() - stuck.since)) {
        // Skip the run of inputs holding the next output back. Anything they
        // would have answered waits, parked, in case they arrive late.
        for (let i = pointer; i < segmentEnd; i++) {
          const e = events[i]!;
          if (!isInput(e)) break;
          if (!status.has(i)) {
            status.set(i, "skipped");
            log(
              `e2e replay: skipped recorded ${describeEvent(e)} (test: ${e.test}) after ${Date.now() - stuck.since}ms`,
            );
          }
        }
      }
      pump();
    }, stallMs);
    stallTimer.unref();
  };

  const setReplayTest = (name: string) => {
    if (name === currentTest) return;
    // Finish the old segment: what its inputs held back goes out now.
    for (; pointer < segmentEnd; pointer++) {
      if (isInput(events[pointer]!)) {
        if (!status.has(pointer)) status.set(pointer, "skipped");
      } else {
        deliver(pointer);
      }
    }
    const segment = findSegment(name);
    for (const [key, indices] of parked) {
      const kept = indices.filter((i) => i >= segment.start);
      if (kept.length > 0) parked.set(key, kept);
      else parked.delete(key);
    }
    currentTest = name;
    segmentStart = segment.start;
    segmentEnd = segment.end;
    pointer = segment.start;
    clearTimeout(stallTimer);
    stallTimer = undefined;
    stuck = undefined;
    pump();
  };

  {
    const first = findSegment(HOOKS);
    segmentStart = first.start;
    segmentEnd = first.end;
    pointer = first.start;
  }

  const pathScore = (recordedPath: string, livePath: string): number => {
    const a = decodeSegments(recordedPath);
    const b = decodeSegments(livePath);
    if (
      a.length !== b.length ||
      queryKeys(recordedPath) !== queryKeys(livePath)
    )
      return -1;
    let score = 0;
    for (const [i, rec] of a.entries()) {
      const live = b[i]!;
      const asRecorded = liveToRecorded.get(live) ?? live;
      if (rec === asRecorded) {
        score++;
        continue;
      }
      const bound = recordedToLive.get(rec);
      if (!GENERATED.test(rec) || !GENERATED.test(live)) return -1;
      if (bound !== undefined && bound !== live) return -1;
    }
    return score;
  };

  const bestRequest = (
    method: string,
    url: string,
    from: number,
    to: number,
  ) => {
    let best = -1;
    let bestScore = -1;
    for (let i = from; i < to; i++) {
      const e = events[i]!;
      if (e.type !== "request" || e.method !== method || !unmatched(i)) {
        continue;
      }
      const score = pathScore(e.path, url);
      if (score > bestScore) {
        best = i;
        bestScore = score;
      }
    }
    return best;
  };

  const handleReplayRequest = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: Buffer,
  ) => {
    const method = req.method ?? "GET";
    const url = req.url ?? "/";
    const live = decodePayload(body, encodingOf(req.headers["content-type"]));
    const index = bestRequest(method, url, segmentStart, segmentEnd);
    if (index === -1) {
      // A GET only reads, so a repeat (an extra lookup or retry) may reuse a
      // recording. Writes must match one for one.
      const reuse =
        method === "GET"
          ? events.findLastIndex(
              (e) =>
                e.type === "request" &&
                e.method === "GET" &&
                pathScore(e.path, url) >= 0,
            )
          : -1;
      const reused = events[reuse] as RequestEvent | undefined;
      const response = events.find(
        (e): e is ResponseEvent => e.type === "response" && e.id === reused?.id,
      );
      if (reused && response) {
        learn(decodeSegments(reused.path), decodeSegments(url));
        sendResponse(res, response);
        return;
      }
      misses.push(`${method} ${redactPath(url)} (test: ${currentTest})`);
      res.writeHead(500, { "content-type": "application/json" }).end(
        JSON.stringify({
          error: {
            message: `e2e replay: no recorded response for ${method} ${redactPath(url)}`,
            code: 50_000,
            statusCode: 500,
          },
        }),
      );
      return;
    }
    const e = events[index] as RequestEvent;
    status.set(index, "matched");
    learn(decodeSegments(e.path), decodeSegments(url));
    learn(e.body, live);
    waitingResponses.set(e.id, res);
    flushParked(`request:${e.id}`);
    pump();
  };

  const handleReplayFrame = (
    connection: LiveConnection,
    data: RawData,
    isBinary: boolean,
  ) => {
    const conn = connection.recorded;
    if (conn === undefined) return;
    const frame = decodePayload(toBuffer(data), isBinary ? "msgpack" : "json");
    const action = frameAction(frame);
    const channel = frameChannel(frame);
    const candidates = events
      .map((e, i) => [e, i] as const)
      .filter(
        ([e, i]) =>
          e.type === "client" &&
          e.conn === conn &&
          unmatched(i) &&
          frameAction(e.frame) === action,
      );
    const asRecorded = channel && (liveToRecorded.get(channel) ?? channel);
    const pick =
      candidates.find(
        ([e]) => frameChannel((e as FrameEvent).frame) === asRecorded,
      ) ??
      candidates.find(([e]) => {
        const rec = frameChannel((e as FrameEvent).frame);
        if (rec === undefined || channel === undefined) return true;
        const bound = recordedToLive.get(rec);
        return bound === undefined || bound === channel;
      });
    const reply = pick ? undefined : standardReply(frame);
    // A repeat of a frame this connection already sent, such as a cursor
    // published on a timer, fires more or less often than in the recording.
    const repeat =
      reply !== undefined &&
      events.some(
        (e, i) =>
          e.type === "client" &&
          e.conn === conn &&
          status.get(i) === "matched" &&
          frameAction(e.frame) === action &&
          liveName(frameChannel(e.frame)) === channel,
      );
    if (reply && (repeat || killedInRecording.has(conn))) {
      // Or the recording ends with this process killed mid-run. Replay
      // answers sooner, so the process can get further, often into its own
      // shutdown, before the same kill. Those frames get the server's usual
      // answer.
      log(`e2e replay: answered unrecorded frame action=${action} itself`);
      connection.socket.send(
        encodePayload(reply, connection.binary ? "msgpack" : "json"),
        { binary: connection.binary },
      );
      if (action === CLOSE) connection.socket.close(1000);
      return;
    }
    if (!pick) {
      if (action !== HEARTBEAT) {
        misses.push(
          `WebSocket frame action=${action} channel=${channel ?? "-"} on recorded #${conn} (test: ${currentTest})`,
        );
      }
      return;
    }
    const [e, i] = pick;
    status.set(i, "matched");
    learn((e as FrameEvent).frame, frame);
    pump();
  };

  const handleReplayUpgrade = (
    req: http.IncomingMessage,
    socket: WebSocket,
  ) => {
    sockets.add(socket);
    const query = redactQuery(req.url ?? "/");
    const live: LiveConnection = {
      socket,
      recorded: undefined,
      binary: query.format === "msgpack",
    };
    const keys = Object.keys(query).toSorted().join("&");
    const opens = events
      .map((e, i) => [e, i] as const)
      .filter(
        ([e, i]) =>
          e.type === "open" &&
          i >= segmentStart &&
          i < segmentEnd &&
          unmatched(i),
      ) as Array<readonly [OpenEvent, number]>;
    const pick =
      opens.find(([e]) => Object.keys(e.query).toSorted().join("&") === keys) ??
      opens.find(([e]) => e.query.format === query.format);
    socket.on("message", (data, isBinary) =>
      handleReplayFrame(live, data, isBinary),
    );
    socket.on("close", () => {
      sockets.delete(socket);
      if (live.recorded === undefined) return;
      closedRecorded.add(live.recorded);
      liveByRecorded.delete(live.recorded);
      parked.delete(`conn:${live.recorded}`);
      const closeIndex = events.findIndex(
        (e, i) =>
          e.type === "close" &&
          e.by === "client" &&
          e.conn === live.recorded &&
          unmatched(i),
      );
      if (closeIndex !== -1) status.set(closeIndex, "matched");
      pump();
    });
    if (!pick) {
      misses.push(
        `WebSocket open ${new URLSearchParams(withoutSecrets(query)).toString()} (test: ${currentTest})`,
      );
      socket.close(1011, "e2e replay: no recorded connection");
      return;
    }
    const [e, i] = pick;
    log(
      `e2e replay: WebSocket clientId=${query.clientId ?? "-"} resume=${query.resume ? "yes" : "no"} is recorded #${e.conn} (clientId=${e.query.clientId ?? "-"})`,
    );
    status.set(i, "matched");
    live.recorded = e.conn;
    liveByRecorded.set(e.conn, live);
    learn(withoutSecrets(e.query), withoutSecrets(query));
    flushParked(`conn:${e.conn}`);
    pump();
  };

  const handleRecordRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    body: Buffer,
  ) => {
    const id = nextRequest++;
    const url = req.url ?? "/";
    const requestEncoding = encodingOf(req.headers["content-type"]);
    push({
      type: "request",
      id,
      method: req.method ?? "GET",
      path: redactPath(url),
      encoding: requestEncoding,
      body: redactData(decodePayload(body, requestEncoding)),
    });
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string" && !HOP_HEADERS.has(k)) headers[k] = v;
    }
    const response = await fetch(upstream + url, {
      method: req.method,
      headers,
      body: body.length === 0 ? undefined : body,
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const text = Buffer.from(await response.arrayBuffer());
    const kept: Record<string, string> = {};
    for (const name of KEPT_RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value !== null) kept[name] = value;
    }
    const responseEncoding = encodingOf(kept["content-type"]);
    push({
      type: "response",
      id,
      status: response.status,
      headers: kept,
      encoding: responseEncoding,
      body: redactData(decodePayload(text, responseEncoding)),
    });
    res.writeHead(response.status, kept).end(text);
  };

  const handleRecordUpgrade = (
    req: http.IncomingMessage,
    client: WebSocket,
  ) => {
    sockets.add(client);
    const conn = nextConnection++;
    const url = req.url ?? "/";
    push({
      type: "open",
      conn,
      path: new URL(url, "http://x").pathname,
      query: redactQuery(url),
    });
    const real = new WebSocket(wsUpstream + url);
    sockets.add(real);
    const waiting: Array<[Buffer, boolean]> = [];
    let closed = false;
    const closeBoth = (by: "client" | "server", code: number) => {
      if (closed) return;
      closed = true;
      push({ type: "close", conn, by, code });
      for (const s of [client, real]) {
        if (s.readyState === WebSocket.OPEN) s.close(sendableCode(code));
        else if (s.readyState === WebSocket.CONNECTING) s.terminate();
      }
    };
    client.on("message", (data, isBinary) => {
      const buffer = toBuffer(data);
      push({
        type: "client",
        conn,
        encoding: isBinary ? "msgpack" : "json",
        frame: redactData(decodePayload(buffer, isBinary ? "msgpack" : "json")),
      });
      if (real.readyState === WebSocket.OPEN) {
        real.send(buffer, { binary: isBinary });
      } else {
        waiting.push([buffer, isBinary]);
      }
    });
    real.on("open", () => {
      for (const [buffer, isBinary] of waiting.splice(0)) {
        real.send(buffer, { binary: isBinary });
      }
    });
    real.on("message", (data, isBinary) => {
      const buffer = toBuffer(data);
      push({
        type: "server",
        conn,
        encoding: isBinary ? "msgpack" : "json",
        frame: redactData(decodePayload(buffer, isBinary ? "msgpack" : "json")),
      });
      if (client.readyState === WebSocket.OPEN) {
        client.send(buffer, { binary: isBinary });
      }
    });
    real.on("close", (code) => closeBoth("server", code));
    real.on("error", () => closeBoth("server", 1011));
    client.on("close", (code) => {
      sockets.delete(client);
      closeBoth("client", code);
    });
    client.on("error", () => closeBoth("client", 1011));
  };

  const server = http.createServer((req, res) => {
    readBody(req)
      .then((body) =>
        opts.mode === "record"
          ? handleRecordRequest(req, res, body)
          : handleReplayRequest(req, res, body),
      )
      .catch((error: unknown) => {
        misses.push(
          `${req.method} ${redactPath(req.url ?? "/")}: ${String(error)}`,
        );
        if (!res.headersSent) {
          res.writeHead(502).end(`e2e proxy error: ${String(error)}`);
        }
      });
  });

  server.on("upgrade", (req, socket: Duplex, head: Buffer) => {
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (opts.mode === "record") handleRecordUpgrade(req, ws);
      else handleReplayUpgrade(req, ws);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://localhost:${port}`,
    setTest: (name) => {
      if (opts.mode === "record") {
        if (name === label) return;
        label = name;
        push({ type: "test" });
        return;
      }
      setReplayTest(name);
    },
    takeMisses: () => [...new Set(misses.splice(0))],
    stop: async () => {
      clearTimeout(stallTimer);
      for (const s of sockets) s.terminate();
      for (const res of waitingResponses.values()) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      wss.close();
      const hasTraffic = recorded.some((e) => e.type !== "test");
      if (opts.mode === "record" && hasTraffic) {
        fs.mkdirSync(path.dirname(opts.cassettePath), { recursive: true });
        const out: DataCassette = { version: 1, events: recorded };
        fs.writeFileSync(
          opts.cassettePath,
          JSON.stringify(out, null, 2) + "\n",
        );
      }
    },
  };
}
