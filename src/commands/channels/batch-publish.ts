import { Args, Flags } from "@oclif/core";
import chalk from "chalk";

import { AblyBaseCommand } from "../../base-command.js";
import { CommandError } from "../../errors/command-error.js";
import { productApiFlags } from "../../flags.js";
import { prepareMessageFromInput } from "../../utils/message.js";
import { formatResource } from "../../utils/output.js";

// Define interfaces for the batch-publish command
interface BatchResponseItem {
  channel: string;
  messageId?: string;
  error?: {
    message: string;
    code: number;
  };
  [key: string]: unknown;
}

interface ErrorInfo {
  error?: {
    message: string;
    code: number;
    [key: string]: unknown;
  };
  batchResponse?: BatchResponseItem[];
  [key: string]: unknown;
}

export default class ChannelsBatchPublish extends AblyBaseCommand {
  static override args = {
    message: Args.string({
      description:
        "The message to publish (JSON format or plain text, not needed if using --spec)",
      required: false,
    }),
  };

  static override description =
    "Publish messages to multiple Ably channels with a single request";

  static override examples = [
    '$ ably channels batch-publish --channels channel1,channel2 \'{"data":"Message to multiple channels"}\'',
    '$ ably channels batch-publish --channels channel1,channel2 --name event \'{"text":"Hello World"}\'',
    '$ ably channels batch-publish --channels-json \'["channel1", "channel2"]\' \'{"data":"Using JSON array for channels"}\'',
    '$ ably channels batch-publish --spec \'{"channels": ["channel1", "channel2"], "messages": {"data": "Using complete batch spec"}}\'',
    '$ ably channels batch-publish --spec \'[{"channels": "channel1", "messages": {"data": "First spec"}}, {"channels": "channel2", "messages": {"data": "Second spec"}}]\'',
    '$ ably channels batch-publish --channels channel1,channel2 \'{"data":"Message"}\' --json',
    '$ ably channels batch-publish --channels channel1,channel2 \'{"data":"Message"}\' --pretty-json',
  ];

  static override flags = {
    ...productApiFlags,
    channels: Flags.string({
      description:
        "Comma-separated list of channel names to publish to (mutually exclusive with --channels-json and --spec)",
      exclusive: ["channels-json", "spec"],
    }),
    "channels-json": Flags.string({
      description:
        "JSON array of channel names to publish to (mutually exclusive with --channels and --spec)",
      exclusive: ["channels", "spec"],
    }),
    encoding: Flags.string({
      char: "e",
      description: "The encoding for the message (not used with --spec)",
      exclusive: ["spec"],
    }),
    name: Flags.string({
      char: "n",
      description:
        "The event name (if not specified in the message JSON, not used with --spec)",
      exclusive: ["spec"],
    }),
    spec: Flags.string({
      description:
        "Complete batch spec JSON (either a single BatchSpec object or an array of BatchSpec objects). When used, --channels, --channels-json, --name, and --encoding are ignored",
      exclusive: ["channels", "channels-json", "name", "encoding"],
    }),
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(ChannelsBatchPublish);

    try {
      // Create REST client
      const rest = await this.createAblyRestClient(flags);
      if (!rest) {
        return;
      }

      // Prepare the batch request content
      let batchContent: unknown;

      if (flags.spec) {
        // Use the provided spec directly
        try {
          batchContent = JSON.parse(flags.spec);
        } catch (error) {
          this.fail(error, flags, "batchPublish");
        }
      } else {
        // Build the batch content from flags and args
        let channels: string[] = [];

        if (flags.channels) {
          channels = flags.channels.split(",").map((c) => c.trim());
        } else if (flags["channels-json"]) {
          try {
            const parsedChannels = JSON.parse(
              flags["channels-json"],
            ) as unknown;
            if (!Array.isArray(parsedChannels)) {
              this.fail(
                "channels-json must be a valid JSON array of channel names",
                flags,
                "batchPublish",
              );
            }

            channels = parsedChannels as string[];
          } catch (error) {
            this.fail(error, flags, "batchPublish");
          }
        } else {
          this.fail(
            "You must specify either --channels, --channels-json, or --spec",
            flags,
            "batchPublish",
          );
        }

        if (!args.message) {
          this.fail(
            "Message is required when not using --spec",
            flags,
            "batchPublish",
          );
        }

        const message = prepareMessageFromInput(args.message, flags);

        // Create the batch spec
        batchContent = {
          channels,
          messages: message,
        };
      }

      if (!this.shouldSuppressOutput(flags)) {
        this.logProgress("Sending batch publish request", flags);
      }

      // Make the batch publish request using the REST client's request method
      const response = await rest.request(
        "post",
        "/messages",
        2,
        null,
        batchContent,
      );
      // Convert batchContent to a known type for easier handling
      const batchContentObj = batchContent as Record<string, unknown>;

      if (response.statusCode >= 200 && response.statusCode < 300) {
        // Success response
        const responseItems = response.items;

        if (!this.shouldSuppressOutput(flags)) {
          if (this.shouldOutputJson(flags)) {
            const publishData = Array.isArray(batchContent)
              ? { request: batchContent, response: responseItems }
              : {
                  channels: Array.isArray(batchContentObj.channels)
                    ? batchContentObj.channels
                    : [batchContentObj.channels],
                  message: batchContentObj.messages,
                  response: responseItems,
                };
            this.logJsonResult({ publish: publishData }, flags);
          } else {
            this.logSuccessMessage("Batch publish successful.", flags);
            this.log(
              `Response: ${JSON.stringify({ responses: responseItems }, null, 2)}`,
            );
          }
        }
      } else if (response.statusCode === 400) {
        // Partial success or error
        const responseData = response.items;

        // Handle the error response which could contain a batchResponse field
        if (typeof responseData === "object" && !Array.isArray(responseData)) {
          const errorInfo = responseData as ErrorInfo;

          if (
            errorInfo.error &&
            errorInfo.error.code === 40_020 &&
            errorInfo.batchResponse
          ) {
            // This is a partial success with batchResponse field
            if (this.shouldOutputJson(flags)) {
              this.fail(errorInfo.error.message, flags, "batchPublish", {
                channels: Array.isArray(batchContentObj.channels)
                  ? batchContentObj.channels
                  : [batchContentObj.channels],
                message: batchContentObj.messages,
                partial: true,
                response: errorInfo.batchResponse,
              });
            }

            if (!this.shouldSuppressOutput(flags)) {
              this.log(
                "Batch publish partially successful (some messages failed).",
              );
              // Format batch response in a friendly way
              const batchResponses = errorInfo.batchResponse;
              batchResponses.forEach((item: BatchResponseItem) => {
                if (item.error) {
                  this.log(
                    `${chalk.red("✗")} Failed to publish to channel ${formatResource(item.channel)}: ${item.error.message} (${item.error.code})`,
                  );
                } else {
                  this.logSuccessMessage(
                    `Published to channel ${formatResource(item.channel)} with messageId: ${item.messageId}.`,
                    flags,
                  );
                }
              });
            }
          } else {
            // Complete failure
            this.fail(
              errorInfo.error ||
                CommandError.fromHttpResponse(response, "Batch publish failed"),
              flags,
              "batchPublish",
            );
          }
        } else {
          this.fail(
            CommandError.fromHttpResponse(response, "Batch publish failed"),
            flags,
            "batchPublish",
          );
        }
      } else {
        // Other error response
        const responseData = response.items;
        let errorSource: unknown = CommandError.fromHttpResponse(
          response,
          "Batch publish failed",
        );

        if (typeof responseData === "object" && !Array.isArray(responseData)) {
          const errorInfo = responseData as ErrorInfo;
          if (errorInfo.error) {
            errorSource = errorInfo.error;
          }
        }

        this.fail(errorSource, flags, "batchPublish");
      }
    } catch (error) {
      this.fail(error, flags, "batchPublish");
    }
  }
}
