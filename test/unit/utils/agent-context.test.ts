import { describe, it, expect, afterEach, vi } from "vitest";

import {
  getTelemetryMode,
  isInteractiveRun,
  normalizeAgentName,
} from "../../../src/utils/agent-context.js";
import { getCliVersion } from "../../../src/utils/version.js";

const AGENT_ENV_VARS = [
  "AI_AGENT",
  "ANTIGRAVITY_AGENT",
  "AUGMENT_AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE",
  "CLAUDE_CODE_IS_COWORK",
  "CODEX_CI",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "COPILOT_AGENT_SESSION_ID",
  "COPILOT_CLI",
  "CURSOR_AGENT",
  "CURSOR_EXTENSION_HOST_ROLE",
  "CURSOR_TRACE_ID",
  "GEMINI_CLI",
  "OPENCODE",
  "OPENCODE_CLIENT",
  "REPL_ID",
];

function stubCleanEnv(overrides: Record<string, string> = {}): void {
  for (const name of [
    ...AGENT_ENV_VARS,
    "DO_NOT_TRACK",
    "ABLY_TELEMETRY",
    "ABLY_WEB_CLI_MODE",
  ]) {
    vi.stubEnv(name, "");
  }
  vi.stubEnv("ABLY_CLI_NON_INTERACTIVE", "true");
  for (const [name, value] of Object.entries(overrides)) {
    vi.stubEnv(name, value);
  }
}

async function loadAgentContext() {
  vi.resetModules();
  return import("../../../src/utils/agent-context.js");
}

async function resolvedHeader(
  overrides: Record<string, string>,
): Promise<string> {
  stubCleanEnv(overrides);
  const agentContext = await loadAgentContext();
  await agentContext.resolveAgentContext(vi.fn());
  return agentContext.getAblyAgentHeader();
}

describe("agent context", function () {
  const version = getCliVersion();

  afterEach(function () {
    vi.unstubAllEnvs();
  });

  describe("getTelemetryMode", function () {
    it("sends by default", function () {
      expect(getTelemetryMode({})).toBe("send");
    });

    it.each(["1", "true", "TRUE"])(
      "turns off when DO_NOT_TRACK is %s",
      function (value) {
        expect(getTelemetryMode({ DO_NOT_TRACK: value })).toBe("off");
      },
    );

    it.each(["false", "0"])(
      "turns off when ABLY_TELEMETRY is %s",
      function (value) {
        expect(getTelemetryMode({ ABLY_TELEMETRY: value })).toBe("off");
      },
    );

    it("logs instead of sending when ABLY_TELEMETRY is log", function () {
      expect(getTelemetryMode({ ABLY_TELEMETRY: "log" })).toBe("log");
    });

    it("lets DO_NOT_TRACK win over ABLY_TELEMETRY=log", function () {
      expect(
        getTelemetryMode({ DO_NOT_TRACK: "true", ABLY_TELEMETRY: "log" }),
      ).toBe("off");
    });

    it("keeps sending when DO_NOT_TRACK is 0", function () {
      expect(getTelemetryMode({ DO_NOT_TRACK: "0" })).toBe("send");
    });
  });

  describe("normalizeAgentName", function () {
    it.each(["claude", "cursor", "cursor-cli", "codex", "gemini"])(
      "keeps the known name %s",
      function (name) {
        expect(normalizeAgentName(name)).toBe(name);
      },
    );

    it("maps a versioned AI_AGENT value to its known name", function () {
      expect(normalizeAgentName("claude-code_2-1-353_agent")).toBe("claude");
    });

    it("ignores case and surrounding space", function () {
      expect(normalizeAgentName(" Claude ")).toBe("claude");
    });

    it.each(["my agent; rm -rf ~", "claudette", "acme-bot/1.0"])(
      "reports %s as other",
      function (name) {
        expect(normalizeAgentName(name)).toBe("other");
      },
    );
  });

  describe("isInteractiveRun", function () {
    const tty = { isTTY: true };
    const pipe = { isTTY: false };

    it("is interactive when stdin and stdout are terminals", function () {
      expect(isInteractiveRun({}, tty, tty)).toBe(true);
    });

    it("is not interactive when stdin is not a terminal", function () {
      expect(isInteractiveRun({}, pipe, tty)).toBe(false);
    });

    it("is not interactive when stdout is not a terminal", function () {
      expect(isInteractiveRun({}, tty, pipe)).toBe(false);
    });

    it("is not interactive with ABLY_CLI_NON_INTERACTIVE=true", function () {
      expect(
        isInteractiveRun({ ABLY_CLI_NON_INTERACTIVE: "true" }, tty, tty),
      ).toBe(false);
    });
  });

  describe("getAblyAgentHeader", function () {
    it("carries only the CLI version before the context is resolved", async function () {
      stubCleanEnv({ CLAUDECODE: "1" });
      const agentContext = await loadAgentContext();

      expect(agentContext.getAblyAgentHeader()).toBe(`ably-cli/${version}`);
    });

    it("names Claude Code", async function () {
      expect(await resolvedHeader({ CLAUDECODE: "1" })).toBe(
        `ably-cli/${version} agent/claude interactive/false`,
      );
    });

    it("names Claude Code from a versioned AI_AGENT value", async function () {
      expect(
        await resolvedHeader({ AI_AGENT: "claude-code_2-1-353_agent" }),
      ).toBe(`ably-cli/${version} agent/claude interactive/false`);
    });

    it.each([
      { name: "Cursor", env: { CURSOR_TRACE_ID: "t" }, agent: "cursor" },
      { name: "Cursor CLI", env: { CURSOR_AGENT: "1" }, agent: "cursor-cli" },
      { name: "Codex", env: { CODEX_CI: "1" }, agent: "codex" },
      { name: "Gemini CLI", env: { GEMINI_CLI: "1" }, agent: "gemini" },
    ])("names $name", async function ({ env, agent }) {
      expect(await resolvedHeader(env)).toBe(
        `ably-cli/${version} agent/${agent} interactive/false`,
      );
    });

    it("sends a free-form AI_AGENT value as other", async function () {
      expect(await resolvedHeader({ AI_AGENT: "Acme Bot 9000" })).toBe(
        `ably-cli/${version} agent/other interactive/false`,
      );
    });

    it("carries only the interactive flag when no agent is detected", async function () {
      expect(await resolvedHeader({})).toBe(
        `ably-cli/${version} interactive/false`,
      );
    });

    it.each([
      ["DO_NOT_TRACK", "true"],
      ["ABLY_TELEMETRY", "false"],
    ])("carries only the CLI version when %s=%s", async function (name, value) {
      expect(await resolvedHeader({ CLAUDECODE: "1", [name]: value })).toBe(
        `ably-cli/${version}`,
      );
    });

    it("prints the added fields once and sends none with ABLY_TELEMETRY=log", async function () {
      stubCleanEnv({ CLAUDECODE: "1", ABLY_TELEMETRY: "log" });
      const agentContext = await loadAgentContext();
      const log = vi.fn();

      await agentContext.resolveAgentContext(log);
      await agentContext.resolveAgentContext(log);

      expect(log).toHaveBeenCalledExactlyOnceWith(
        'ABLY_TELEMETRY=log: would add "agent/claude interactive/false" to the Ably-Agent header. Nothing was added.',
      );
      expect(agentContext.getAblyAgentHeader()).toBe(`ably-cli/${version}`);
    });

    it("adds nothing for the Web CLI", async function () {
      expect(
        await resolvedHeader({ CLAUDECODE: "1", ABLY_WEB_CLI_MODE: "true" }),
      ).toBe(`ably-web-cli/${version}`);
    });
  });

  describe("getAgents", function () {
    it("gives the SDK the same fields as the header", async function () {
      stubCleanEnv({ CLAUDECODE: "1" });
      const agentContext = await loadAgentContext();
      await agentContext.resolveAgentContext(vi.fn());

      expect(agentContext.getAgents()).toEqual({
        "ably-cli": version,
        agent: "claude",
        interactive: "false",
      });
    });
  });
});
