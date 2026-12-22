import { Args, Flags } from "@oclif/core";
import { ControlBaseCommand } from "../../control-base-command.js";
import type { RuleUpdateData } from "../../services/control-api.js";

// Rule types whose target has a `url` field updatable via --target-url.
const HTTP_TARGET_URL_RULE_TYPES = new Set(["http", "http/before-publish"]);

// Rule types whose PATCH target accepts `format`. The Control API resets
// `format` to json when a PATCH leaves it out, so these carry it every time.
const FORMAT_RULE_TYPES = new Set([
  "http",
  "http/azure-function",
  "http/google-cloud-function",
  "aws/kinesis",
  "aws/sqs",
  "amqp",
  "amqp/external",
  "kafka",
  "pulsar",
]);

// GET masks credentials as `***` for tokens that aren't an account admin or
// owner. Writing a masked value back would replace the stored credential.
const MASK = "***";

function maskedKeys(target: Record<string, unknown>): string[] {
  return Object.entries(target)
    .filter(([, value]) => JSON.stringify(value).includes(MASK))
    .map(([key]) => key);
}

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
      };

      const existingTarget = (existingRule.target ?? {}) as Record<
        string,
        unknown
      >;

      if (flags.target) {
        const userTarget = JSON.parse(flags.target) as Record<string, unknown>;
        // The API replaces the stored target with what's sent, so the
        // current fields travel too, unless they came back masked.
        const hidden = maskedKeys(existingTarget).filter(
          (key) => !(key in userTarget),
        );
        if (hidden.length > 0) {
          this.fail(
            `This rule's ${hidden.join(", ")} ${hidden.length === 1 ? "is" : "are"} hidden from your access token, so --target can't keep ${hidden.length === 1 ? "it" : "them"}. Include ${hidden.length === 1 ? "it" : "them"} in --target, or use an account admin or owner's token.`,
            flags,
            "integrationUpdate",
          );
        }

        updatePayload.target = { ...existingTarget, ...userTarget };
      }

      if (
        FORMAT_RULE_TYPES.has(existingRule.ruleType) &&
        existingTarget.format !== undefined &&
        updatePayload.target?.format === undefined
      ) {
        updatePayload.target = {
          ...updatePayload.target,
          format: existingTarget.format,
        };
      }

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
