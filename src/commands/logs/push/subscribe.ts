import type * as Ably from "@ably/pubsub-server";
import chalk from "chalk";

import { AblyBaseCommand } from "../../../base-command.js";
import {
  clientIdFlag,
  connectTimeoutFlag,
  durationFlag,
  productApiFlags,
  rewindFlag,
} from "../../../flags.js";
import { formatMessageData } from "../../../utils/json-formatter.js";
import {
  formatResource,
  formatTimestamp,
  formatMessageTimestamp,
} from "../../../utils/output.js";

export default class LogsPushSubscribe extends AblyBaseCommand {
  static override description =
    "Stream logs from the push notifications meta channel [meta]log:push";

  static override examples = [
    "$ ably logs push subscribe",
    "$ ably logs push subscribe --rewind 10",
    "$ ably logs push subscribe --json",
  ];

  static override flags = {
    ...productApiFlags,
    ...connectTimeoutFlag,
    ...clientIdFlag,
    ...durationFlag,
    ...rewindFlag,
  };

  private client: Ably.PubSubRealtimeClient | null = null;

  // Override finally to ensure resources are cleaned up

  async run(): Promise<void> {
    const { flags } = await this.parse(LogsPushSubscribe);

    try {
      // Create the Ably client
      this.client = await this.createAblyRealtimeClient(flags);
      if (!this.client) return;

      const { client } = this; // local const
      const channelName = "[meta]log:push";
      const channelOptions: Ably.ChannelOptions = {};

      // Set up connection state logging
      this.setupConnectionStateLogging(client, flags, {
        includeUserFriendlyMessages: true,
      });

      // Configure rewind if specified
      this.configureRewind(
        channelOptions,
        flags.rewind,
        flags,
        "logs",
        channelName,
      );

      const channel = client.channels.get(channelName, channelOptions);

      // Set up channel state logging
      this.setupChannelStateLogging(channel, flags, {
        includeUserFriendlyMessages: true,
      });

      this.logCliEvent(
        flags,
        "logs",
        "subscribing",
        `Subscribing to ${channelName}...`,
      );

      // Subscribe to the channel
      await channel.subscribe((message) => {
        const timestamp = formatMessageTimestamp(message.timestamp);
        const event = message.name || "unknown";
        const logEvent = {
          channel: channelName,
          data: message.data as unknown,
          event,
          timestamp,
        };
        this.logCliEvent(
          flags,
          "logs",
          "logReceived",
          `Log received on ${channelName}`,
          logEvent,
        );

        if (this.shouldOutputJson(flags)) {
          this.logJsonEvent({ log: logEvent }, flags);
          return;
        }

        // Color-code different event types based on severity
        let eventColor = chalk.blue;

        // For push log events - based on examples and severity
        const msgData = message.data as Record<string, unknown> | undefined;
        if (msgData && typeof msgData === "object" && "severity" in msgData) {
          const severity = msgData.severity as string;
          switch (severity) {
            case "error": {
              eventColor = chalk.red;

              break;
            }

            case "warning": {
              eventColor = chalk.yellow;

              break;
            }

            case "info": {
              eventColor = chalk.green;

              break;
            }

            case "debug": {
              eventColor = chalk.blue;

              break;
            }
            // No default
          }
        }

        // Format the log output
        this.log(
          `${formatTimestamp(timestamp)} Channel: ${formatResource(channelName)} | Event: ${eventColor(event)}`,
        );
        if (message.data) {
          this.log("Data:");
          this.log(formatMessageData(message.data));
        }

        this.log("");
      });

      if (!this.shouldOutputJson(flags)) {
        this.log("");
      }

      this.logSuccessMessage(
        `Subscribed to ${formatResource(channelName)}.`,
        flags,
      );
      this.logListening("Listening for push logs.", flags);

      this.logCliEvent(
        flags,
        "logs",
        "subscribed",
        `Subscribed to ${channelName}`,
      );

      this.logCliEvent(flags, "logs", "listening", "Listening for logs...");

      // Wait until the user interrupts or the optional duration elapses
      await this.waitAndTrackCleanup(flags, "logs", flags.duration);
    } catch (error: unknown) {
      this.fail(error, flags, "pushLogSubscribe");
    }
    // Client cleanup is handled by command finally() method
  }
}
