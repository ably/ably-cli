import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as path from "node:path";

/**
 * Record and replay of Control API traffic for E2E tests
 * (docs/decisions/0001-record-and-replay-control-api-e2e.md).
 *
 * The CLI runs as a child process, so in-process mocks can't reach it. Tests
 * point it here through ABLY_CONTROL_HOST instead.
 */

export type ProxyMode = "record" | "replay";

export interface Interaction {
  test: string;
  method: string;
  path: string;
  status: number;
  request: unknown;
  response: unknown;
}

export interface Cassette {
  version: 1;
  interactions: Interaction[];
}

export interface ControlProxy {
  /** Value for ABLY_CONTROL_HOST, e.g. "localhost:53211". */
  host: string;
  /** Requests replay couldn't answer, cleared when read. */
  takeMisses(): string[];
  /** Stops the server and, when recording, writes the cassette. */
  stop(): Promise<void>;
}

export interface ControlProxyOptions {
  mode: ProxyMode;
  cassettePath: string;
  /** Name of the running test, used to group interactions. */
  currentTest: () => string;
  upstream?: string;
}

const DEFAULT_UPSTREAM = "https://control.ably.net";
const KEY_PATTERN = /^([\w-]+\.[\w-]+):\S+$/;
const NETWORK_FIELDS = ["sourceIp", "remoteAddr", "x-geoip"];
// Also matches these fields inside JSON held in a string (log message data).
const NETWORK_PATTERN = new RegExp(
  String.raw`(\\?"(?:${NETWORK_FIELDS.join("|")})\\?"\s*:\s*\\?")[^"\\]*`,
  "g",
);
const EMAIL_PATTERN = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
// Long enough for a slow upstream, short enough that a hung one fails the test.
export const UPSTREAM_TIMEOUT_MS = 30_000;
const SECRET_FIELDS = new Set([
  "accessToken",
  "access_token",
  "apiKey",
  "password",
  "secret",
  "token",
]);

/** Masks emails and client IPs and locations anywhere in a string. */
export function scrubPersonal(text: string): string {
  return text
    .replaceAll(NETWORK_PATTERN, "$1REDACTED")
    .replaceAll(EMAIL_PATTERN, "user@example.com");
}

/** Masks key secrets, tokens, client IPs and locations, and emails (in any field) so cassettes can be committed. */
export function redact(value: unknown, field?: string): unknown {
  if (typeof value === "string") {
    if (field === "email") return "user@example.com";
    if (field && SECRET_FIELDS.has(field)) return "REDACTED";
    if (field && NETWORK_FIELDS.includes(field)) return "REDACTED";
    return scrubPersonal(value.replace(KEY_PATTERN, "$1:REDACTED"));
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, field));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, redact(v, k)]),
    );
  }
  return value;
}

/**
 * The CLI sends `/api/v1/...` to a host that isn't named control.*, while the
 * real service serves `/v1/...`. Cassettes store the upstream form.
 */
export function toUpstreamPath(url: string): string {
  return url.startsWith("/api/v1/") ? url.slice(4) : url;
}

function parseBody(text: string): unknown {
  if (text === "") return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function splitPath(p: string): { segments: string[]; queryKeys: string } {
  const [pathname, query = ""] = p.split("?");
  const keys = [...new URLSearchParams(query).keys()].toSorted().join("&");
  return { segments: pathname.split("/"), queryKeys: keys };
}

// Query values (time ranges, limits) vary by run, so only their keys match.
function pathsMatch(recorded: string, incoming: string): boolean {
  const a = splitPath(recorded);
  const b = splitPath(incoming);
  return (
    a.queryKeys === b.queryKeys &&
    a.segments.length === b.segments.length &&
    a.segments.every((s, i) => s === b.segments[i])
  );
}

/** Pairs strings that differ between a recording and this run, e.g. names with timestamps. */
export function collectStrings(
  recorded: unknown,
  incoming: unknown,
  out: Map<string, string>,
): void {
  if (typeof recorded === "string" && typeof incoming === "string") {
    if (recorded !== incoming && recorded.length >= 6) {
      out.set(recorded, incoming);
    }
    return;
  }
  if (Array.isArray(recorded) && Array.isArray(incoming)) {
    recorded.forEach((r, i) => collectStrings(r, incoming[i], out));
    return;
  }
  if (
    recorded &&
    incoming &&
    typeof recorded === "object" &&
    typeof incoming === "object"
  ) {
    for (const [k, v] of Object.entries(recorded)) {
      collectStrings(v, (incoming as Record<string, unknown>)[k], out);
    }
  }
}

export function substitute(value: unknown, map: Map<string, string>): unknown {
  if (map.size === 0) return value;
  if (typeof value === "string") {
    let out = value;
    for (const [from, to] of map) out = out.split(from).join(to);
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, map));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, substitute(v, map)]),
    );
  }
  return value;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function send(res: http.ServerResponse, status: number, body: unknown): void {
  if (body === null || status === 204) {
    res.writeHead(status).end();
    return;
  }
  const text = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" }).end(text);
}

export function readCassette(cassettePath: string): Cassette {
  if (!fs.existsSync(cassettePath)) return { version: 1, interactions: [] };
  return JSON.parse(fs.readFileSync(cassettePath, "utf8")) as Cassette;
}

export async function startControlProxy(
  opts: ControlProxyOptions,
): Promise<ControlProxy> {
  const upstream = opts.upstream ?? DEFAULT_UPSTREAM;
  const recorded: Interaction[] = [];
  const cassette =
    opts.mode === "replay" ? readCassette(opts.cassettePath) : null;
  const used = new Set<number>();
  const misses: string[] = [];
  // Recorded values that this run sent differently (names with timestamps).
  const recordedToLive = new Map<string, string>();
  const liveToRecorded = new Map<string, string>();

  const handleRecord = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    upstreamPath: string,
    bodyText: string,
  ) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string" && k !== "host" && k !== "content-length") {
        headers[k] = v;
      }
    }
    const response = await fetch(upstream + upstreamPath, {
      method: req.method,
      headers,
      body: bodyText === "" ? undefined : bodyText,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const text = await response.text();
    recorded.push({
      test: opts.currentTest(),
      method: req.method ?? "GET",
      path: upstreamPath,
      status: response.status,
      request: redact(parseBody(bodyText)),
      response: redact(parseBody(text)),
    });
    res
      .writeHead(response.status, {
        "content-type":
          response.headers.get("content-type") ?? "application/json",
      })
      .end(text);
  };

  const handleReplay = (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    upstreamPath: string,
    bodyText: string,
  ) => {
    const test = opts.currentTest();
    const method = req.method ?? "GET";
    const lookupPath = substitute(upstreamPath, liveToRecorded) as string;
    const all = cassette!.interactions;
    const matches = (it: Interaction) =>
      it.method === method && pathsMatch(it.path, lookupPath);
    let index = all.findIndex(
      (it, i) => !used.has(i) && it.test === test && matches(it),
    );
    // A GET only reads, so a repeat (an extra lookup or retry) may reuse a
    // recording. Writes must match one for one.
    if (index === -1 && method === "GET") {
      index = all.findLastIndex((it) => it.test === test && matches(it));
      if (index === -1) index = all.findLastIndex((it) => matches(it));
    }
    if (index === -1) {
      misses.push(`${method} ${upstreamPath} (test: ${test})`);
      send(res, 500, {
        message: `e2e replay: no recorded response for ${method} ${upstreamPath}`,
        code: 50_000,
        statusCode: 500,
      });
      return;
    }
    used.add(index);
    const hit = cassette!.interactions[index];
    const found = new Map<string, string>();
    collectStrings(hit.request, parseBody(bodyText), found);
    for (const [from, to] of found) {
      recordedToLive.set(from, to);
      liveToRecorded.set(to, from);
    }
    send(res, hit.status, substitute(hit.response, recordedToLive));
  };

  const server = http.createServer((req, res) => {
    const upstreamPath = toUpstreamPath(req.url ?? "/");
    readBody(req)
      .then((bodyText) =>
        opts.mode === "record"
          ? handleRecord(req, res, upstreamPath, bodyText)
          : handleReplay(req, res, upstreamPath, bodyText),
      )
      .catch((error: unknown) => {
        misses.push(`${req.method} ${upstreamPath}: ${String(error)}`);
        send(res, 502, { message: `e2e proxy error: ${String(error)}` });
      });
  });

  await new Promise<void>((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    host: `localhost:${port}`,
    takeMisses: () => [...new Set(misses.splice(0))],
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      // Data plane files share this setup but may never call the Control API.
      if (opts.mode === "record" && recorded.length > 0) {
        fs.mkdirSync(path.dirname(opts.cassettePath), { recursive: true });
        const out: Cassette = { version: 1, interactions: recorded };
        fs.writeFileSync(
          opts.cassettePath,
          JSON.stringify(out, null, 2) + "\n",
        );
      }
    },
  };
}
