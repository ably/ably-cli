export const PRODUCTION_WEBSOCKET_URL = "wss://web-cli-terminal.ably.com";
export const DEVELOPMENT_WEBSOCKET_URL = "wss://web-cli-terminal.ably-dev.com";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTNAMES.has(hostname);
}

export function resolveWebSocketUrl({
  search,
  hostname,
  ciMode,
}: {
  search: string;
  hostname: string;
  ciMode: boolean;
}): string {
  const serverUrl = new URLSearchParams(search).get("serverUrl");
  if (serverUrl && isLoopbackHost(hostname)) {
    return serverUrl;
  }
  return ciMode ? DEVELOPMENT_WEBSOCKET_URL : PRODUCTION_WEBSOCKET_URL;
}
