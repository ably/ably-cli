import {
  type AgentResult,
  determineAgent,
  KNOWN_AGENTS,
} from "@vercel/detect-agent";

import { getAgentName, getCliVersion } from "./version.js";
import isWebCliMode from "./web-mode.js";

export type TelemetryMode = "send" | "off" | "log";

interface TtyStream {
  isTTY?: boolean;
}

const KNOWN_AGENT_NAMES: readonly string[] = Object.values(
  KNOWN_AGENTS,
).toSorted((a, b) => b.length - a.length);

let agentTokens: Record<string, string> = {};
let resolved = false;

export function getTelemetryMode(
  env: NodeJS.ProcessEnv = process.env,
): TelemetryMode {
  const doNotTrack = env.DO_NOT_TRACK?.trim().toLowerCase() ?? "";
  if (!["", "0", "false"].includes(doNotTrack)) return "off";

  const telemetry = env.ABLY_TELEMETRY?.trim().toLowerCase() ?? "";
  if (telemetry === "log") return "log";
  if (["", "1", "true"].includes(telemetry)) return "send";
  return "off";
}

export function normalizeAgentName(name: string): string {
  const value = name.trim().toLowerCase();
  const match = KNOWN_AGENT_NAMES.find(
    (known) =>
      value === known ||
      (value.startsWith(known) && !/^[a-z0-9]/.test(value.slice(known.length))),
  );
  return match ?? "other";
}

export function isInteractiveRun(
  env: NodeJS.ProcessEnv = process.env,
  stdin: TtyStream = process.stdin,
  stdout: TtyStream = process.stdout,
): boolean {
  return (
    Boolean(stdin.isTTY && stdout.isTTY) &&
    env.ABLY_CLI_NON_INTERACTIVE !== "true"
  );
}

export async function resolveAgentContext(
  log: (message: string) => void,
): Promise<void> {
  if (resolved) return;
  resolved = true;

  const mode = getTelemetryMode();
  if (mode === "off" || isWebCliMode()) return;

  let detected: AgentResult;
  try {
    detected = await determineAgent();
  } catch {
    return;
  }

  const { agent } = detected;
  const tokens = {
    ...(agent && { agent: normalizeAgentName(agent.name) }),
    interactive: String(isInteractiveRun()),
  };

  if (mode === "log") {
    log(
      `ABLY_TELEMETRY=log: would add "${formatAgents(tokens)}" to the Ably-Agent header. Nothing was added.`,
    );
    return;
  }

  agentTokens = tokens;
}

export function getAgents(): Record<string, string> {
  return { [getAgentName()]: getCliVersion(), ...agentTokens };
}

export function getAblyAgentHeader(): string {
  return formatAgents(getAgents());
}

function formatAgents(agents: Record<string, string>): string {
  return Object.entries(agents)
    .map(([name, version]) => `${name}/${version}`)
    .join(" ");
}
