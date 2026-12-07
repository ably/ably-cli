import { Args, Flags } from "@oclif/core";
import { ChatClient, MessageReactionType } from "@ably/chat";
import chalk from "chalk";

import { ChatBaseCommand } from "../../../../chat-base-command.js";
import {
  clientIdFlag,
  connectTimeoutFlag,
  productApiFlags,
} from "../../../../flags.js";
import { formatResource } from "../../../../utils/output.js";
import { REACTION_TYPE_MAP } from "../../../../utils/chat-constants.js";

export default class MessagesReactionsSend extends ChatBaseCommand {
  static override args = {
    roomName: Args.string({
      description: "The room where the message is located",
      required: true,
    }),
    messageSerial: Args.string({
      description: "The serial ID of the message to react to",
      required: true,
    }),
    reaction: Args.string({
      description: "The reaction to send (e.g. 👍, ❤️, 😂)",
      required: true,
    }),
  };

  static override description = "Send a reaction to a message in a chat room";

  static override examples = [
    "$ ably rooms messages reactions send my-room message-serial 👍",
    '$ ABLY_API_KEY="YOUR_API_KEY" ably rooms messages reactions send my-room message-serial ❤️',
    "$ ably rooms messages reactions send my-room message-serial 👍 --type multiple --count 10",
    "$ ably rooms messages reactions send my-room message-serial 👍 --type unique",
    "$ ably rooms messages reactions send my-room message-serial 👍 --json",
  ];

  static override flags = {
    ...productApiFlags,
    ...connectTimeoutFlag,
    ...clientIdFlag,
    type: Flags.string({
      description: "The type of reaction (unique, distinct, or multiple)",
      options: Object.keys(REACTION_TYPE_MAP),
    }),
    count: Flags.integer({
      description: "Count value for Multiple type reactions",
      dependsOn: ["type"],
    }),
  };

  private chatClient: ChatClient | null = null;

  async run(): Promise<void> {
    const { args, flags } = await this.parse(MessagesReactionsSend);
    const { roomName: room, messageSerial, reaction } = args;

    try {
      // Validate count for Multiple type
      if (
        flags.type === "multiple" &&
        flags.count !== undefined &&
        flags.count <= 0
      ) {
        return this.fail(
          "Count must be a positive integer for Multiple type reactions",
          flags,
          "roomMessageReactionSend",
          { room, count: flags.count },
        );
      }

      // Create Chat client
      this.chatClient = await this.createChatClient(flags, { restOnly: true });

      if (!this.chatClient) {
        return this.fail(
          "Failed to create Chat client",
          flags,
          "roomMessageReactionSend",
          { room },
        );
      }

      // Get the room
      this.logCliEvent(
        flags,
        "room",
        "gettingRoom",
        `Getting room handle for ${room}`,
      );
      const chatRoom = await this.chatClient.rooms.get(room);
      this.logCliEvent(flags, "room", "gotRoom", `Got room handle for ${room}`);

      // Prepare the reaction parameters
      const reactionParams: {
        name: string;
        type?: MessageReactionType;
        count?: number;
      } = {
        name: reaction,
      };

      // Set optional parameters if provided
      if (flags.type) {
        reactionParams.type = REACTION_TYPE_MAP[flags.type];
      }
      if (flags.type === "multiple" && flags.count) {
        reactionParams.count = flags.count;
      }

      // Send the reaction
      this.logCliEvent(
        flags,
        "reaction",
        "sending",
        `Sending reaction ${reaction} to message`,
        {
          messageSerial,
          reaction: reactionParams,
        },
      );

      await chatRoom.messages.reactions.send(messageSerial, reactionParams);

      this.logCliEvent(
        flags,
        "reaction",
        "sent",
        `Successfully sent reaction ${reaction} to message`,
      );

      if (this.shouldOutputJson(flags)) {
        this.logJsonResult(
          {
            reaction: {
              messageSerial,
              name: reaction,
              room,
              ...(flags.type && { reactionType: flags.type }),
              ...(flags.count && { count: flags.count }),
            },
          },
          flags,
        );
      }

      this.logSuccessMessage(
        `Sent reaction ${chalk.yellow(reaction)} to message ${formatResource(messageSerial)} in room ${formatResource(room)}.`,
        flags,
      );
    } catch (error) {
      this.fail(error, flags, "roomMessageReactionSend", {
        room,
        messageSerial,
        reaction,
        ...(flags.type && { reactionType: flags.type }),
        ...(flags.count && { count: flags.count }),
      });
    }
  }
}
