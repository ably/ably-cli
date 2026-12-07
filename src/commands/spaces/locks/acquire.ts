import { type LockOptions } from "@ably/spaces";
import { Args, Flags } from "@oclif/core";

import { errorMessage } from "../../../utils/errors.js";
import {
  clientIdFlag,
  connectTimeoutFlag,
  durationFlag,
  productApiFlags,
} from "../../../flags.js";
import { SpacesBaseCommand } from "../../../spaces-base-command.js";
import { formatResource } from "../../../utils/output.js";
import {
  formatLockBlock,
  formatLockOutput,
} from "../../../utils/spaces-output.js";

export default class SpacesLocksAcquire extends SpacesBaseCommand {
  static override args = {
    spaceName: Args.string({
      description: "Name of the space to acquire lock in",
      required: true,
    }),
    lockId: Args.string({
      description: "ID of the lock to acquire",
      required: true,
    }),
  };

  static override description = "Acquire a lock in a space";

  static override examples = [
    "$ ably spaces locks acquire my-space my-lock-id",
    '$ ably spaces locks acquire my-space my-lock-id --data \'{"type":"editor"}\'',
    "$ ably spaces locks acquire my-space my-lock-id --json",
  ];

  static override flags = {
    ...productApiFlags,
    ...connectTimeoutFlag,
    ...clientIdFlag,
    data: Flags.string({
      description: "Optional data to associate with the lock (JSON format)",
      required: false,
    }),
    ...durationFlag,
  };

  private lockId: null | string = null;

  // Override finally to ensure resources are cleaned up
  async finally(err: Error | undefined): Promise<void> {
    // Attempt to release lock if not already done
    if (this.lockId && this.space) {
      try {
        await this.space.locks.release(this.lockId);
      } catch (error) {
        this.logCliEvent(
          {},
          "lock",
          "finalReleaseError",
          "Error in final lock release",
          {
            error: errorMessage(error),
            lockId: this.lockId,
          },
        );
      }
    }

    return super.finally(err);
  }

  async run(): Promise<void> {
    const { args, flags } = await this.parse(SpacesLocksAcquire);
    const { spaceName } = args;
    this.lockId = args.lockId;
    const { lockId } = this;

    try {
      this.logProgress("Entering space", flags);

      await this.initializeSpace(flags, spaceName, { enterSpace: false });

      // Parse lock data if provided
      let lockData: unknown;
      if (flags.data) {
        const parsed = this.parseJsonFlag(flags.data, "lock data", flags);
        lockData = parsed;
        this.logCliEvent(
          flags,
          "lock",
          "dataParsed",
          "Lock data parsed successfully",
          { data: lockData },
        );
      }

      // Enter the space first
      await this.enterCurrentSpace(flags);

      // Try to acquire the lock
      try {
        this.logCliEvent(
          flags,
          "lock",
          "acquiring",
          `Attempting to acquire lock: ${lockId}`,
          { data: lockData, lockId },
        );
        const lock = await this.space!.locks.acquire(
          lockId,
          lockData as LockOptions,
        );
        this.logCliEvent(
          flags,
          "lock",
          "acquired",
          `Lock acquired: ${lockId}`,
          { lockId: lock.id, status: lock.status },
        );

        if (this.shouldOutputJson(flags)) {
          this.logJsonResult({ lock: formatLockOutput(lock) }, flags);
        } else {
          this.logSuccessMessage(
            `Lock acquired: ${formatResource(lockId)}.`,
            flags,
          );
          this.log(formatLockBlock(lock));
        }
        this.logHolding("Holding lock.", flags);
      } catch (error) {
        this.fail(error, flags, "lockAcquire", {
          lockId,
        });
      }

      this.logCliEvent(
        flags,
        "lock",
        "holding",
        `Holding lock ${lockId}. Press Ctrl+C to release.`,
      );
      // Decide how long to remain connected
      await this.waitAndTrackCleanup(flags, "locks", flags.duration);
    } catch (error) {
      this.fail(error, flags, "lockAcquire");
    }
  }
}
