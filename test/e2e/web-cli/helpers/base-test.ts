import path from "node:path";
import {
  test as base,
  type BrowserContext,
  type TestInfo,
} from "playwright/test";
import {
  setupConsoleCapture,
  dumpConsoleOnFailure,
  markTestAsFailing,
} from "./test-helpers";
import { setupCIAuth } from "./setup-ci-auth";
import { isRemoteServer } from "./ci-auth";
import { TEST_COOKIE, testId, type TestReport } from "../terminal-replay-proxy";

// Tags this test's sockets for the record/replay proxy started in global
// setup, then fails the test on traffic replay had no recording for
// (docs/decisions/0001-record-and-replay-control-api-e2e.md, "Web CLI").
async function terminalReplay(
  context: BrowserContext,
  use: () => Promise<void>,
  testInfo: TestInfo,
): Promise<void> {
  const controlUrl = process.env.WEB_CLI_REPLAY_CONTROL_URL;
  const proxyUrl = process.env.TERMINAL_SERVER_URL;
  if (!controlUrl || !proxyUrl) {
    await use();
    return;
  }
  const replaying = process.env.E2E_MODE !== "record";
  const title = testInfo.titlePath
    .filter((part) => !part.endsWith(".test.ts"))
    .join(" > ");
  const id = testId(path.basename(testInfo.file, ".test.ts"), title);
  const query = `test=${encodeURIComponent(id)}`;

  await fetch(`${controlUrl}/__e2e/begin?${query}`, { method: "POST" });
  await context.addCookies([
    { name: TEST_COOKIE, value: encodeURIComponent(id), url: controlUrl },
  ]);
  const blocked: string[] = [];
  if (replaying) {
    // A page without serverUrl would reach the real server. Other hosts (the
    // domain-scoping tests' fakes) just fail to connect, as they do live.
    await context.routeWebSocket(
      (url) => !url.href.startsWith(proxyUrl),
      (ws) => {
        if (new URL(ws.url()).host.includes("ably")) {
          blocked.push(`${title}: socket to ${ws.url()} bypassed the proxy`);
        }
        void ws.close({ code: 1011, reason: "e2e replay: no network" });
      },
    );
  }

  await use();

  const response = await fetch(`${controlUrl}/__e2e/end?${query}`);
  const report = (await response.json()) as TestReport;
  for (const stall of report.stalls) {
    console.warn(`[Web CLI Replay] ${stall}`);
    testInfo.annotations.push({ type: "replay-stall", description: stall });
  }
  const misses = [...report.misses, ...blocked];
  if (misses.length > 0) {
    throw new Error(
      `e2e replay: terminal traffic with no recording. Re-record with \`pnpm test:web-cli:record\`.\n${misses.join("\n")}`,
    );
  }
}

// Extend the base test with our helpers
export const test = base.extend<{ terminalReplay: void }>({
  terminalReplay: [
    async ({ context }, use, testInfo) =>
      terminalReplay(context, use, testInfo),
    { auto: true },
  ],
  // Auto-inject helpers into each test
  page: async ({ page }, use, testInfo) => {
    if (!process.env.CI || process.env.VERBOSE_TESTS) {
      console.log(
        `[BaseTest] Page fixture setup for "${testInfo.title}" at ${new Date().toISOString()}`,
      );
      console.log(
        `[BaseTest] Worker index: ${testInfo.workerIndex}, Process ID: ${process.pid}`,
      );
    }

    // Setup console capture
    setupConsoleCapture(page);

    // Add page error handler to catch WebSocket errors
    page.on("pageerror", (error) => {
      // Only log errors that aren't rate limiting in CI
      if (
        !process.env.CI ||
        !error.message.includes("429") ||
        process.env.VERBOSE_TESTS
      ) {
        console.error("[Page Error]", error.message);
      }
    });

    // Add request failure handler
    page.on("requestfailed", (request) => {
      // Only log failures that aren't rate limiting in CI
      const errorText = request.failure()?.errorText || "";
      if (
        !process.env.CI ||
        !errorText.includes("429") ||
        process.env.VERBOSE_TESTS
      ) {
        console.error(
          "[Request Failed]",
          request.url(),
          request.failure()?.errorText,
        );
      }
    });

    // Add WebSocket frame handler for debugging
    if (!process.env.CI || process.env.VERBOSE_TESTS) {
      page.on("websocket", (ws) => {
        const wsCreatedAt = new Date().toISOString();
        console.log(`[WebSocket] Created at ${wsCreatedAt}, URL: ${ws.url()}`);
        console.log(
          `[WebSocket] Test: "${testInfo.title}", Process ID: ${process.pid}`,
        );

        // Log stack trace to understand WebSocket creation context
        const stack = new Error("Stack trace for WebSocket creation").stack;
        console.log(`[WebSocket] Creation stack trace:\n${stack}`);

        ws.on("framesent", (frame) => {
          if (process.env.VERBOSE_TESTS) {
            console.log(
              `[WebSocket] Sent at ${new Date().toISOString()}:`,
              frame.payload.toString().slice(0, 100),
            );
          }
          // Special handling for auth payloads in CI
          if (process.env.CI && frame.payload) {
            const payloadStr = frame.payload.toString();
            if (
              payloadStr.includes('"apiKey"') ||
              payloadStr.includes('"accessToken"')
            ) {
              // This is likely an auth payload - check for CI auth token
              const hasCIToken = payloadStr.includes('"ciAuthToken"');
              console.log(
                `[WebSocket] Auth payload sent, CI token included: ${hasCIToken}`,
              );
            }
          }
        });

        ws.on("framereceived", (frame) => {
          if (process.env.VERBOSE_TESTS) {
            console.log(
              `[WebSocket] Received at ${new Date().toISOString()}:`,
              frame.payload.toString().slice(0, 100),
            );
          }
        });

        ws.on("close", () => {
          console.log(
            `[WebSocket] Closed at ${new Date().toISOString()} (was created at ${wsCreatedAt})`,
          );
        });

        ws.on("socketerror", (error) => {
          // Only log non-rate-limit errors or in verbose mode
          const errorStr = error.toString();
          if (!errorStr.includes("429") || process.env.VERBOSE_TESTS) {
            console.error(
              `[WebSocket] Error at ${new Date().toISOString()}:`,
              error,
            );
          }
        });
      });
    } else {
      // Still handle WebSocket errors even in quiet mode
      page.on("websocket", (ws) => {
        ws.on("socketerror", (error) => {
          // Only log non-rate-limit errors or in verbose mode
          const errorStr = error.toString();
          if (!errorStr.includes("429") || process.env.VERBOSE_TESTS) {
            console.error(
              `[WebSocket] Error at ${new Date().toISOString()}:`,
              error,
            );
          }
        });
      });
    }

    // Setup CI authentication if enabled
    await setupCIAuth(page);

    // Set viewport for consistency
    await page.setViewportSize({ width: 1280, height: 720 });

    // Use the page
    if (!process.env.CI || process.env.VERBOSE_TESTS) {
      console.log(
        `[BaseTest] Handing page to test at ${new Date().toISOString()}`,
      );
    }

    await use(page);

    if (!process.env.CI || process.env.VERBOSE_TESTS) {
      console.log(
        `[BaseTest] Test finished using page at ${new Date().toISOString()}`,
      );
    }

    // Handle test failure
    if (testInfo.status === "failed") {
      console.log(`[BaseTest] Test "${testInfo.title}" failed`);
      markTestAsFailing();
    }

    // Dump console on failure
    dumpConsoleOnFailure();

    // Add a small delay between tests when running against the remote server
    if (isRemoteServer()) {
      await page.waitForTimeout(1000);
    }

    if (!process.env.CI || process.env.VERBOSE_TESTS) {
      console.log(
        `[BaseTest] Page fixture cleanup complete for "${testInfo.title}" at ${new Date().toISOString()}`,
      );
    }
  },
});

// Re-export expect and other utilities
export { expect } from "playwright/test";
export {
  getTestUrl,
  buildTestUrl,
  log,
  reloadPageWithRateLimit,
} from "./test-helpers";
