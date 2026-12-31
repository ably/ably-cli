import { describe, it, expect, afterEach, vi } from "vitest";
import { runCommand } from "@oclif/test";
import nock from "nock";

import { getCliVersion } from "../../../src/utils/version.js";
import { stubCleanAgentEnv } from "../../helpers/agent-env.js";

describe("status command Ably-Agent header", () => {
  afterEach(() => {
    nock.cleanAll();
    vi.unstubAllEnvs();
  });

  it("sends the agent context when checking status", async () => {
    stubCleanAgentEnv({ CLAUDECODE: "1" });
    const scope = nock("https://ably.com")
      .matchHeader(
        "Ably-Agent",
        `ably-cli/${getCliVersion()} agent/claude interactive/false`,
      )
      .get("/status/up.json")
      .reply(200, { status: true });

    const { error } = await runCommand(["status"], import.meta.url);

    expect(error).toBeUndefined();
    expect(scope.isDone()).toBe(true);
  });
});
