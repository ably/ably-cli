import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeEach, expect } from "vitest";
import {
  startControlProxy,
  type ControlProxy,
} from "../helpers/e2e-control-proxy.js";
import { redactTaskErrors } from "../helpers/e2e-test-helper.js";

// Setup for the e2e-control project (docs/decisions/0001-record-and-replay-control-api-e2e.md).
// E2E_MODE=record runs against the real Control API and writes the cassette;
// anything else replays it with no secrets.
const mode = process.env.E2E_MODE === "record" ? "record" : "replay";
const cassetteDir =
  process.env.E2E_CASSETTE_DIR ??
  path.resolve(import.meta.dirname, "cassettes");

// Replay's placeholder key needs the recorded app ID, so the recording keeps
// the key's name (never its secret). vitest.config.ts reads it.
const keyName = process.env.E2E_ABLY_API_KEY?.split(":")[0];
if (mode === "record" && keyName) {
  fs.mkdirSync(cassetteDir, { recursive: true });
  fs.writeFileSync(path.join(cassetteDir, "e2e-key-name"), `${keyName}\n`);
}

// Vitest keeps the last test's name during beforeAll/afterAll, so calls made
// in those hooks would be filed under whichever test happened to run last.
let currentTest = "(hooks)";
const previousConfigDir = process.env.ABLY_CLI_CONFIG_DIR;

// Started while this file loads, not in beforeAll, so calls a test file
// makes at import time also go through the proxy and the empty config dir.
const testPath = expect.getState().testPath;
if (!testPath) throw new Error("e2e replay: no test path");
const relative = path
  .relative(path.resolve(import.meta.dirname), testPath)
  .replace(/\.test\.ts$/, ".json");
const proxy: ControlProxy = await startControlProxy({
  mode,
  cassettePath: path.join(cassetteDir, relative),
  currentTest: () => currentTest,
});
process.env.ABLY_CONTROL_HOST = proxy.host;
// A developer's own CLI config (current app, account) must not change
// which requests the CLI makes, or replay stops matching the recording.
// This file also runs in the e2e project, so it owns the dir for both.
const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "ably-e2e-config-"));
// Named like the default dir, which `config path` tests look for.
process.env.ABLY_CLI_CONFIG_DIR = path.join(configDir, ".ably");

beforeEach(() => {
  currentTest = expect.getState().currentTestName ?? "(hooks)";
});

afterEach(({ task }) => {
  // Assertion diffs can quote CLI output, and CI logs are public.
  redactTaskErrors(task.result?.errors);
  currentTest = "(hooks)";
  const misses = proxy.takeMisses();
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: requests with no recording. Re-record with \`pnpm test:e2e:record\`.\n${misses.join("\n")}`,
    );
  }
});

afterAll(async () => {
  const misses = proxy.takeMisses();
  await proxy.stop();
  delete process.env.ABLY_CONTROL_HOST;
  if (previousConfigDir === undefined) delete process.env.ABLY_CLI_CONFIG_DIR;
  else process.env.ABLY_CLI_CONFIG_DIR = previousConfigDir;
  fs.rmSync(configDir, { recursive: true, force: true });
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: requests in hooks with no recording.\n${misses.join("\n")}`,
    );
  }
});
