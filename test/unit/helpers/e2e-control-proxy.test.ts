import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readCassette,
  redact,
  startControlProxy,
  toUpstreamPath,
} from "../../helpers/e2e-control-proxy.js";
import { spawnSync } from "node:child_process";

let upstream: http.Server;
let upstreamUrl: string;
let seen: string[];
let dir: string;

beforeEach(async () => {
  seen = [];
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-proxy-"));
  upstream = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      seen.push(`${req.method} ${req.url} ${req.headers.authorization}`);
      const sent = body ? (JSON.parse(body) as { name?: string }) : {};
      res.writeHead(201, { "content-type": "application/json" }).end(
        JSON.stringify({
          id: "app123",
          name: sent.name ?? "none",
          key: "app123.keyA:superSecret/+=",
          email: "person@ably.com",
        }),
      );
    });
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((r) => upstream.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function call(host: string, method: string, p: string, body?: unknown) {
  const res = await fetch(`http://${host}${p}`, {
    method,
    headers: {
      authorization: "Bearer real-token",
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

function meInteraction(method: string) {
  return {
    test: "t",
    method,
    path: "/v1/me",
    status: 200,
    request: null,
    response: { ok: true },
  };
}

describe("e2e control proxy", () => {
  it("records real responses and stores them redacted", async () => {
    const cassettePath = path.join(dir, "a.json");
    const proxy = await startControlProxy({
      mode: "record",
      cassettePath,
      currentTest: () => "creates an app",
      upstream: upstreamUrl,
    });

    const live = await call(proxy.host, "POST", "/api/v1/accounts/acc/apps", {
      name: "e2e-1",
    });
    await proxy.stop();

    expect(seen).toEqual(["POST /v1/accounts/acc/apps Bearer real-token"]);
    expect(live.body.key).toBe("app123.keyA:superSecret/+=");
    const [stored] = readCassette(cassettePath).interactions;
    expect(stored).toMatchObject({
      test: "creates an app",
      method: "POST",
      path: "/v1/accounts/acc/apps",
      status: 201,
      response: { key: "app123.keyA:REDACTED", email: "user@example.com" },
    });
    expect(JSON.stringify(stored)).not.toContain("superSecret");
    expect(JSON.stringify(stored)).not.toContain("real-token");
  });

  it("replays without the network and echoes this run's names", async () => {
    const cassettePath = path.join(dir, "b.json");
    const rec = await startControlProxy({
      mode: "record",
      cassettePath,
      currentTest: () => "t",
      upstream: upstreamUrl,
    });
    await call(rec.host, "POST", "/api/v1/accounts/acc/apps", {
      name: "e2e-app-1111",
    });
    await rec.stop();
    seen = [];

    const replay = await startControlProxy({
      mode: "replay",
      cassettePath,
      currentTest: () => "t",
      upstream: upstreamUrl,
    });
    const res = await call(replay.host, "POST", "/api/v1/accounts/acc/apps", {
      name: "e2e-app-2222",
    });
    await replay.stop();

    expect(seen).toEqual([]);
    expect(res.status).toBe(201);
    expect(res.body.name).toBe("e2e-app-2222");
    expect(replay.takeMisses()).toEqual([]);
  });

  it("reports a request that has no recording", async () => {
    const cassettePath = path.join(dir, "c.json");
    fs.writeFileSync(
      cassettePath,
      JSON.stringify({ version: 1, interactions: [] }),
    );
    const replay = await startControlProxy({
      mode: "replay",
      cassettePath,
      currentTest: () => "t",
    });

    const res = await call(replay.host, "GET", "/api/v1/me");
    await replay.stop();

    expect(res.status).toBe(500);
    expect(replay.takeMisses()).toEqual(["GET /v1/me (test: t)"]);
  });

  it("lets a repeated GET reuse a recording but not a repeated write", async () => {
    const cassettePath = path.join(dir, "d.json");
    fs.writeFileSync(
      cassettePath,
      JSON.stringify({
        version: 1,
        interactions: [meInteraction("GET"), meInteraction("POST")],
      }),
    );
    const replay = await startControlProxy({
      mode: "replay",
      cassettePath,
      currentTest: () => "t",
    });

    const gets = [
      await call(replay.host, "GET", "/api/v1/me"),
      await call(replay.host, "GET", "/api/v1/me"),
    ];
    const posts = [
      await call(replay.host, "POST", "/api/v1/me", {}),
      await call(replay.host, "POST", "/api/v1/me", {}),
    ];
    await replay.stop();

    expect(gets.map((r) => r.status)).toEqual([200, 200]);
    expect(posts.map((r) => r.status)).toEqual([200, 500]);
    expect(replay.takeMisses()).toEqual(["POST /v1/me (test: t)"]);
  });

  it("maps the CLI's local path prefix to the service's", () => {
    expect(toUpstreamPath("/api/v1/me")).toBe("/v1/me");
    expect(toUpstreamPath("/v1/me")).toBe("/v1/me");
  });

  it("redacts secrets by field name and key shape", () => {
    expect(
      redact({ token: "abc", nested: [{ password: "p" }], plain: "keep" }),
    ).toEqual({
      token: "REDACTED",
      nested: [{ password: "REDACTED" }],
      plain: "keep",
    });
  });

  it("redacts emails inside any field", () => {
    expect(
      redact({ token: { name: "OAuth token for jane.doe@ably.com" } }),
    ).toEqual({ token: { name: "OAuth token for user@example.com" } });
  });

  it("redacts client IPs and locations, also inside JSON strings", () => {
    const source = {
      sourceIp: "203.0.113.7",
      "x-geoip": "GB,Town,51.0,0.1",
      "user-agent": "keep",
    };
    expect(
      redact({
        connectionSource: source,
        data: JSON.stringify({ connectionSource: source, remoteAddr: "x:1" }),
      }),
    ).toEqual({
      connectionSource: {
        sourceIp: "REDACTED",
        "x-geoip": "REDACTED",
        "user-agent": "keep",
      },
      data: JSON.stringify({
        connectionSource: {
          sourceIp: "REDACTED",
          "x-geoip": "REDACTED",
          "user-agent": "keep",
        },
        remoteAddr: "REDACTED",
      }),
    });
  });
});

const SHAPES_SCRIPT = path.resolve(
  import.meta.dirname,
  "../../../scripts/compare-cassette-shapes.mjs",
);

function writeCassette(directory: string, response: unknown): void {
  fs.mkdirSync(directory, { recursive: true });
  const interaction = {
    test: "t",
    method: "GET",
    path: "/v1/me?x=1",
    status: 200,
    request: null,
    response,
  };
  fs.writeFileSync(
    path.join(directory, "x.json"),
    JSON.stringify({ version: 1, interactions: [interaction] }),
  );
}

function compareShapes(before: unknown, after: unknown) {
  writeCassette(path.join(dir, "committed"), before);
  writeCassette(path.join(dir, "fresh"), after);
  return spawnSync(
    process.execPath,
    [SHAPES_SCRIPT, path.join(dir, "committed"), path.join(dir, "fresh")],
    { encoding: "utf8" },
  );
}

describe("cassette shape comparison", () => {
  it("passes when only values changed", () => {
    const result = compareShapes(
      { id: "1", n: 1, items: [{ a: 1 }] },
      { id: "2", n: 9, items: [{ a: 2 }, { a: 3 }] },
    );
    expect(result.status).toBe(0);
  });

  it("fails and names the request when a field is added or retyped", () => {
    const result = compareShapes({ id: "1" }, { id: 1, extra: true });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("x.json: t :: GET /v1/me");
  });
});
