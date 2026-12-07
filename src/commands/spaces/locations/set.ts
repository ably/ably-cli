import { Args } from "@oclif/core";

import {
  clientIdFlag,
  connectTimeoutFlag,
  durationFlag,
  productApiFlags,
} from "../../../flags.js";
import { SpacesBaseCommand } from "../../../spaces-base-command.js";
import {
  formatResource,
  formatLabel,
  formatClientId,
} from "../../../utils/output.js";

export default class SpacesLocationsSet extends SpacesBaseCommand {
  static override args = {
    spaceName: Args.string({
      description: "Name of the space to set location in",
      required: true,
    }),
    location: Args.string({
      description: "Location data to set (JSON format)",
      required: true,
    }),
  };

  static override description = "Set location in a space";

  static override examples = [
    '$ ably spaces locations set "my-space" \'{"x":10,"y":20}\'',
    '$ ably spaces locations set "my-space" \'{"sectionId":"section1"}\'',
    '$ ably spaces locations set "my-space" \'{"x":10,"y":20}\' --json',
  ];

  static override flags = {
    ...productApiFlags,
    ...connectTimeoutFlag,
    ...clientIdFlag,
    ...durationFlag,
  };

  async run(): Promise<void> {
    const { args, flags } = await this.parse(SpacesLocationsSet);
    const { spaceName } = args;

    const location = this.parseJsonFlag(args.location, "location", flags);

    try {
      this.logProgress("Entering space", flags);

      await this.initializeSpace(flags, spaceName, { enterSpace: false });

      await this.enterCurrentSpace(flags);

      this.logCliEvent(flags, "location", "setting", "Setting location", {
        location,
      });
      await this.space!.locations.set(location);
      this.logCliEvent(flags, "location", "setSuccess", "Set location", {
        location,
      });

      if (this.shouldOutputJson(flags)) {
        this.logJsonResult({ location }, flags);
      } else {
        this.logSuccessMessage(
          `Location set in space: ${formatResource(spaceName)}.`,
          flags,
        );
        this.log(
          `${formatLabel("Client ID")} ${formatClientId(this.realtimeClient!.auth.clientId)}`,
        );
        this.log(
          `${formatLabel("Connection ID")} ${this.realtimeClient!.connection.id}`,
        );
        this.log(`${formatLabel("Location")} ${JSON.stringify(location)}`);
      }
      this.logHolding("Holding location.", flags);

      await this.waitAndTrackCleanup(flags, "location", flags.duration);
    } catch (error) {
      this.fail(error, flags, "locationSet");
    }
  }
}
