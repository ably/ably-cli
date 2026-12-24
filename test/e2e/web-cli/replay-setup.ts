import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getTerminalServerUrl } from "./helpers/ci-auth";
import { startTerminalProxy } from "./terminal-replay-proxy";

// Global setup half of Web CLI record/replay
// (docs/decisions/0001-record-and-replay-control-api-e2e.md, "Web CLI").
// E2E_MODE=record runs against the real terminal server and writes cassettes;
// anything else replays them with no secrets and no network.

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const isRecording = (): boolean => process.env.E2E_MODE === "record";

const REPLAY_SIGNING_SECRET = "replay-placeholder-signing-secret";

/** Starts the proxy and points the tests at it. Returns its stop function. */
export async function startWebCliReplay(): Promise<() => Promise<void>> {
  const cassetteDir =
    process.env.E2E_WEB_CLI_CASSETTE_DIR ?? path.join(__dirname, "cassettes");
  const keyNameFile = path.join(cassetteDir, "e2e-key-name");
  const recording = isRecording();
  const upstream = getTerminalServerUrl();

  if (recording) {
    // Replay's placeholder key keeps the recorded key name (never its secret).
    const keyName = process.env.E2E_ABLY_API_KEY?.split(":")[0];
    if (keyName) {
      fs.mkdirSync(cassetteDir, { recursive: true });
      fs.writeFileSync(keyNameFile, `${keyName}\n`);
    }
  } else {
    const keyName = fs.existsSync(keyNameFile)
      ? fs.readFileSync(keyNameFile, "utf8").trim()
      : "replay.placeholder";
    // Placeholders only get past the tests' "key required" guards and signing.
    process.env.E2E_ABLY_API_KEY = `${keyName}:replay-placeholder-secret`;
    process.env.ABLY_API_KEY = process.env.E2E_ABLY_API_KEY;
    process.env.TERMINAL_SERVER_SIGNING_SECRET = REPLAY_SIGNING_SECRET;
    process.env.SIGNING_SECRET = REPLAY_SIGNING_SECRET;
    process.env.DISABLE_RATE_LIMIT = "true";
    process.env.SKIP_INITIAL_DELAY = "true";
  }

  const proxy = await startTerminalProxy({
    mode: recording ? "record" : "replay",
    cassetteDir,
    upstream,
    secrets: [
      process.env.E2E_ABLY_API_KEY,
      process.env.ABLY_API_KEY,
      process.env.E2E_ABLY_ACCESS_TOKEN,
      process.env.ABLY_ACCESS_TOKEN,
      process.env.TERMINAL_SERVER_SIGNING_SECRET,
      process.env.SIGNING_SECRET,
    ],
    stallMs: Number(process.env.E2E_WEB_CLI_REPLAY_STALL_MS ?? 5000),
    maxGapMs: Number(process.env.E2E_WEB_CLI_REPLAY_MAX_GAP_MS ?? 250),
  });

  // Workers inherit env set in global setup; specs read this at import time.
  process.env.TERMINAL_SERVER_URL = proxy.url;
  process.env.WEB_CLI_REPLAY_CONTROL_URL = proxy.controlUrl;
  console.log(
    `[Web CLI ${recording ? "Record" : "Replay"}] terminal proxy at ${proxy.url}${recording ? ` -> ${upstream}` : ""}`,
  );
  return proxy.stop;
}
