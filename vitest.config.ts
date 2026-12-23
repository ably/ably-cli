import { existsSync, readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

// E2E files that only talk to the Control API. Every other E2E file is in the
// e2e project, which replays data plane traffic as well
// (docs/decisions/0001-record-and-replay-control-api-e2e.md).
const CONTROL_E2E_FILES = [
  "test/e2e/control-api.test.ts",
  "test/e2e/control/**/*.test.ts",
  "test/e2e/integrations/**/*.test.ts",
  "test/e2e/push/push-config-e2e.test.ts",
  "test/e2e/accounts/**/*.test.ts",
  "test/e2e/auth/auth-keys-e2e.test.ts",
  "test/e2e/stats/**/*.test.ts",
];
const RECORDING = process.env.E2E_MODE === "record";
// Name of the key the cassettes were recorded with, so replay's placeholder
// key points at the recorded app (see test/e2e/replay-setup.ts).
const RECORDED_KEY_NAME = existsSync("test/e2e/cassettes/e2e-key-name")
  ? readFileSync("test/e2e/cassettes/e2e-key-name", "utf8").trim()
  : "replay.app";
// Replay needs no secrets; these only get past the skip guards.
const REPLAY_CREDENTIALS = {
  E2E_ABLY_API_KEY: `${RECORDED_KEY_NAME}:REDACTED`,
  E2E_ABLY_ACCESS_TOKEN: "replay-access-token",
};

export default defineConfig({
  test: {
    // Needed for oclif testing
    disableConsoleIntercept: true,

    setupFiles: ["./test/setup.ts"],

    // Coverage configuration (shared across projects)
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      reportOnFailure: true,
      include: ["src/**/*.ts", "dist/src/**/*.js"],
      exclude: [
        "src/**/*.d.ts",
        "src/**/index.ts",
        "dist/src/**/index.js",
        "**/*.test.ts",
        "**/*.spec.ts",
      ],
      thresholds: {
        lines: 60,
        functions: 60,
        branches: 55,
        statements: 60,
      },
    },

    // Define separate projects for unit and integration tests
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["test/unit/**/*.test.ts"],
          setupFiles: ["./test/setup.ts", "./test/unit/setup.ts"],
          env: {
            ABLY_CLI_DEFAULT_DURATION: "0.25",
            ABLY_CLI_TEST_MODE: "true",
            ABLY_API_KEY: undefined,
          },
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["test/integration/**/*.test.ts"],
          exclude: ["**/node_modules/**", "**/dist/**"],
          env: {
            ABLY_CLI_DEFAULT_DURATION: "0.25",
            ABLY_CLI_TEST_MODE: "true",
            ABLY_API_KEY: undefined,
          },
          testTimeout: 20000, // Allow 20s per test for plenty of time on actions
        },
      },
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["test/e2e/**/*.test.ts"],
          // Exclude web-cli tests (use Playwright separately)
          exclude: [
            "**/node_modules/**",
            "**/dist/**",
            "test/e2e/web-cli/**/*.test.ts",
            ...CONTROL_E2E_FILES,
          ],
          // Data plane traffic is replayed too, and some of these files also
          // create apps or keys through the Control API.
          setupFiles: [
            "./test/setup.ts",
            "./test/e2e/setup.ts",
            "./test/e2e/replay-setup.ts",
            "./test/e2e/data-replay-setup.ts",
          ],
          env: {
            ABLY_API_KEY: undefined,
            // One fixed identity for CLI subprocesses that don't pass
            // --client-id, so runs don't mint a new MAU per fresh config dir.
            ABLY_CLIENT_ID: "cli-e2e-default",
            ...(RECORDING ? {} : REPLAY_CREDENTIALS),
          },
          testTimeout: 20000, // Allow 20s per test for plenty of time on actions
          hookTimeout: 60000, // 60 seconds for hooks
          sequence: { shuffle: false },
          // Recording stays sequential to avoid API rate limits; replay makes
          // no network calls.
          fileParallelism: !RECORDING,
        },
      },
      {
        extends: true,
        test: {
          name: "e2e-control",
          include: CONTROL_E2E_FILES,
          setupFiles: [
            "./test/setup.ts",
            "./test/e2e/setup.ts",
            "./test/e2e/replay-setup.ts",
          ],
          env: {
            ABLY_API_KEY: undefined,
            ABLY_CLIENT_ID: "cli-e2e-default",
            ...(RECORDING ? {} : REPLAY_CREDENTIALS),
          },
          testTimeout: 20000,
          hookTimeout: 60000,
          sequence: { shuffle: false },
          // Replay makes no network calls, so files can run side by side.
          fileParallelism: !RECORDING,
        },
      },
      {
        extends: true,
        test: {
          name: "hooks",
          include: ["test/hooks/**/*.test.ts"],
          // Exclude web-cli tests (use Playwright separately)
          exclude: ["**/node_modules/**", "**/dist/**"],
          env: {
            ABLY_API_KEY: undefined,
          },
        },
      },
      // TTY tests require a real pseudo-terminal (node-pty) — local only, not CI.
      // Gated behind VITEST_TTY=1 so `pnpm test` doesn't include them.
      // Run explicitly with: pnpm test:tty
      ...(process.env.VITEST_TTY === "1"
        ? [
            {
              extends: true,
              test: {
                name: "tty",
                include: ["test/tty/**/*.test.ts"],
                env: {
                  ABLY_CLI_TEST_MODE: "true",
                  ABLY_API_KEY: undefined,
                  // ABLY_CLI_DEFAULT_DURATION is intentionally omitted for TTY tests.
                  // TTY tests manage their own timing via explicit --duration flags
                  // and real PTY I/O, unlike unit tests that use the 250ms auto-exit.
                },
                testTimeout: 15000,
                // TTY tests are slow (real PTY I/O) — run sequentially
                fileParallelism: false,
                sequence: { shuffle: false },
              },
            },
          ]
        : []),
    ],
  },
});
