import { describe, it, expect, beforeEach, vi } from "vitest";
import { runCommand } from "@oclif/test";
import { getMockAblyRealtime } from "../../../helpers/mock-ably-realtime.js";
import { captureJsonLogs } from "../../../helpers/ndjson.js";
import {
  standardHelpTests,
  standardArgValidationTests,
  standardFlagTests,
} from "../../../helpers/standard-tests.js";

describe("logs:subscribe command", () => {
  beforeEach(() => {
    const mock = getMockAblyRealtime();
    const channel = mock.channels._getChannel("[meta]log");

    // Configure connection.once to immediately call callback for 'connected'
    mock.connection.once.mockImplementation(
      (event: string, callback: () => void) => {
        if (event === "connected") {
          callback();
        }
      },
    );

    // Configure channel.once to immediately call callback for 'attached'
    channel.once.mockImplementation((event: string, callback: () => void) => {
      if (event === "attached") {
        channel.state = "attached";
        callback();
      }
    });
  });

  standardHelpTests("logs:subscribe", import.meta.url);
  standardArgValidationTests("logs:subscribe", import.meta.url);
  standardFlagTests("logs:subscribe", import.meta.url, [
    "--rewind",
    "--type",
    "--json",
  ]);

  describe("functionality", () => {
    it("should subscribe to log channel and show initial message", async () => {
      const { stderr } = await runCommand(["logs:subscribe"], import.meta.url);

      expect(stderr).toContain("Subscribed to app logs");
      expect(stderr).toContain("Press Ctrl+C to exit");
    });

    it("should subscribe to specific log types", async () => {
      const mock = getMockAblyRealtime();
      const channel = mock.channels._getChannel("[meta]log");

      await runCommand(
        ["logs:subscribe", "--type", "channel.lifecycle"],
        import.meta.url,
      );

      // Verify subscribe was called with the specific type
      expect(channel.subscribe).toHaveBeenCalledWith(
        "channel.lifecycle",
        expect.any(Function),
      );
    });

    it("should configure rewind when --rewind is specified", async () => {
      const mock = getMockAblyRealtime();

      await runCommand(["logs:subscribe", "--rewind", "10"], import.meta.url);

      // Verify channel was gotten with rewind params
      expect(mock.channels.get).toHaveBeenCalledWith("[meta]log", {
        params: { rewind: "10" },
      });
    });
  });

  describe("rewind and type filtering", () => {
    it("should set rewind channel param when --rewind > 0", async () => {
      const mock = getMockAblyRealtime();

      await runCommand(["logs:subscribe", "--rewind", "5"], import.meta.url);

      expect(mock.channels.get).toHaveBeenCalledWith("[meta]log", {
        params: { rewind: "5" },
      });
    });

    it("should subscribe only to --type when provided", async () => {
      const mock = getMockAblyRealtime();
      const channel = mock.channels._getChannel("[meta]log");

      await runCommand(
        ["logs:subscribe", "--type", "channel.presence"],
        import.meta.url,
      );

      // Should only subscribe to the specified type
      expect(channel.subscribe).toHaveBeenCalledWith(
        "channel.presence",
        expect.any(Function),
      );
      // Should NOT subscribe to other types
      const subscribeCalls = channel.subscribe.mock.calls.filter(
        (call: unknown[]) => typeof call[0] === "string",
      );
      expect(subscribeCalls).toHaveLength(1);
      expect(subscribeCalls[0][0]).toBe("channel.presence");
    });

    it("should subscribe without a name filter when --type is omitted", async () => {
      const mock = getMockAblyRealtime();
      const channel = mock.channels._getChannel("[meta]log");

      await runCommand(["logs:subscribe"], import.meta.url);

      expect(channel.subscribe).toHaveBeenCalledTimes(1);
      expect(channel.subscribe).toHaveBeenCalledWith(expect.any(Function));
    });
  });

  describe("JSON output", () => {
    it.each([
      { name: "some.other.event", expected: "some.other.event" },
      { name: undefined, expected: "unknown" },
    ])(
      "should emit events named $name when --type is omitted",
      async ({ name, expected }) => {
        const mock = getMockAblyRealtime();
        const channel = mock.channels._getChannel("[meta]log");

        const records = await captureJsonLogs(async () => {
          const commandPromise = runCommand(
            ["logs:subscribe", "--json"],
            import.meta.url,
          );

          await vi.waitFor(() => {
            expect(channel.subscribe).toHaveBeenCalled();
          });

          channel._emit({
            name,
            data: { detail: "test" },
            timestamp: Date.now(),
            id: "log-456",
          });

          await commandPromise;
        });

        // The mock also delivers channel state changes to unfiltered listeners
        const events = records.filter(
          (r) => r.type === "event" && r.log?.id === "log-456",
        );
        expect(events).toHaveLength(1);
        expect(events[0].log).toMatchObject({
          logType: expected,
          data: { detail: "test" },
        });
      },
    );

    it("should emit JSON envelope with command for --json events", async () => {
      const mock = getMockAblyRealtime();
      const channel = mock.channels._getChannel("[meta]log");

      // Capture the subscribe callback for channel.lifecycle type
      let logCallback: ((message: unknown) => void) | null = null;
      channel.subscribe.mockImplementation(
        (
          eventOrCallback: string | ((msg: unknown) => void),
          callback?: (msg: unknown) => void,
        ) => {
          if (
            typeof eventOrCallback === "string" &&
            eventOrCallback === "channel.lifecycle" &&
            callback
          ) {
            logCallback = callback;
          }
        },
      );

      const records = await captureJsonLogs(async () => {
        const commandPromise = runCommand(
          ["logs:subscribe", "--type", "channel.lifecycle", "--json"],
          import.meta.url,
        );

        await vi.waitFor(() => {
          expect(logCallback).not.toBeNull();
        });

        logCallback!({
          name: "channel.lifecycle",
          data: { channelName: "test-ch", state: "attached" },
          timestamp: Date.now(),
          id: "log-123",
        });

        await commandPromise;
      });
      const events = records.filter(
        (r) => r.type === "event" && r.log?.logType === "channel.lifecycle",
      );
      expect(events.length).toBeGreaterThan(0);
      const record = events[0];
      expect(record).toHaveProperty("type", "event");
      expect(record).toHaveProperty("command", "logs:subscribe");
      expect(record).toHaveProperty("log");
      expect(record.log).toHaveProperty("logType", "channel.lifecycle");
    });
  });

  describe("error handling", () => {
    it("should handle missing mock client in test mode", async () => {
      // Clear the realtime mock
      if (globalThis.__TEST_MOCKS__) {
        delete globalThis.__TEST_MOCKS__.ablyRealtimeMock;
      }

      const { error } = await runCommand(["logs:subscribe"], import.meta.url);

      expect(error).toBeDefined();
      expect(error?.message).toMatch(/No mock|client/i);
    });

    it("should handle capability error gracefully", async () => {
      const mock = getMockAblyRealtime();
      const channel = mock.channels._getChannel("[meta]log");

      channel.subscribe.mockRejectedValue(
        Object.assign(
          new Error("Channel denied access based on given capability"),
          {
            code: 40160,
            statusCode: 401,
            href: "https://help.ably.io/error/40160",
          },
        ),
      );

      const { error } = await runCommand(["logs:subscribe"], import.meta.url);

      expect(error).toBeDefined();
      expect(error?.message).toContain("Channel denied access");
    });
  });
});
