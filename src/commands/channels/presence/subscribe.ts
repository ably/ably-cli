import { Args } from "@oclif/core";
import type * as Ably from "@ably/pubsub-server";
import { AblyBaseCommand } from "../../../base-command.js";
import {
  clientIdFlag,
  connectTimeoutFlag,
  durationFlag,
  productApiFlags,
} from "../../../flags.js";
import {
  formatClientId,
  formatResource,
  formatMessageTimestamp,
  formatPresenceOutput,
} from "../../../utils/output.js";
import type { PresenceDisplayFields } from "../../../utils/output.js";

export default class ChannelsPresenceSubscribe extends AblyBaseCommand {
  static override args = {
    channelName: Args.string({
      description: "Channel name to subscribe to presence events",
      required: true,
    }),
  };

  static override description = "Subscribe to presence events on a channel";

  static override examples = [
    "$ ably channels presence subscribe my-channel",
    '$ ably channels presence subscribe my-channel --client-id "my-client"',
    "$ ably channels presence subscribe my-channel --json",
    "$ ably channels presence subscribe my-channel --pretty-json",
    "$ ably channels presence subscribe my-channel --duration 30",
    '$ ABLY_API_KEY="YOUR_API_KEY" ably channels presence subscribe my-channel',
  ];

  static override flags = {
    ...productApiFlags,
    ...connectTimeoutFlag,
    ...clientIdFlag,
    ...durationFlag,
  };

  private client: Ably.PubSubRealtimeClient | null = null;

  async run(): Promise<void> {
    const { args, flags } = await this.parse(ChannelsPresenceSubscribe);
    try {
      this.client = await this.createAblyRealtimeClient(flags);
      if (!this.client) return;

      const client = this.client;
      const channelName = args.channelName;

      const channel = client.channels.get(channelName);

      // Set up connection state logging
      this.setupConnectionStateLogging(client, flags, {
        includeUserFriendlyMessages: true,
      });

      // Set up channel state logging
      this.setupChannelStateLogging(channel, flags, {
        includeUserFriendlyMessages: true,
      });

      // Subscribe to presence events
      this.logCliEvent(
        flags,
        "presence",
        "subscribing",
        `Subscribing to presence events on channel: ${channelName}`,
        { channel: channelName },
      );

      this.logProgress(
        `Subscribing to presence events on channel: ${formatResource(channelName)}`,
        flags,
      );

      await channel.presence.subscribe(
        (presenceMessage: Ably.PresenceMessage) => {
          const timestamp = formatMessageTimestamp(presenceMessage.timestamp);
          const presenceData = {
            id: presenceMessage.id,
            timestamp,
            action: presenceMessage.action,
            channel: channelName,
            clientId: presenceMessage.clientId,
            connectionId: presenceMessage.connectionId,
            data: presenceMessage.data as unknown,
          };
          this.logCliEvent(
            flags,
            "presence",
            presenceMessage.action,
            `Presence event: ${presenceMessage.action} by ${formatClientId(presenceMessage.clientId)}`,
            presenceData,
          );

          if (this.shouldOutputJson(flags)) {
            this.logJsonEvent({ presenceMessage: presenceData }, flags);
          } else {
            const displayFields: PresenceDisplayFields = {
              id: presenceMessage.id,
              timestamp: presenceMessage.timestamp,
              action: presenceMessage.action,
              channel: channelName,
              clientId: presenceMessage.clientId,
              connectionId: presenceMessage.connectionId,
              data: presenceMessage.data as unknown,
            };
            this.log(formatPresenceOutput([displayFields]));
            this.log(""); // Empty line for better readability
          }
        },
      );

      this.logSuccessMessage(
        `Subscribed to presence on channel: ${formatResource(channelName)}.`,
        flags,
      );
      this.logListening("Listening for presence events.", flags);
      if (!this.shouldOutputJson(flags)) {
        this.log("");
      }

      this.logCliEvent(
        flags,
        "presence",
        "listening",
        "Listening for presence events. Press Ctrl+C to exit.",
      );

      // Wait until the user interrupts or the optional duration elapses
      await this.waitAndTrackCleanup(flags, "presence", flags.duration);
    } catch (error) {
      this.fail(error, flags, "presenceSubscribe", {
        channel: args.channelName,
      });
    }
  }
}
