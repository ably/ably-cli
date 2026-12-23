import { Flags } from "@oclif/core";
import type * as Ably from "@ably/pubsub-server";

import { AblyBaseCommand } from "../../base-command.js";
import {
  clientIdFlag,
  connectTimeoutFlag,
  durationFlag,
  productApiFlags,
  rewindFlag,
} from "../../flags.js";
import {
  formatEventType,
  formatMessageTimestamp,
  formatResource,
  formatTimestamp,
  formatLabel,
} from "../../utils/output.js";
import { escapeJsonControlChars } from "../../utils/terminal-safe.js";

export default class LogsSubscribe extends AblyBaseCommand {
  static override description = "Subscribe to live app logs";

  static override examples = [
    "$ ably logs subscribe",
    "$ ably logs subscribe --rewind 10",
    "$ ably logs subscribe --type channel.lifecycle",
    "$ ably logs subscribe --json",
    "$ ably logs subscribe --pretty-json",
    "$ ably logs subscribe --duration 30",
  ];

  static override flags = {
    ...productApiFlags,
    ...connectTimeoutFlag,
    ...clientIdFlag,
    ...durationFlag,
    ...rewindFlag,
    type: Flags.string({
      description: "Filter by log type",
      options: [
        "channel.lifecycle",
        "channel.occupancy",
        "channel.presence",
        "connection.lifecycle",
        "push.publish",
      ],
    }),
  };

  private client: Ably.PubSubRealtimeClient | null = null;

  async run(): Promise<void> {
    const { flags } = await this.parse(LogsSubscribe);
    try {
      this.client = await this.createAblyRealtimeClient(flags);
      if (!this.client) return;

      const client = this.client;

      // Set up connection state logging
      this.setupConnectionStateLogging(client, flags, {
        includeUserFriendlyMessages: true,
      });

      const logsChannelName = `[meta]log`;

      // Configure channel options for rewind if specified
      const channelOptions: Ably.ChannelOptions = {};
      this.configureRewind(
        channelOptions,
        flags.rewind,
        flags,
        "logs",
        logsChannelName,
      );

      const channel = client.channels.get(logsChannelName, channelOptions);

      // Set up channel state logging
      this.setupChannelStateLogging(channel, flags, {
        includeUserFriendlyMessages: true,
      });

      this.logCliEvent(
        flags,
        "logs",
        "subscribing",
        `Subscribing to log events: ${flags.type ?? "all types"}`,
        { logType: flags.type, channel: logsChannelName },
      );

      const onMessage = (message: Ably.Message) => {
        const logType = message.name || "unknown";
        const timestamp = formatMessageTimestamp(message.timestamp);
        const event = {
          logType,
          timestamp,
          data: message.data as unknown,
          id: message.id,
        };
        this.logCliEvent(
          flags,
          "logs",
          "logReceived",
          `Log received on ${logsChannelName}`,
          event,
        );

        if (this.shouldOutputJson(flags)) {
          this.logJsonEvent({ log: event }, flags);
        } else {
          this.log(
            `${formatTimestamp(timestamp)} Type: ${formatEventType(logType)}`,
          );

          if (message.data !== null && message.data !== undefined) {
            this.log(
              `${formatLabel("Data")} ${escapeJsonControlChars(JSON.stringify(message.data, null, 2))}`,
            );
          }

          this.log(""); // Empty line for better readability
        }
      };

      // Without --type, subscribe unfiltered: Ably matches on message.name, so a
      // fixed list of names would drop every log event not in that list
      await (flags.type
        ? channel.subscribe(flags.type, onMessage)
        : channel.subscribe(onMessage));

      this.logSuccessMessage(
        flags.type
          ? `Subscribed to app logs: ${formatResource(flags.type)}.`
          : "Subscribed to app logs.",
        flags,
      );

      this.logCliEvent(
        flags,
        "logs",
        "listening",
        "Listening for log events. Press Ctrl+C to exit.",
      );
      this.logListening("Listening for log events.", flags);

      // Wait until the user interrupts or the optional duration elapses
      await this.waitAndTrackCleanup(flags, "logs", flags.duration);
    } catch (error) {
      this.fail(error, flags, "logSubscribe");
    }
  }
}
