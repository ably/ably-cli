// Load environment variables from .env file for tests
import { config } from "dotenv";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { exec } from "node:child_process";
import type * as Ably from "@ably/pubsub-server";
import type { SpacesClient } from "@ably/spaces";
import type { ChatClient } from "@ably/chat";

// Import types for test mocks
import type { MockConfigManager } from "./helpers/mock-config-manager.js";

// Global type declarations for test mocks
declare global {
  var __TEST_MOCKS__:
    | {
        ablyRestMock: Ably.PubSubHttpClient;
        ablyChatMock?: ChatClient;
        ablySpacesMock?: SpacesClient;
        ablyRealtimeMock?: Ably.PubSubRealtimeClient;
        configManager?: MockConfigManager;
        [key: string]: unknown;
      }
    | undefined;
}

// Ensure we're in test mode for all tests
process.env.ABLY_CLI_TEST_MODE = "true";

// Track active resources for cleanup
const activeClients: (Ably.PubSubHttpClient | Ably.PubSubRealtimeClient)[] = [];
const globalProcessRegistry = new Set<number>();

// Global process tracking function
export function trackProcess(pid: number): void {
  globalProcessRegistry.add(pid);
  if (process.env.E2E_DEBUG === "true" || process.env.TEST_DEBUG === "true") {
    console.log(`Tracking process PID: ${pid}`);
  }
}

// Global process cleanup function
export async function cleanupGlobalProcesses(): Promise<void> {
  if (globalProcessRegistry.size > 0) {
    if (process.env.E2E_DEBUG === "true" || process.env.TEST_DEBUG === "true") {
      console.log(
        `Cleaning up ${globalProcessRegistry.size} tracked processes...`,
      );
    }

    for (const pid of globalProcessRegistry) {
      try {
        // Check if process exists before trying to kill
        process.kill(pid, 0);
        if (
          process.env.E2E_DEBUG === "true" ||
          process.env.TEST_DEBUG === "true"
        ) {
          console.log(`Killing tracked process PID: ${pid}`);
        }

        // Try graceful kill first
        process.kill(pid, "SIGTERM");
        await new Promise((resolve) => setTimeout(resolve, 200));

        // Check if still alive and force kill
        try {
          process.kill(pid, 0);
          process.kill(pid, "SIGKILL");
          if (
            process.env.E2E_DEBUG === "true" ||
            process.env.TEST_DEBUG === "true"
          ) {
            console.log(`Force killed PID: ${pid}`);
          }
        } catch {
          // Ignore errors
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          // Process already dead
        } else {
          console.warn(`Error killing process ${pid}:`, error);
        }
      }
    }

    globalProcessRegistry.clear();
  }

  // Also kill any leftover subscribers this process started. Only its own:
  // replayed E2E files run in parallel, and a machine-wide pkill killed
  // other files' subscribers mid-test.
  for (const pid of await descendantsMatching(
    /bin\/run\.js.*subscribe|ably.*subscribe/,
  )) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone
    }
  }
}

/** PIDs of this process's descendants whose command line matches. */
function descendantsMatching(pattern: RegExp): Promise<number[]> {
  return new Promise((resolve) => {
    exec("ps -A -o pid=,ppid=,command=", (error, stdout) => {
      if (error) {
        resolve([]);
        return;
      }
      const rows = stdout
        .split("\n")
        .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({
          pid: Number(m[1]),
          ppid: Number(m[2]),
          command: m[3]!,
        }));
      const ours = new Set([process.pid]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const row of rows) {
          if (ours.has(row.ppid) && !ours.has(row.pid)) {
            ours.add(row.pid);
            grew = true;
          }
        }
      }
      resolve(
        rows
          .filter((r) => r.pid !== process.pid && ours.has(r.pid))
          .filter(
            (r) => pattern.test(r.command) && !r.command.startsWith("ps "),
          )
          .map((r) => r.pid),
      );
    });
  });
}

/**
 * Utility to track an Ably client for cleanup
 */
export function trackAblyClient(
  client: Ably.PubSubHttpClient | Ably.PubSubRealtimeClient,
): void {
  if (!activeClients.includes(client)) {
    activeClients.push(client);
  }
}

// Global cleanup function
export async function globalCleanup(): Promise<void> {
  const clientCount = activeClients.length;
  if (
    clientCount > 0 &&
    (process.env.E2E_DEBUG === "true" || process.env.TEST_DEBUG === "true")
  ) {
    console.log(`Cleaning up ${clientCount} active Ably clients...`);
  }

  // Clean up processes first
  await cleanupGlobalProcesses();

  // Close all clients with timeout
  const cleanup = activeClients.map(async (client) => {
    return new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        resolve(); // Force resolve after timeout
      }, 2000); // 2 second timeout per client

      try {
        if ("connection" in client) {
          if (
            client.connection.state === "closed" ||
            client.connection.state === "failed"
          ) {
            clearTimeout(timeout);
            resolve();
          } else {
            client.connection.once("closed", () => {
              clearTimeout(timeout);
              resolve();
            });
            client.connection.once("failed", () => {
              clearTimeout(timeout);
              resolve();
            });
            client.close();
          }
        } else {
          clearTimeout(timeout);
          resolve();
        }
      } catch {
        clearTimeout(timeout);
        resolve();
      }
    });
  });

  // Wait for all cleanups with overall timeout
  try {
    await Promise.race([
      Promise.all(cleanup),
      new Promise((resolve) => setTimeout(resolve, 5000)), // 5 second overall timeout
    ]);
  } catch {
    // Ignore cleanup errors
  }

  // Clear arrays
  activeClients.length = 0;

  // Force garbage collection if available
  if (globalThis.gc) {
    globalThis.gc();
  }
}

// Load environment variables from .env
const envPath = resolve(process.cwd(), ".env");

if (existsSync(envPath)) {
  const result = config({ path: envPath });

  if (result.error) {
    console.warn(`Warning: Error loading .env file: ${result.error.message}`);
  } else if (
    result.parsed &&
    (process.env.E2E_DEBUG === "true" || process.env.TEST_DEBUG === "true")
  ) {
    console.log(`Loaded environment variables from .env file for tests`);
  }
} else if (
  process.env.E2E_DEBUG === "true" ||
  process.env.TEST_DEBUG === "true"
) {
  console.log(
    "No .env file found. Using environment variables from current environment.",
  );
}
