import * as path from "node:path";
import { afterAll, afterEach, beforeEach, expect } from "vitest";
import { startDataProxy, type DataProxy } from "../helpers/e2e-data-proxy.js";

// Setup for the e2e project (docs/decisions/0001-record-and-replay-control-api-e2e.md).
// Every data plane call, from CLI subprocesses and in-process SDK clients,
// goes through one proxy per file via ABLY_URL. replay-setup.ts, which runs
// first, owns the empty CLI config dir. E2E_MODE=record forwards to
// Ably and writes cassettes/data/<file>.json; anything else replays it.
const mode = process.env.E2E_MODE === "record" ? "record" : "replay";
const cassetteDir =
  process.env.E2E_CASSETTE_DIR ??
  path.resolve(import.meta.dirname, "cassettes");

// Started while this file loads, not in beforeAll: test files can call
// Ably at import time (auth-tokens probes for token revocation), and that
// call has to be recorded and replayed like any other.
const testPath = expect.getState().testPath;
if (!testPath) throw new Error("e2e replay: no test path");
const relative = path
  .relative(path.resolve(import.meta.dirname), testPath)
  .replace(/\.test\.ts$/, ".json");
const proxy: DataProxy = await startDataProxy({
  mode,
  cassettePath: path.join(cassetteDir, "data", relative),
  upstream: process.env.E2E_DATA_UPSTREAM,
});
process.env.ABLY_URL = proxy.url;

beforeEach(() => {
  proxy.setTest(expect.getState().currentTestName ?? "(hooks)");
});

afterEach(() => {
  proxy.setTest("(hooks)");
  const misses = proxy.takeMisses();
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: data plane traffic with no recording. Re-record with \`pnpm test:e2e:record\`.\n${misses.join("\n")}`,
    );
  }
});

afterAll(async () => {
  const misses = proxy.takeMisses();
  await proxy.stop();
  delete process.env.ABLY_URL;
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: data plane traffic in hooks with no recording.\n${misses.join("\n")}`,
    );
  }
});
