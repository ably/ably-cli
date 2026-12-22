import { describe, it, expect, afterEach } from "vitest";
import { runCommand } from "@oclif/test";
import {
  nockControl,
  controlApiCleanup,
} from "../../../helpers/control-api-test-helpers.js";
import { getMockConfigManager } from "../../../helpers/mock-config-manager.js";
import {
  standardHelpTests,
  standardArgValidationTests,
  standardControlApiErrorTests,
} from "../../../helpers/standard-tests.js";

describe("integrations:update command", () => {
  const mockRuleId = "rule-123456";

  afterEach(() => {
    controlApiCleanup();
  });

  describe("functionality", () => {
    it("should update channel filter", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http",
        requestMode: "single",
        source: {
          channelFilter: "chat:.*",
          type: "channel.message",
        },
        target: {
          url: "https://example.com/webhook",
          format: "json",
          enveloped: true,
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const updatedIntegration = {
        ...mockIntegration,
        source: {
          ...mockIntegration.source,
          channelFilter: "messages:.*",
        },
      };

      // Mock GET to fetch existing integration
      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      // Mock PATCH to update integration
      nockControl()
        .patch(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, updatedIntegration);

      const { stdout, stderr } = await runCommand(
        ["integrations:update", mockRuleId, "--channel-filter", "messages:.*"],
        import.meta.url,
      );

      expect(stderr).toContain("Integration rule updated.");
      expect(stdout).toContain(mockRuleId);
    });

    it("should update chat room filter", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http",
        requestMode: "single",
        chatRoomFilter: "room:.*",
        source: {
          channelFilter: "",
          type: "chat.message",
        },
        target: {
          url: "https://example.com/webhook",
          format: "json",
          enveloped: true,
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const updatedIntegration = {
        ...mockIntegration,
        chatRoomFilter: "rooms:.*",
      };

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(
          `/v1/apps/${appId}/rules/${mockRuleId}`,
          (body: Record<string, unknown>) => body.chatRoomFilter === "rooms:.*",
        )
        .reply(200, updatedIntegration);

      const { stdout, stderr } = await runCommand(
        ["integrations:update", mockRuleId, "--chat-room-filter", "rooms:.*"],
        import.meta.url,
      );

      expect(stderr).toContain("Integration rule updated.");
      expect(stdout).toContain("Chat Room Filter: rooms:.*");
    });

    it("should not print an undefined request mode and should print invocation mode for chat rule types", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http/before-publish",
        invocationMode: "BEFORE_PUBLISH",
        chatRoomFilter: "room:.*",
        source: {
          type: "chat.message",
        },
        target: {
          url: "https://example.com/webhook",
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const updatedIntegration = {
        ...mockIntegration,
        chatRoomFilter: "rooms:.*",
      };

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, updatedIntegration);

      const { stdout } = await runCommand(
        ["integrations:update", mockRuleId, "--chat-room-filter", "rooms:.*"],
        import.meta.url,
      );

      expect(stdout).toContain("Invocation Mode: BEFORE_PUBLISH");
      expect(stdout).not.toContain("Request Mode:");
    });

    it("should update target URL for HTTP integrations", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http",
        requestMode: "single",
        source: {
          channelFilter: "chat:.*",
          type: "channel.message",
        },
        target: {
          url: "https://example.com/webhook",
          format: "json",
          enveloped: true,
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const newUrl = "https://new-example.com/webhook";
      const updatedIntegration = {
        ...mockIntegration,
        target: {
          ...mockIntegration.target,
          url: newUrl,
        },
      };

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, updatedIntegration);

      const { stderr } = await runCommand(
        ["integrations:update", mockRuleId, "--target-url", newUrl],
        import.meta.url,
      );

      expect(stderr).toContain("Integration rule updated.");
    });

    it("should update target URL for http/before-publish integrations", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http/before-publish",
        invocationMode: "BEFORE_PUBLISH",
        chatRoomFilter: "room:.*",
        source: {
          type: "chat.message",
        },
        target: {
          url: "https://example.com/webhook",
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const newUrl = "https://new-example.com/webhook";
      const updatedIntegration = {
        ...mockIntegration,
        target: {
          ...mockIntegration.target,
          url: newUrl,
        },
      };

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(
          `/v1/apps/${appId}/rules/${mockRuleId}`,
          (body: Record<string, unknown>) =>
            (body.target as Record<string, unknown>).url === newUrl,
        )
        .reply(200, updatedIntegration);

      const { stdout, stderr } = await runCommand(
        ["integrations:update", mockRuleId, "--target-url", newUrl],
        import.meta.url,
      );

      expect(stderr).toContain("Integration rule updated.");
      expect(stdout).toContain(`Target URL: ${newUrl}`);
    });

    it("should output JSON format when --json flag is used", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http",
        requestMode: "single",
        source: {
          channelFilter: "chat:.*",
          type: "channel.message",
        },
        target: {
          url: "https://example.com/webhook",
          format: "json",
          enveloped: true,
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const updatedIntegration = {
        ...mockIntegration,
        source: {
          ...mockIntegration.source,
          channelFilter: "updates:*",
        },
      };

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, updatedIntegration);

      const { stdout } = await runCommand(
        [
          "integrations:update",
          mockRuleId,
          "--channel-filter",
          "updates:*",
          "--json",
        ],
        import.meta.url,
      );

      const records = stdout
        .trim()
        .split("\n")
        .map((line: string) => JSON.parse(line));
      const result = records.find(
        (r: Record<string, unknown>) => r.type === "result",
      );
      expect(result).toBeDefined();
      expect(result).toHaveProperty("command", "integrations:update");
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("rule");
      expect(result.rule).toHaveProperty("id", mockRuleId);
      expect(result.rule.created).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/,
      );
      expect(result.rule.modified).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}.\d{3}Z$/,
      );
    });

    it("should update request mode", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http",
        requestMode: "single",
        source: {
          channelFilter: "chat:.*",
          type: "channel.message",
        },
        target: {
          url: "https://example.com/webhook",
          format: "json",
          enveloped: true,
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const updatedIntegration = {
        ...mockIntegration,
        requestMode: "batch",
      };

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, updatedIntegration);

      const { stdout } = await runCommand(
        [
          "integrations:update",
          mockRuleId,
          "--request-mode",
          "batch",
          "--json",
        ],
        import.meta.url,
      );

      const records = stdout
        .trim()
        .split("\n")
        .map((line: string) => JSON.parse(line));
      const result = records.find(
        (r: Record<string, unknown>) => r.type === "result",
      );
      expect(result).toBeDefined();
      expect(result).toHaveProperty("command", "integrations:update");
      expect(result).toHaveProperty("success", true);
      expect((result as Record<string, unknown>).rule).toHaveProperty(
        "requestMode",
        "batch",
      );
    });

    // The Control API chooses the PATCH schema by ruleType, refuses a channel
    // rule's source change without requestMode, and resets a chat rule's
    // invocationMode and beforePublishConfig when a PATCH omits them.
    const beforePublishConfig = {
      retryTimeout: 3000,
      maxRetries: 3,
      failedAction: "REJECT",
      tooManyRequestsAction: "RETRY",
    };
    it.each([
      {
        name: "http --status",
        existing: {
          ruleType: "http",
          requestMode: "single",
          source: { channelFilter: "chat:.*", type: "channel.message" },
          target: { url: "https://example.com/webhook", format: "json" },
        },
        flags: ["--status", "disabled"],
        expectedBody: {
          ruleType: "http",
          requestMode: "single",
          status: "disabled",
          target: { format: "json" },
        },
      },
      {
        name: "http --channel-filter",
        existing: {
          ruleType: "http",
          requestMode: "batch",
          source: { channelFilter: "chat:.*", type: "channel.message" },
          target: { url: "https://example.com/webhook", format: "json" },
        },
        flags: ["--channel-filter", "^orders"],
        expectedBody: {
          ruleType: "http",
          requestMode: "batch",
          source: { channelFilter: "^orders" },
          target: { format: "json" },
        },
      },
      {
        name: "msgpack http --status keeps msgpack",
        existing: {
          ruleType: "http",
          requestMode: "single",
          source: { channelFilter: "", type: "channel.message" },
          target: { url: "https://example.com/webhook", format: "msgpack" },
        },
        flags: ["--status", "disabled"],
        expectedBody: {
          ruleType: "http",
          requestMode: "single",
          status: "disabled",
          target: { format: "msgpack" },
        },
      },
      {
        name: "aws/kinesis --status, a type create can't make",
        existing: {
          ruleType: "aws/kinesis",
          requestMode: "batch",
          source: { channelFilter: "", type: "channel.message" },
          target: {
            region: "us-east-1",
            streamName: "s",
            partitionKey: "k",
            format: "msgpack",
          },
        },
        flags: ["--status", "disabled"],
        expectedBody: {
          ruleType: "aws/kinesis",
          requestMode: "batch",
          status: "disabled",
          target: { format: "msgpack" },
        },
      },
      {
        name: "http --target-url keeps format",
        existing: {
          ruleType: "http",
          requestMode: "single",
          source: { channelFilter: "", type: "channel.message" },
          target: { url: "https://example.com/webhook", format: "msgpack" },
        },
        flags: ["--target-url", "https://example.com/new"],
        expectedBody: {
          ruleType: "http",
          requestMode: "single",
          target: { format: "msgpack", url: "https://example.com/new" },
        },
      },
      {
        name: "http --target merges over the current target",
        existing: {
          ruleType: "http",
          requestMode: "single",
          source: { channelFilter: "", type: "channel.message" },
          target: {
            url: "https://example.com/webhook",
            format: "msgpack",
            enveloped: true,
          },
        },
        flags: ["--target", '{"enveloped":false}'],
        expectedBody: {
          ruleType: "http",
          requestMode: "single",
          target: {
            url: "https://example.com/webhook",
            format: "msgpack",
            enveloped: false,
          },
        },
      },
      {
        name: "http --target supplying the masked field",
        existing: {
          ruleType: "http",
          requestMode: "single",
          source: { channelFilter: "", type: "channel.message" },
          target: {
            url: "https://example.com/webhook",
            format: "json",
            signingKeyId: "***",
          },
        },
        flags: ["--target", '{"signingKeyId":"abc.def"}'],
        expectedBody: {
          ruleType: "http",
          requestMode: "single",
          target: {
            url: "https://example.com/webhook",
            format: "json",
            signingKeyId: "abc.def",
          },
        },
      },
      {
        name: "http/before-publish --chat-room-filter",
        existing: {
          ruleType: "http/before-publish",
          invocationMode: "BEFORE_PUBLISH",
          beforePublishConfig,
          chatRoomFilter: "room:.*",
          source: { type: "chat.message" },
          target: { url: "https://example.com/webhook" },
        },
        flags: ["--chat-room-filter", "rooms:.*"],
        expectedBody: {
          ruleType: "http/before-publish",
          invocationMode: "BEFORE_PUBLISH",
          beforePublishConfig,
          chatRoomFilter: "rooms:.*",
        },
      },
      {
        name: "hive/dashboard --status",
        existing: {
          ruleType: "hive/dashboard",
          invocationMode: "AFTER_PUBLISH",
          source: { type: "chat.message" },
          target: { apiKey: "k" },
        },
        flags: ["--status", "disabled"],
        expectedBody: {
          ruleType: "hive/dashboard",
          invocationMode: "AFTER_PUBLISH",
          status: "disabled",
        },
      },
    ])(
      "should carry the rule's current type and modes in the PATCH body ($name)",
      async ({ existing, flags, expectedBody }) => {
        const appId = getMockConfigManager().getCurrentAppId()!;
        const mockIntegration = {
          ...existing,
          id: mockRuleId,
          appId,
          status: "enabled",
          version: "1.0",
          created: Date.now(),
          modified: Date.now(),
        };

        nockControl()
          .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
          .reply(200, mockIntegration);

        const patch = nockControl()
          .patch(`/v1/apps/${appId}/rules/${mockRuleId}`, expectedBody)
          .reply(200, { ...mockIntegration, ...expectedBody });

        const { error } = await runCommand(
          ["integrations:update", mockRuleId, ...flags],
          import.meta.url,
        );

        expect(error).toBeUndefined();
        expect(patch.isDone()).toBe(true);
      },
    );

    it("should refuse --target when the current target has masked credentials", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, {
          id: mockRuleId,
          appId,
          ruleType: "http",
          requestMode: "single",
          source: { channelFilter: "", type: "channel.message" },
          target: {
            url: "https://example.com/webhook?token=***",
            format: "json",
            signingKeyId: "***",
          },
          status: "enabled",
          version: "1.0",
          created: Date.now(),
          modified: Date.now(),
        });

      const { error } = await runCommand(
        ["integrations:update", mockRuleId, "--target", '{"enveloped":false}'],
        import.meta.url,
      );

      expect(error?.message).toMatch(
        /url, signingKeyId are hidden from your access token/,
      );
    });
  });

  describe("error handling", () => {
    standardControlApiErrorTests({
      commandArgs: [
        "integrations:update",
        mockRuleId,
        "--channel-filter",
        "test:*",
      ],
      importMetaUrl: import.meta.url,
      setupNock: (scenario) => {
        const appId = getMockConfigManager().getCurrentAppId()!;
        const scope = nockControl().get(
          `/v1/apps/${appId}/rules/${mockRuleId}`,
        );
        if (scenario === "401") scope.reply(401, { error: "Unauthorized" });
        else if (scenario === "500")
          scope.reply(500, { error: "Internal Server Error" });
        else scope.replyWithError("Network error");
      },
    });

    it("should require integrationId argument", async () => {
      const { error } = await runCommand(
        ["integrations:update", "--channel-filter", "test:*"],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toMatch(/Missing.*required arg/i);
    });

    it("should handle integration not found", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(404, { error: "Not found" });

      const { error } = await runCommand(
        ["integrations:update", mockRuleId, "--channel-filter", "test:*"],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toMatch(/Error updating integration|404/i);
    });

    it("should handle API errors during update", async () => {
      const appId = getMockConfigManager().getCurrentAppId()!;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http",
        requestMode: "single",
        source: {
          channelFilter: "chat:.*",
          type: "channel.message",
        },
        target: {
          url: "https://example.com/webhook",
          format: "json",
          enveloped: true,
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(400, { error: "Invalid update" });

      const { error } = await runCommand(
        ["integrations:update", mockRuleId, "--channel-filter", "test:*"],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toMatch(/Error updating integration|400/i);
    });

    it("should reject unknown flags", async () => {
      const { error } = await runCommand(
        ["integrations:update", mockRuleId, "--unknown-flag"],
        import.meta.url,
      );

      expect(error).toBeDefined();
      expect(error?.message).toMatch(/unknown|Nonexistent flag/i);
    });
  });

  describe("flags", () => {
    it("should accept --app flag", async () => {
      const mockConfig = getMockConfigManager();
      const appId = mockConfig.getCurrentAppId()!;
      const accountId = mockConfig.getCurrentAccount()!.accountId;
      const mockIntegration = {
        id: mockRuleId,
        appId,
        ruleType: "http",
        requestMode: "single",
        source: {
          channelFilter: "chat:.*",
          type: "channel.message",
        },
        target: {
          url: "https://example.com/webhook",
          format: "json",
          enveloped: true,
        },
        status: "enabled",
        version: "1.0",
        created: Date.now(),
        modified: Date.now(),
      };
      const updatedIntegration = {
        ...mockIntegration,
        source: {
          ...mockIntegration.source,
          channelFilter: "new:.*",
        },
      };

      // Mock the /me endpoint (needed by listApps in resolveAppIdFromNameOrId)
      nockControl()
        .get("/v1/me")
        .reply(200, {
          account: { id: accountId, name: "Test Account" },
          user: { email: "test@example.com" },
        });

      // Mock the apps list API call for resolveAppIdFromNameOrId
      nockControl()
        .get(`/v1/accounts/${accountId}/apps`)
        .reply(200, [{ id: appId, name: "Test App", accountId }]);

      nockControl()
        .get(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, mockIntegration);

      nockControl()
        .patch(`/v1/apps/${appId}/rules/${mockRuleId}`)
        .reply(200, updatedIntegration);

      const { stderr } = await runCommand(
        [
          "integrations:update",
          mockRuleId,
          "--app",
          appId,
          "--channel-filter",
          "new:.*",
        ],
        import.meta.url,
      );

      expect(stderr).toContain("Integration rule updated.");
    });
  });

  standardHelpTests("integrations:update", import.meta.url);
  standardArgValidationTests("integrations:update", import.meta.url, {
    requiredArgs: ["integrationId"],
  });
});
