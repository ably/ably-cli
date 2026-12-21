import { Args, Flags } from "@oclif/core";
import { ControlBaseCommand } from "../../control-base-command.js";
import type { RuleUpdateData } from "../../services/control-api.js";

// Rule types whose target has a `url` field updatable via --target-url.
const HTTP_TARGET_URL_RULE_TYPES = new Set(["http", "http/before-publish"]);

export default class IntegrationsUpdateCommand extends ControlBaseCommand {
  static args = {
    integrationId: Args.string({
      description: "The integration ID to update",
      required: true,
    }),
  };

  static description = "Update an integration rule";

  static examples = [
    "$ ably integrations update rule123 --status disabled",
    '$ ably integrations update rule123 --channel-filter "chat:.*"',
    '$ ably integrations update rule123 --chat-room-filter "room:.*"',
    '$ ably integrations update rule123 --target-url "https://new-example.com/webhook"',
    "$ ably integrations update rule123 --status disabled --json",
  ];

  static flags = {
    ...ControlBaseCommand.globalFlags,
    app: Flags.string({
      description: "The app ID or name (defaults to current app)",
      required: false,
    }),
    "channel-filter": Flags.string({
      description: "Channel filter pattern",
      required: false,
    }),
    "chat-room-filter": Flags.string({
      description: "Chat room filter pattern",
      required: false,
    }),
    status: Flags.string({
      description: "Status of the rule",
      options: ["enabled", "disabled"],
      required: false,
    }),
    "target-url": Flags.string({
      description: "Target URL for HTTP rules",
      required: false,
    }),
    "request-mode": Flags.string({
      description: "Request mode of the rule",
      required: false,
    }),
    source: Flags.string({
      description: "Source of the rule",
      required: false,
    }),
    target: Flags.string({
      description: "Target of the rule",
      required: false,
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(IntegrationsUpdateCommand);

    const appId = await this.requireAppId(flags);

    try {
      const controlApi = this.createControlApi(flags);
      // Get current rule to preserve existing fields
      const existingRule = await controlApi.getRule(appId, args.integrationId);

      const requestMode = flags["request-mode"] ?? existingRule.requestMode;
      const updatePayload: RuleUpdateData = {
        ruleType: existingRule.ruleType,
        // The Control API refuses a channel rule's source change without
        // requestMode, and resets a chat rule's invocationMode and
        // beforePublishConfig to defaults when a PATCH leaves them out, so
        // the rule's current values travel with every update.
        ...(requestMode && { requestMode }),
        ...(existingRule.invocationMode && {
          invocationMode: existingRule.invocationMode,
        }),
        ...(existingRule.beforePublishConfig && {
          beforePublishConfig: existingRule.beforePublishConfig,
        }),
        ...(flags.status && {
          status: flags.status === "enabled" ? "enabled" : "disabled",
        }),
        ...(flags.source && {
          source: JSON.parse(flags.source) as Record<string, unknown>,
        }),
        ...(flags.target && {
          target: {
            // Properly type the existing target
            ...(existingRule.target as Record<string, unknown>),
            ...(JSON.parse(flags.target) as Record<string, unknown>),
          },
        }),
      };

      if (flags["channel-filter"]) {
        // Ensure source exists before assigning to channelFilter
        if (!updatePayload.source) updatePayload.source = {};
        updatePayload.source.channelFilter = flags["channel-filter"];
      }

      if (flags["chat-room-filter"]) {
        updatePayload.chatRoomFilter = flags["chat-room-filter"];
      }

      // Update target if it's an HTTP-based rule and target-url is provided
      if (
        HTTP_TARGET_URL_RULE_TYPES.has(existingRule.ruleType) &&
        flags["target-url"]
      ) {
        // Ensure target exists before assigning to url
        if (!updatePayload.target) updatePayload.target = {};
        updatePayload.target.url = flags["target-url"];
      }

      const updatedRule = await controlApi.updateRule(
        appId,
        args.integrationId,
        updatePayload,
      );

      if (this.shouldOutputJson(flags)) {
        this.logJsonResult(
          {
            rule: {
              ...updatedRule,
              created: new Date(updatedRule.created).toISOString(),
              modified: new Date(updatedRule.modified).toISOString(),
            },
          },
          flags,
        );
      } else {
        this.log(`ID: ${updatedRule.id}`);
        this.log(`App ID: ${updatedRule.appId}`);
        this.log(`Rule Type: ${updatedRule.ruleType}`);
        if (updatedRule.requestMode) {
          this.log(`Request Mode: ${updatedRule.requestMode}`);
        }

        if (updatedRule.invocationMode) {
          this.log(`Invocation Mode: ${updatedRule.invocationMode}`);
        }

        if (updatedRule.source.channelFilter) {
          this.log(
            `Source Channel Filter: ${updatedRule.source.channelFilter}`,
          );
        }
        if (updatedRule.chatRoomFilter) {
          this.log(`Chat Room Filter: ${updatedRule.chatRoomFilter}`);
        }
        this.log(`Source Type: ${updatedRule.source.type}`);
        if (
          typeof updatedRule.target === "object" &&
          updatedRule.target !== null &&
          "url" in updatedRule.target
        ) {
          this.log(
            `Target URL: ${String((updatedRule.target as Record<string, unknown>).url)}`,
          );
        }
        this.log(`Target: ${JSON.stringify(updatedRule.target, null, 2)}`);
      }

      this.logSuccessMessage("Integration rule updated.", flags);
    } catch (error) {
      this.fail(error, flags, "integrationUpdate");
    }
  }
}
