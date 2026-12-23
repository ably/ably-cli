import * as path from "node:path";
import { afterAll, afterEach, beforeAll, expect } from "vitest";
import {
  startControlProxy,
  type ControlProxy,
} from "../helpers/e2e-control-proxy.js";

// Setup for the e2e-control project (docs/decisions/0001-record-and-replay-control-api-e2e.md).
// E2E_MODE=record runs against the real Control API and writes the cassette;
// anything else replays it with no secrets.
const mode = process.env.E2E_MODE === "record" ? "record" : "replay";
const cassetteDir =
  process.env.E2E_CASSETTE_DIR ??
  path.resolve(import.meta.dirname, "cassettes");

let proxy: ControlProxy | undefined;

beforeAll(async () => {
  const testPath = expect.getState().testPath;
  if (!testPath) throw new Error("e2e replay: no test path");
  const relative = path
    .relative(path.resolve(import.meta.dirname), testPath)
    .replace(/\.test\.ts$/, ".json");
  proxy = await startControlProxy({
    mode,
    cassettePath: path.join(cassetteDir, relative),
    currentTest: () => expect.getState().currentTestName ?? "(hooks)",
  });
  process.env.ABLY_CONTROL_HOST = proxy.host;
});

afterEach(() => {
  const misses = proxy?.takeMisses() ?? [];
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: requests with no recording. Re-record with \`pnpm test:e2e:record\`.\n${misses.join("\n")}`,
    );
  }
});

afterAll(async () => {
  await proxy?.stop();
  delete process.env.ABLY_CONTROL_HOST;
});
