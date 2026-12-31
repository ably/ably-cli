import { describe, it, expect, afterEach, vi } from "vitest";
import { Config } from "@oclif/core";
import { AblyBaseCommand } from "../../../src/base-command.js";
import { getCliVersion } from "../../../src/utils/version.js";
import { stubCleanAgentEnv } from "../../helpers/agent-env.js";

// Create a test command that extends AblyBaseCommand
class TestCommand extends AblyBaseCommand {
  async run(): Promise<void> {
    // No-op for testing
  }

  // Expose protected methods for testing
  public testGetClientOptions(
    flags: Record<string, unknown>,
  ): Record<string, unknown> {
    return this.getClientOptions(flags);
  }
}

async function initCommand(env: Record<string, string>) {
  stubCleanAgentEnv(env);
  vi.resetModules();
  const { AblyBaseCommand: FreshBaseCommand } =
    await import("../../../src/base-command.js");

  class InitTestCommand extends FreshBaseCommand {
    async run(): Promise<void> {}

    public testGetClientOptions(
      flags: Record<string, unknown>,
    ): Record<string, unknown> {
      return this.getClientOptions(flags);
    }
  }

  const mockConfig = { runHook: vi.fn() } as unknown as Config;
  const command = new InitTestCommand([], mockConfig);
  const logToStderr = vi
    .spyOn(command, "logToStderr")
    .mockImplementation(() => {});
  await command.init();
  return { command, logToStderr };
}

describe("Agent Header Unit Tests", function () {
  afterEach(function () {
    delete process.env.ABLY_WEB_CLI_MODE;
  });

  describe("Ably SDK Agent Header", function () {
    it("should tag CLI traffic with the ably-cli agent by default", function () {
      const mockConfig = { runHook: vi.fn() } as unknown as Config;
      const command = new TestCommand([], mockConfig);

      const clientOptions = command.testGetClientOptions({
        "api-key": "test-key:secret",
      });

      expect(clientOptions.agents).toEqual({
        "ably-cli": getCliVersion(),
      });
    });

    it("should tag Web CLI traffic with the ably-web-cli agent", function () {
      process.env.ABLY_WEB_CLI_MODE = "true";
      const mockConfig = { runHook: vi.fn() } as unknown as Config;
      const command = new TestCommand([], mockConfig);

      const clientOptions = command.testGetClientOptions({
        "api-key": "test-key:secret",
      });

      expect(clientOptions.agents).toEqual({
        "ably-web-cli": getCliVersion(),
      });
    });
  });

  describe("Agent context after init", function () {
    afterEach(function () {
      vi.unstubAllEnvs();
    });

    it("should add the detected agent and interactive fields", async function () {
      const { command } = await initCommand({ CLAUDECODE: "1" });

      const clientOptions = command.testGetClientOptions({
        "api-key": "test-key:secret",
      });

      expect(clientOptions.agents).toEqual({
        "ably-cli": getCliVersion(),
        agent: "claude",
        interactive: "false",
      });
    });

    it("should print the fields to stderr and add none with ABLY_TELEMETRY=log", async function () {
      const { command, logToStderr } = await initCommand({
        CLAUDECODE: "1",
        ABLY_TELEMETRY: "log",
      });

      expect(logToStderr).toHaveBeenCalledExactlyOnceWith(
        'ABLY_TELEMETRY=log: would add "agent/claude interactive/false" to the Ably-Agent header. Nothing was added.',
      );
      expect(
        command.testGetClientOptions({ "api-key": "test-key:secret" }).agents,
      ).toEqual({ "ably-cli": getCliVersion() });
    });
  });

  describe("Version Format", function () {
    it("should format agent header correctly", function () {
      const version = getCliVersion();
      const expectedAgentHeader = `ably-cli/${version}`;

      // Should match the format: ably-cli/x.y.z or ably-cli/x.y.z-alpha.n
      expect(expectedAgentHeader).toMatch(
        /^ably-cli\/\d+\.\d+\.\d+(-alpha\.\d+)?$/,
      );
    });
  });
});
