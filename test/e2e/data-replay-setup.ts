import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect } from "vitest";
import { startDataProxy, type DataProxy } from "../helpers/e2e-data-proxy.js";

// Setup for the e2e project (docs/decisions/0001-record-and-replay-control-api-e2e.md).
// Every data plane call, from CLI subprocesses and in-process SDK clients,
// goes through one proxy per file via ABLY_URL. E2E_MODE=record forwards to
// Ably and writes cassettes/data/<file>.json; anything else replays it.
const mode = process.env.E2E_MODE === "record" ? "record" : "replay";
const cassetteDir =
  process.env.E2E_CASSETTE_DIR ??
  path.resolve(import.meta.dirname, "cassettes");

let proxy: DataProxy | undefined;
let configDir: string | undefined;
const previousConfigDir = process.env.ABLY_CLI_CONFIG_DIR;

beforeEach(() => {
  proxy?.setTest(expect.getState().currentTestName ?? "(hooks)");
});

beforeAll(async () => {
  const testPath = expect.getState().testPath;
  if (!testPath) throw new Error("e2e replay: no test path");
  const relative = path
    .relative(path.resolve(import.meta.dirname), testPath)
    .replace(/\.test\.ts$/, ".json");
  // A developer's own CLI config (current app or account) would change which
  // requests the CLI makes, so each file starts from an empty one.
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), "ably-e2e-config-"));
  // Named like the default dir, which `config path` tests look for.
  process.env.ABLY_CLI_CONFIG_DIR = path.join(configDir, ".ably");
  proxy = await startDataProxy({
    mode,
    cassettePath: path.join(cassetteDir, "data", relative),
    upstream: process.env.E2E_DATA_UPSTREAM,
  });
  process.env.ABLY_URL = proxy.url;
});

afterEach(() => {
  proxy?.setTest("(hooks)");
  const misses = proxy?.takeMisses() ?? [];
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: data plane traffic with no recording. Re-record with \`pnpm test:e2e:record\`.\n${misses.join("\n")}`,
    );
  }
});

afterAll(async () => {
  const misses = proxy?.takeMisses() ?? [];
  await proxy?.stop();
  delete process.env.ABLY_URL;
  if (previousConfigDir === undefined) delete process.env.ABLY_CLI_CONFIG_DIR;
  else process.env.ABLY_CLI_CONFIG_DIR = previousConfigDir;
  if (configDir) fs.rmSync(configDir, { recursive: true, force: true });
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: data plane traffic in hooks with no recording.\n${misses.join("\n")}`,
    );
  }
});
