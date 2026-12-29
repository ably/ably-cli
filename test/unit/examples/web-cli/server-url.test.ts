import { describe, expect, it } from "vitest";
import {
  DEVELOPMENT_WEBSOCKET_URL,
  PRODUCTION_WEBSOCKET_URL,
  isLoopbackHost,
  resolveWebSocketUrl,
} from "../../../../examples/web-cli/src/lib/server-url.js";

const ATTACKER_URL = "wss://attacker.example";
const LOCAL_TERMINAL_URL = "ws://localhost:8080";

describe("isLoopbackHost", () => {
  it.each(["localhost", "127.0.0.1", "[::1]"])("accepts %s", (hostname) => {
    expect(isLoopbackHost(hostname)).toBe(true);
  });

  it.each([
    "cli-web-cli.vercel.app",
    "localhost.attacker.example",
    "127.0.0.1.attacker.example",
    "attacker-localhost.example",
    "192.168.1.20",
  ])("rejects %s", (hostname) => {
    expect(isLoopbackHost(hostname)).toBe(false);
  });
});

describe("resolveWebSocketUrl", () => {
  it.each(["localhost", "127.0.0.1", "[::1]"])(
    "uses serverUrl when served from %s",
    (hostname) => {
      expect(
        resolveWebSocketUrl({
          search: `?serverUrl=${LOCAL_TERMINAL_URL}`,
          hostname,
          ciMode: false,
        }),
      ).toBe(LOCAL_TERMINAL_URL);
    },
  );

  it.each([
    "cli-web-cli.vercel.app",
    "localhost.attacker.example",
    "192.168.1.20",
  ])("ignores serverUrl when served from %s", (hostname) => {
    expect(
      resolveWebSocketUrl({
        search: `?serverUrl=${ATTACKER_URL}`,
        hostname,
        ciMode: false,
      }),
    ).toBe(PRODUCTION_WEBSOCKET_URL);
  });

  it("falls back to the development server in CI mode when serverUrl is ignored", () => {
    expect(
      resolveWebSocketUrl({
        search: `?serverUrl=${ATTACKER_URL}`,
        hostname: "cli-web-cli.vercel.app",
        ciMode: true,
      }),
    ).toBe(DEVELOPMENT_WEBSOCKET_URL);
  });

  it.each([
    [false, PRODUCTION_WEBSOCKET_URL],
    [true, DEVELOPMENT_WEBSOCKET_URL],
  ])(
    "returns the default server when serverUrl is absent (ciMode %s)",
    (ciMode, expected) => {
      expect(
        resolveWebSocketUrl({
          search: "?mode=drawer",
          hostname: "localhost",
          ciMode,
        }),
      ).toBe(expected);
    },
  );
});
