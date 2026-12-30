import { vi } from "vitest";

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

export async function resolveAgentContextWith(
  overrides: Record<string, string>,
): Promise<void> {
  stubCleanAgentEnv(overrides);
  vi.resetModules();
  const { resolveAgentContext } =
    await import("../../src/utils/agent-context.js");
  await resolveAgentContext(vi.fn());
}

export function stubCleanAgentEnv(
  overrides: Record<string, string> = {},
): void {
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
