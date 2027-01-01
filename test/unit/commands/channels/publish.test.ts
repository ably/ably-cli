import { describe, it, expect, beforeEach } from "vitest";
import { runCommand } from "@oclif/test";
import { getMockAblyRealtime } from "../../../helpers/mock-ably-realtime.js";
import { getMockAblyRest } from "../../../helpers/mock-ably-rest.js";
import { parseNdjsonLines } from "../../../helpers/ndjson.js";
import {
  standardHelpTests,
  standardArgValidationTests,
  standardFlagTests,
} from "../../../helpers/standard-tests.js";

describe("ChannelsPublish", function () {
  beforeEach(function () {
    // Initialize both mocks
    getMockAblyRealtime();
    getMockAblyRest();
  });

  standardHelpTests("channels:publish", import.meta.url);
  standardArgValidationTests("channels:publish", import.meta.url, {
    requiredArgs: ["test-channel"],
  });
  standardFlagTests("channels:publish", import.meta.url, [
    "--json",
    "--transport",
  ]);

  describe("functionality", function () {
    it("should publish a message using REST successfully", async function () {
      const restMock = getMockAblyRest();
      const channel = restMock.channels._getChannel("test-channel");

      const { stderr } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"hello"}',
          "--transport",
          "rest",
        ],
        import.meta.url,
      );

      expect(restMock.channels.get).toHaveBeenCalledWith("test-channel");
      expect(channel.publish).toHaveBeenCalledOnce();
      expect(channel.publish.mock.calls[0][0]).toEqual({ data: "hello" });
      expect(stderr).toContain("Message published to channel");
    });

    it("should publish a message using Realtime successfully", async function () {
      const realtimeMock = getMockAblyRealtime();
      const channel = realtimeMock.channels._getChannel("test-channel");

      const { stderr } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"realtime hello"}',
          "--transport",
          "realtime",
        ],
        import.meta.url,
      );

      expect(realtimeMock.channels.get).toHaveBeenCalledWith("test-channel");
      expect(channel.publish).toHaveBeenCalledOnce();
      expect(channel.publish.mock.calls[0][0]).toEqual({
        data: "realtime hello",
      });
      expect(stderr).toContain("Message published to channel");
    });

    it("should publish with specified event name", async function () {
      const restMock = getMockAblyRest();
      const channel = restMock.channels._getChannel("test-channel");

      await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"hello"}',
          "--transport",
          "rest",
          "--name",
          "custom-event",
        ],
        import.meta.url,
      );

      expect(channel.publish).toHaveBeenCalledOnce();
      const publishArgs = channel.publish.mock.calls[0][0];
      expect(publishArgs).toHaveProperty("name", "custom-event");
      expect(publishArgs).toHaveProperty("data", "hello");
    });

    it("should publish multiple messages with --count", async function () {
      const restMock = getMockAblyRest();
      const channel = restMock.channels._getChannel("test-channel");

      const { stderr } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"count test"}',
          "--transport",
          "rest",
          "--count",
          "3",
          "--delay",
          "0",
        ],
        import.meta.url,
      );

      expect(channel.publish).toHaveBeenCalledTimes(3);
      expect(stderr).toContain("messages published to channel");
    });

    it("should output JSON when requested", async function () {
      const restMock = getMockAblyRest();
      restMock.channels._getChannel("test-channel");

      const { stdout } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"hello"}',
          "--transport",
          "rest",
          "--json",
        ],
        import.meta.url,
      );

      // Parse NDJSON output — find the result record
      const records = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const jsonOutput = records.find((r) => r.type === "result");
      expect(jsonOutput).toBeDefined();
      expect(jsonOutput).toHaveProperty("type", "result");
      expect(jsonOutput).toHaveProperty("command", "channels:publish");
      expect(jsonOutput).toHaveProperty("success", true);
      expect(jsonOutput).toHaveProperty("publish");
      expect(jsonOutput.publish).toHaveProperty("channel", "test-channel");
    });

    it("should handle plain text messages", async function () {
      const restMock = getMockAblyRest();
      const channel = restMock.channels._getChannel("test-channel");

      await runCommand(
        [
          "channels:publish",
          "test-channel",
          "HelloWorld",
          "--transport",
          "rest",
        ],
        import.meta.url,
      );

      expect(channel.publish).toHaveBeenCalledOnce();
      // Plain text should be wrapped in data field
      const publishArgs = channel.publish.mock.calls[0][0];
      expect(publishArgs).toHaveProperty("data", "HelloWorld");
    });

    it("should use realtime transport by default when publishing multiple messages", async function () {
      const realtimeMock = getMockAblyRealtime();
      const restMock = getMockAblyRest();
      const realtimeChannel = realtimeMock.channels._getChannel("test-channel");
      const restChannel = restMock.channels._getChannel("test-channel");

      await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"Message {{.Count}}"}',
          "--count",
          "3",
          "--delay",
          "0",
        ],
        import.meta.url,
      );

      // With count > 1 and no explicit transport, should use realtime
      expect(realtimeChannel.publish).toHaveBeenCalledTimes(3);
      expect(restChannel.publish).not.toHaveBeenCalled();
    });

    it("should respect explicit rest transport flag for multiple messages", async function () {
      const realtimeMock = getMockAblyRealtime();
      const restMock = getMockAblyRest();
      const realtimeChannel = realtimeMock.channels._getChannel("test-channel");
      const restChannel = restMock.channels._getChannel("test-channel");

      await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"Message {{.Count}}"}',
          "--transport",
          "rest",
          "--count",
          "3",
          "--delay",
          "0",
        ],
        import.meta.url,
      );

      expect(restChannel.publish).toHaveBeenCalledTimes(3);
      expect(realtimeChannel.publish).not.toHaveBeenCalled();
    });

    it("should handle null serial from publish result (conflation)", async function () {
      const restMock = getMockAblyRest();
      const channel = restMock.channels._getChannel("test-channel");
      channel.publish.mockResolvedValue({ serials: [null] });

      const { stdout } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"hello"}',
          "--transport",
          "rest",
        ],
        import.meta.url,
      );

      // Should NOT display "null" as a serial
      expect(stdout).not.toContain("Serial:");
    });

    it("should use rest transport for single message by default", async function () {
      const realtimeMock = getMockAblyRealtime();
      const restMock = getMockAblyRest();
      const realtimeChannel = realtimeMock.channels._getChannel("test-channel");
      const restChannel = restMock.channels._getChannel("test-channel");

      await runCommand(
        ["channels:publish", "test-channel", '{"data":"Single message"}'],
        import.meta.url,
      );

      expect(restChannel.publish).toHaveBeenCalledOnce();
      expect(realtimeChannel.publish).not.toHaveBeenCalled();
    });

    it("should include serial in per-message output for multi-message publish", async function () {
      const restMock = getMockAblyRest();
      restMock.channels._getChannel("test-channel");

      const { stdout } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"count test"}',
          "--transport",
          "rest",
          "--count",
          "2",
          "--delay",
          "0",
        ],
        import.meta.url,
      );

      // Each message should show its serial
      expect(stdout).toContain("mock-serial-001");
    });

    describe("message delay and ordering", function () {
      it("should publish messages with delay", async function () {
        const realtimeMock = getMockAblyRealtime();
        const channel = realtimeMock.channels._getChannel("test-channel");

        const startTime = Date.now();
        await runCommand(
          [
            "channels:publish",
            "test-channel",
            '{"data":"Message {{.Count}}"}',
            "--transport",
            "realtime",
            "--count",
            "3",
            "--delay",
            "40",
          ],
          import.meta.url,
        );
        const totalTime = Date.now() - startTime;

        expect(channel.publish).toHaveBeenCalledTimes(3);
        // Should take at least 80ms (2 delays of 40ms between 3 messages)
        expect(totalTime).toBeGreaterThanOrEqual(80);
      });

      it("should respect custom delay value", async function () {
        const realtimeMock = getMockAblyRealtime();
        const channel = realtimeMock.channels._getChannel("test-channel");

        const startTime = Date.now();
        await runCommand(
          [
            "channels:publish",
            "test-channel",
            '{"data":"Message {{.Count}}"}',
            "--transport",
            "realtime",
            "--count",
            "3",
            "--delay",
            "100",
          ],
          import.meta.url,
        );
        const totalTime = Date.now() - startTime;

        expect(channel.publish).toHaveBeenCalledTimes(3);
        // Should take at least 200ms (2 delays of 100ms between 3 messages)
        expect(totalTime).toBeGreaterThanOrEqual(200);
      });

      it("should allow zero delay when explicitly set", async function () {
        const realtimeMock = getMockAblyRealtime();
        const channel = realtimeMock.channels._getChannel("test-channel");

        const startTime = Date.now();
        await runCommand(
          [
            "channels:publish",
            "test-channel",
            '{"data":"Message {{.Count}}"}',
            "--transport",
            "realtime",
            "--count",
            "3",
            "--delay",
            "0",
          ],
          import.meta.url,
        );
        const totalTime = Date.now() - startTime;

        expect(channel.publish).toHaveBeenCalledTimes(3);
        // With zero delay, should complete quickly (under 500ms accounting for overhead)
        expect(totalTime).toBeLessThan(500);
      });

      it("should publish messages in sequential order", async function () {
        const realtimeMock = getMockAblyRealtime();
        const channel = realtimeMock.channels._getChannel("test-channel");

        const publishedData: string[] = [];
        channel.publish.mockImplementation(
          async (message: { data?: string }) => {
            publishedData.push(message.data ?? "");
          },
        );

        await runCommand(
          [
            "channels:publish",
            "test-channel",
            '{"data":"Message {{.Count}}"}',
            "--transport",
            "realtime",
            "--count",
            "5",
            "--delay",
            "0",
          ],
          import.meta.url,
        );

        expect(publishedData).toEqual([
          "Message 1",
          "Message 2",
          "Message 3",
          "Message 4",
          "Message 5",
        ]);
      });
    });

    describe("extras and push data", function () {
      it("should include extras.push when provided in message data", async function () {
        const restMock = getMockAblyRest();
        const channel = restMock.channels._getChannel("test-channel");

        await runCommand(
          [
            "channels:publish",
            "test-channel",
            '{"data":"hello","extras":{"push":{"notification":{"title":"Test","body":"Push notification"}}}}',
            "--transport",
            "rest",
          ],
          import.meta.url,
        );

        expect(channel.publish).toHaveBeenCalledOnce();
        const publishArgs = channel.publish.mock.calls[0][0];
        expect(publishArgs).toHaveProperty("data", "hello");
        expect(publishArgs).toHaveProperty("extras");
        expect(publishArgs.extras).toHaveProperty("push");
        expect(publishArgs.extras.push).toEqual({
          notification: { title: "Test", body: "Push notification" },
        });
      });

      it("should publish a message when only extras is provided without data", async function () {
        const restMock = getMockAblyRest();
        const channel = restMock.channels._getChannel("test-channel");

        await runCommand(
          [
            "channels:publish",
            "test-channel",
            '{"extras":{"push":{"notification":{"title":"Extras only","body":"No data field"}}}}',
            "--transport",
            "rest",
          ],
          import.meta.url,
        );

        expect(channel.publish).toHaveBeenCalledOnce();
        const publishArgs = channel.publish.mock.calls[0][0];
        expect(publishArgs).toHaveProperty("extras");
        expect(publishArgs.extras).toHaveProperty("push");
        expect(publishArgs.extras.push).toEqual({
          notification: { title: "Extras only", body: "No data field" },
        });
        expect(publishArgs).not.toHaveProperty("data");
      });

      it("should preserve name when extras is provided without data", async function () {
        const restMock = getMockAblyRest();
        const channel = restMock.channels._getChannel("test-channel");

        await runCommand(
          [
            "channels:publish",
            "test-channel",
            '{"name":"eventName","extras":{"push":{"notification":{"title":"With name","body":"No data field"}}}}',
            "--transport",
            "rest",
          ],
          import.meta.url,
        );

        expect(channel.publish).toHaveBeenCalledOnce();
        const publishArgs = channel.publish.mock.calls[0][0];
        expect(publishArgs).toHaveProperty("name", "eventName");
        expect(publishArgs).toHaveProperty("extras");
        expect(publishArgs.extras).toHaveProperty("push");
        expect(publishArgs.extras.push).toEqual({
          notification: { title: "With name", body: "No data field" },
        });
        expect(publishArgs).not.toHaveProperty("data");
      });
    });
  });

  describe("error handling", function () {
    it("should handle API errors during REST publish", async function () {
      const restMock = getMockAblyRest();
      const channel = restMock.channels._getChannel("test-channel");
      channel.publish.mockRejectedValue(new Error("REST API Error"));

      const { error } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"test"}',
          "--transport",
          "rest",
        ],
        import.meta.url,
      );

      expect(channel.publish).toHaveBeenCalled();
      expect(error?.message).toContain("REST API Error");
      expect(error?.oclif?.exit).toBeGreaterThan(0);
    });

    it("should handle API errors during Realtime publish", async function () {
      const realtimeMock = getMockAblyRealtime();
      const channel = realtimeMock.channels._getChannel("test-channel");
      channel.publish.mockRejectedValue(new Error("Realtime API Error"));

      const { error } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"test"}',
          "--transport",
          "realtime",
        ],
        import.meta.url,
      );

      expect(channel.publish).toHaveBeenCalled();
      expect(error?.message).toContain("Realtime API Error");
      expect(error?.oclif?.exit).toBeGreaterThan(0);
    });

    it("should keep the per-message result and exit non-zero in JSON mode", async function () {
      const restMock = getMockAblyRest();
      const channel = restMock.channels._getChannel("test-channel");
      channel.publish.mockRejectedValue(
        Object.assign(new Error("Channel denied access"), {
          code: 40160,
          statusCode: 401,
        }),
      );

      const { stdout, error } = await runCommand(
        ["channels:publish", "test-channel", "hello", "--json"],
        import.meta.url,
      );

      expect(error?.oclif?.exit).toBe(1);

      const records = parseNdjsonLines(stdout);
      const result = records.find((r) => r.type === "result");
      expect(result?.publish).toMatchObject({
        allSucceeded: false,
        errors: 1,
        published: 0,
        results: [{ success: false, error: { code: 40160 } }],
      });
      const failure = records.find((r) => r.type === "error");
      expect(failure).toMatchObject({
        success: false,
        channel: "test-channel",
        error: { code: 40160, statusCode: 401 },
      });
    });

    it("should continue publishing remaining messages on error", async function () {
      const realtimeMock = getMockAblyRealtime();
      const channel = realtimeMock.channels._getChannel("test-channel");

      let callCount = 0;
      const publishedData: string[] = [];

      channel.publish.mockImplementation(async (message: { data?: string }) => {
        callCount++;
        if (callCount === 3) {
          throw new Error("Network error");
        }
        publishedData.push(message.data ?? "");
      });

      const { stderr } = await runCommand(
        [
          "channels:publish",
          "test-channel",
          '{"data":"Message {{.Count}}"}',
          "--transport",
          "realtime",
          "--count",
          "5",
          "--delay",
          "0",
        ],
        import.meta.url,
      );

      // Should have attempted all 5, but only 4 succeeded
      expect(channel.publish).toHaveBeenCalledTimes(5);
      expect(publishedData).toHaveLength(4);
      expect(stderr).toContain("4/5");
      expect(stderr).toContain("1");
      expect(stderr).toMatch(/error/i);
    });

    it("should reject --count 0", async function () {
      const { error } = await runCommand(
        ["channels:publish", "test-channel", "msg", "--count", "0"],
        import.meta.url,
      );

      expect(error?.message).toMatch(
        /Expected an integer greater than or equal to 1 but received: 0/,
      );
    });

    it("should reject --count -1", async function () {
      const { error } = await runCommand(
        ["channels:publish", "test-channel", "msg", "--count", "-1"],
        import.meta.url,
      );

      expect(error?.message).toMatch(
        /Expected an integer greater than or equal to 1 but received: -1/,
      );
    });
  });
});
