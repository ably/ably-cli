import { describe, it, expect, beforeEach } from "vitest";
import { runCommand } from "@oclif/test";
import { getMockAblyRest } from "../../../helpers/mock-ably-rest.js";
import {
  standardHelpTests,
  standardArgValidationTests,
  standardFlagTests,
} from "../../../helpers/standard-tests.js";

describe("channels:batch-publish command", () => {
  beforeEach(() => {
    const mock = getMockAblyRest();

    // Configure default successful response
    mock.request.mockResolvedValue({
      statusCode: 201,
      items: [
        { channel: "channel1", messageId: "msg-1" },
        { channel: "channel2", messageId: "msg-2" },
      ],
    });
  });

  standardHelpTests("channels:batch-publish", import.meta.url);
  standardArgValidationTests("channels:batch-publish", import.meta.url);
  standardFlagTests("channels:batch-publish", import.meta.url, [
    "--channels",
    "--channels-json",
    "--spec",
    "--name",
    "--encoding",
  ]);

  describe("input validation", () => {
    it("should require channels flag when not using --spec", async () => {
      const { error } = await runCommand(
        ["channels:batch-publish", '{"data":"test"}'],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toContain(
        "You must specify either --channels, --channels-json, or --spec",
      );
    });

    it("should require message when not using --spec", async () => {
      const { error } = await runCommand(
        ["channels:batch-publish", "--channels", "channel1,channel2"],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toContain(
        "Message is required when not using --spec",
      );
    });
  });

  describe("batch publish functionality", () => {
    it("should publish to multiple channels using --channels flag", async () => {
      const mock = getMockAblyRest();

      const { stderr } = await runCommand(
        [
          "channels:batch-publish",
          "--channels",
          "channel1,channel2",
          '{"data":"test message"}',
        ],
        import.meta.url,
      );

      expect(stderr).toContain("Sending batch publish request");
      expect(stderr).toContain("Batch publish successful");
      expect(mock.request).toHaveBeenCalledWith(
        "post",
        "/messages",
        2,
        null,
        expect.objectContaining({
          channels: ["channel1", "channel2"],
          messages: expect.objectContaining({ data: "test message" }),
        }),
      );
    });

    it("should publish using --channels-json flag", async () => {
      const mock = getMockAblyRest();

      const { stderr, error } = await runCommand(
        [
          "channels:batch-publish",
          "--channels-json",
          '["channel1","channel2"]', // No spaces - prevents argument splitting
          '{"data":"test"}',
        ],
        import.meta.url,
      );

      expect(error).toBeUndefined();
      expect(stderr).toContain("Sending batch publish request");
      expect(stderr).toContain("Batch publish successful");
      expect(mock.request).toHaveBeenCalledWith(
        "post",
        "/messages",
        2,
        null,
        expect.objectContaining({
          channels: ["channel1", "channel2"],
        }),
      );
    });

    it("should publish using --spec flag", async () => {
      const mock = getMockAblyRest();

      const spec = JSON.stringify({
        channels: ["channel1", "channel2"],
        messages: { data: "spec message" },
      });

      await runCommand(
        ["channels:batch-publish", "--spec", spec],
        import.meta.url,
      );

      expect(mock.request).toHaveBeenCalledWith(
        "post",
        "/messages",
        2,
        null,
        expect.objectContaining({
          channels: ["channel1", "channel2"],
          messages: { data: "spec message" },
        }),
      );
    });

    it("should include event name when --name flag is provided", async () => {
      const mock = getMockAblyRest();

      await runCommand(
        [
          "channels:batch-publish",
          "--channels",
          "channel1",
          "--name",
          "custom-event",
          '{"data":"test"}',
        ],
        import.meta.url,
      );

      expect(mock.request).toHaveBeenCalledWith(
        "post",
        "/messages",
        2,
        null,
        expect.objectContaining({
          messages: expect.objectContaining({ name: "custom-event" }),
        }),
      );
    });

    it("should include encoding when --encoding flag is provided", async () => {
      const mock = getMockAblyRest();

      await runCommand(
        [
          "channels:batch-publish",
          "--channels",
          "channel1",
          "--encoding",
          "base64",
          '{"data":"dGVzdA=="}',
        ],
        import.meta.url,
      );

      expect(mock.request).toHaveBeenCalledWith(
        "post",
        "/messages",
        2,
        null,
        expect.objectContaining({
          messages: expect.objectContaining({ encoding: "base64" }),
        }),
      );
    });

    it("should include extras from the message JSON", async () => {
      const mock = getMockAblyRest();

      const { error } = await runCommand(
        [
          "channels:batch-publish",
          "--channels",
          "channel1,channel2",
          '{"name":"evt","data":"test","extras":{"headers":{"key":"value"}}}',
        ],
        import.meta.url,
      );

      expect(error).toBeUndefined();
      expect(mock.request).toHaveBeenCalledWith("post", "/messages", 2, null, {
        channels: ["channel1", "channel2"],
        messages: {
          name: "evt",
          data: "test",
          extras: { headers: { key: "value" } },
        },
      });
    });

    it.each([
      ["a number", "42", 42],
      ["null", "null", null],
      ["an array", "[1,2]", [1, 2]],
      ["plain text", "hello", "hello"],
      ["an object without a data key", '{"text":"hi"}', { text: "hi" }],
    ])("should publish %s as the message data", async (_, input, data) => {
      const mock = getMockAblyRest();

      const { error } = await runCommand(
        ["channels:batch-publish", "--channels", "channel1", input],
        import.meta.url,
      );

      expect(error).toBeUndefined();
      expect(mock.request).toHaveBeenCalledWith("post", "/messages", 2, null, {
        channels: ["channel1"],
        messages: { data },
      });
    });

    it("should output JSON format when --json flag is used", async () => {
      const { stdout, error } = await runCommand(
        [
          "channels:batch-publish",
          "--channels",
          "channel1,channel2",
          '{"data":"test"}',
          "--json",
        ],
        import.meta.url,
      );

      expect(error).toBeUndefined();

      // Parse NDJSON output — find the result record
      const records = stdout
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const result = records.find((r) => r.type === "result");
      expect(result).toBeDefined();
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("publish");
      expect(result.publish).toHaveProperty("channels");
      expect(result.publish.channels).toEqual(["channel1", "channel2"]);
      expect(result.publish).toHaveProperty("response");
    });

    it("should handle API errors gracefully", async () => {
      const mock = getMockAblyRest();
      mock.request.mockRejectedValue(new Error("Publish failed"));

      const { error } = await runCommand(
        ["channels:batch-publish", "--channels", "channel1", '{"data":"test"}'],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toContain("Publish failed");
    });

    it("should handle partial success response", async () => {
      const mock = getMockAblyRest();
      mock.request.mockResolvedValue({
        statusCode: 400,
        items: {
          error: { code: 40020, message: "Partial failure" },
          batchResponse: [
            { channel: "channel1", messageId: "msg-1" },
            {
              channel: "channel2",
              error: { code: 40000, message: "Invalid channel name" },
            },
          ],
        },
      });

      const { stdout, stderr } = await runCommand(
        [
          "channels:batch-publish",
          "--channels",
          "channel1,channel2",
          '{"data":"test"}',
        ],
        import.meta.url,
      );

      expect(stdout).toContain("partially successful");
      // Verify successful channel output (resource() uses cyan, not quotes)
      expect(stderr).toContain("Published to channel");
      expect(stderr).toContain("channel1");
      expect(stderr).toContain("msg-1");
      // Verify failed channel output with error message and code
      expect(stdout).toContain("Failed to publish to channel");
      expect(stdout).toContain("channel2");
      expect(stdout).toContain("Invalid channel name (40000)");
    });

    it("should surface error code and message from complete failure response", async () => {
      const mock = getMockAblyRest();
      mock.request.mockResolvedValue({
        statusCode: 400,
        errorCode: 40000,
        errorMessage: "Bad request",
        items: {
          error: { code: 40000, message: "Invalid message format" },
        },
      });

      const { error } = await runCommand(
        ["channels:batch-publish", "--channels", "channel1", '{"data":"test"}'],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toContain("Invalid message format");
      expect(error?.message).not.toContain("[object Object]");
    });

    it("should surface error from non-400 error response", async () => {
      const mock = getMockAblyRest();
      mock.request.mockResolvedValue({
        statusCode: 500,
        errorCode: 50000,
        errorMessage: "Internal error",
        items: {
          error: { code: 50000, message: "Server error occurred" },
        },
      });

      const { error } = await runCommand(
        ["channels:batch-publish", "--channels", "channel1", '{"data":"test"}'],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toContain("Server error occurred");
      expect(error?.message).not.toContain("[object Object]");
    });

    it("should handle API errors in JSON mode", async () => {
      const mock = getMockAblyRest();
      mock.request.mockRejectedValue(new Error("Network error"));

      const { stdout, error } = await runCommand(
        [
          "channels:batch-publish",
          "--channels",
          "channel1",
          '{"data":"test"}',
          "--json",
        ],
        import.meta.url,
      );

      // In JSON mode, errors are output as JSON and the command exits with code 1
      expect(error).toBeDefined();

      // Parse NDJSON output — find the error record
      const records = stdout
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const result = records.find((r) => r.success === false);
      expect(result).toBeDefined();
      expect(result).toHaveProperty("success", false);
      expect(result).toHaveProperty("error");
      expect(result.error.message).toContain("Network error");
    });
  });
});
