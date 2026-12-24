import { InteractiveBaseCommand } from "./interactive-base-command.js";
import type * as Ably from "@ably/pubsub-server";
import { createHttpClient, createRealtimeClient } from "@ably/pubsub-server";
import chalk from "chalk";
import { randomUUID } from "node:crypto";
import colorJson from "color-json";

import {
  ConfigManager,
  createConfigManager,
  type DataPlaneConfig,
} from "./services/config-manager.js";
import { ControlApi, controlHostScheme } from "./services/control-api.js";
import {
  CLIENT_ID_CLAIM,
  CLIENT_ID_ENV_VAR,
  InvalidClientIdError,
  type ClientIdentity,
  describeClientIdSource,
  readTokenIdentity,
  resolveClientIdentity,
} from "./services/client-identity.js";
import {
  extractAppIdFromApiKey,
  extractKeyNameFromApiKey,
} from "./utils/api-key.js";
import { CommandError } from "./errors/command-error.js";
import {
  formatEndpointUrl,
  parseServerUrl,
  type ServerUrl,
} from "./utils/server-url.js";
import {
  errorMessage,
  errorWithReason,
  getFriendlyAblyErrorHint,
} from "./utils/errors.js";
import { clientIdFlag, coreGlobalFlags } from "./flags.js";
import { InteractiveHelper } from "./services/interactive-helper.js";
import { promptForConfirmation } from "./utils/prompt-confirmation.js";
import { BaseFlags, CommandConfig } from "./types/cli.js";
import {
  JsonRecordType,
  buildJsonRecord,
  formatConnectionRetryWarning,
  formatListening,
  formatProgress,
  formatResource,
  formatSuccess,
  formatWarning,
} from "./utils/output.js";
import stripAnsi from "strip-ansi";
import {
  escapeControlChars,
  escapeJsonControlChars,
} from "./utils/terminal-safe.js";
import { getAgents, resolveAgentContext } from "./utils/agent-context.js";
import type { SpacesClient } from "@ably/spaces";
import { ChatClient } from "@ably/chat";
import {
  waitUntilInterruptedOrTimeout,
  type ExitReason,
} from "./utils/long-running.js";
import { ConnectionHealthMonitor } from "./utils/connection-health.js";
import isTestMode from "./utils/test-mode.js";
import isWebCliMode from "./utils/web-mode.js";
import * as fs from "node:fs";
import * as path from "node:path";

// List of commands not allowed in web CLI mode - EXPORTED
export const WEB_CLI_RESTRICTED_COMMANDS = [
  // All account login/management commands are not valid in a web env where auth is handled by the website
  // note stats:account and stats:app are restricted via WEB_CLI_ANONYMOUS_RESTRICTED_COMMANDS
  "accounts:current",
  "accounts:list",
  "accounts:login",
  "login",
  "accounts:logout",
  "accounts:switch",

  // You cannot switch/delete/create apps, you can only work with the current app you have selected in the web UI
  "apps:create",
  "apps:switch",
  "apps:delete",

  // The key you use for auth is controlled from the web UI
  "auth:keys:switch",

  "autocomplete*",

  // config only applicable to local env
  "config*",

  // env documents local-CLI environment variables (auth, config dirs, history
  // files) that don't apply in web CLI mode where auth and config are managed
  // by the surrounding web UI
  "env",

  // File-reading commands can expose server filesystem contents in web CLI mode
  "push:config:set-apns",
  "push:config:set-fcm",

  // Agent-skills onboarding writes/removes files on the local filesystem —
  // in web CLI mode these would touch the server's filesystem, not the user's.
  "init",
  "skills*",
];

/* Additional restricted commands when running in anonymous web CLI mode */
export const WEB_CLI_ANONYMOUS_RESTRICTED_COMMANDS = [
  "accounts*", // all account commands cannot be run, don't expose account info
  "apps*", // all app commands cannot be run, don't expose app info

  "auth:keys*", // disallow all key commands
  "auth:revoke-token", // token revocation not support when anonymous

  "bench*", // all bench commands cannot be run in anonymous mode

  // All enumeration and logging commands are disallowed as this could expose other anonymous user behaviour
  "channels:list",
  "channels:logs",
  "connections:logs",
  "rooms:list",
  "spaces:list",
  "logs*",

  // Integrations and queues are not available to anonymous users
  "integrations*",
  "queues*",

  // Push notification management is not available to anonymous users
  "push*",

  // Stats commands expose account/app usage data
  "stats*",
];

/* Commands not suitable for interactive mode */
export const INTERACTIVE_UNSUITABLE_COMMANDS = [
  "autocomplete", // Autocomplete setup is not needed in interactive mode
  "config", // Config editing is not suitable for interactive mode
  "version", // Version is shown at startup and available via --version
  "init", // One-time setup; not meaningful inside an already-running session
];

// List of commands that should not show account/app info
const SKIP_AUTH_INFO_COMMANDS = [
  "accounts:list",
  "accounts:switch",
  "accounts:login",
  "accounts:current",
  "apps:current",
  "auth:keys:current",
  "config",
  "status",
  "support:contact",
  "support:info",
  "support:ask",
];

export abstract class AblyBaseCommand extends InteractiveBaseCommand {
  protected _authInfoShown = false;
  protected cleanupInProgress = false;
  protected _suppressSdkErrorLogs = false;
  private _cachedRestClient: Ably.PubSubHttpClient | null = null;
  private _cachedRealtimeClient: Ably.PubSubRealtimeClient | null = null;

  /**
   * Suffix the default client ID per process, for commands that run as many
   * concurrent processes (bench), so they stay under the per-client-ID
   * connection cap. An explicit --client-id is always used as given.
   */
  protected suffixClientIdPerProcess = false;

  // The identity this command acts as, suffix included, so the banner and
  // every client this command builds agree on it.
  private actingIdentity: ClientIdentity | undefined;

  /** Aborted with the cause when a watched connection dies mid-command. */
  private readonly connectionLost = new AbortController();

  // Core global flags available to all commands (verbose, json, pretty-json, web-cli-help)
  static globalFlags = { ...coreGlobalFlags };

  /**
   * Strip internal SDK channel suffixes from error messages so users see
   * room/space names, not underlying channel IDs.
   * Covers Chat (::$chat::$chatMessages, ::$chat::$typingindicators, etc.),
   * Spaces (::$space), and Cursors (::$cursors).
   * Also rewrites "Channel"/"channelId" terminology to "Room"/"Space" when the
   * suffix reveals the product context.
   */
  private static sanitizeSdkErrorMessage(message: string): string {
    const isRoom = /::\$chat(?:::\$?\w+)*/.test(message);
    const isSpace = /::\$(?:space|cursors)(?:::\$?\w+)*/.test(message);

    let sanitized = message.replaceAll(
      /::\$(?:chat|space|cursors)(?:::\$?\w+)*/g,
      "",
    );

    if (isRoom) {
      sanitized = sanitized
        .replace(/\bChannel denied access\b/, "Room denied access")
        .replace(/\bchannelId\b/, "room");
    } else if (isSpace) {
      sanitized = sanitized
        .replace(/\bChannel denied access\b/, "Space denied access")
        .replace(/\bchannelId\b/, "space");
    }

    return sanitized;
  }

  protected configManager: ConfigManager;
  protected interactiveHelper: InteractiveHelper;

  protected isWebCliMode: boolean;

  constructor(argv: string[], config: CommandConfig) {
    super(argv, config);
    this.configManager = createConfigManager();
    this.interactiveHelper = new InteractiveHelper(this.configManager, {
      log: this.log.bind(this),
    });
    // Check if we're running in web CLI mode
    this.isWebCliMode = isWebCliMode();
  }

  protected isAnonymousWebMode(): boolean {
    // In web CLI mode, the server sets ABLY_ANONYMOUS_USER_MODE when no access token is available
    return this.isWebCliMode && process.env.ABLY_ANONYMOUS_USER_MODE === "true";
  }

  /**
   * Check if command matches a pattern (supports wildcards)
   */
  protected matchesCommandPattern(commandId: string, pattern: string): boolean {
    // Handle wildcard patterns
    if (pattern.endsWith("*")) {
      const prefix = pattern.slice(0, -1);
      return commandId === prefix || commandId.startsWith(prefix);
    }

    // Handle exact matches
    return commandId === pattern;
  }

  /**
   * Check if command is restricted in anonymous web CLI mode
   */
  protected isRestrictedInAnonymousMode(commandId: string): boolean {
    return WEB_CLI_ANONYMOUS_RESTRICTED_COMMANDS.some((pattern) =>
      this.matchesCommandPattern(commandId, pattern),
    );
  }

  /**
   * Check if terminal updates (like carriage returns and line clearing) should be used.
   * Returns true only when:
   * - Output is to a TTY (interactive terminal)
   * - Not in test mode
   * - Not in CI environment
   */
  protected shouldUseTerminalUpdates(): boolean {
    return process.stdout.isTTY && !isTestMode() && !process.env.CI;
  }

  /**
   * Get test mocks if in test mode
   * @returns Test mocks object or undefined if not in test mode
   */
  protected getMockAblyRest(): Ably.PubSubHttpClient | undefined {
    if (!isTestMode()) return undefined;

    // Access global mock if running in test mode
    return (
      globalThis as { __TEST_MOCKS__?: { ablyRestMock: Ably.PubSubHttpClient } }
    ).__TEST_MOCKS__?.ablyRestMock;
  }

  /**
   * Get test mocks if in test mode
   * @returns Test mocks object or undefined if not in test mode
   */
  protected getMockAblyRealtime(): Ably.PubSubRealtimeClient | undefined {
    if (!isTestMode()) return undefined;

    // Access global mock if running in test mode
    return (
      globalThis as {
        __TEST_MOCKS__?: { ablyRealtimeMock: Ably.PubSubRealtimeClient };
      }
    ).__TEST_MOCKS__?.ablyRealtimeMock;
  }

  /**
   * Get test mocks if in test mode
   * @returns Test mocks object or undefined if not in test mode
   */
  protected getMockAblySpaces(): SpacesClient | undefined {
    if (!isTestMode()) return undefined;

    // Access global mock if running in test mode
    return (globalThis as { __TEST_MOCKS__?: { ablySpacesMock: SpacesClient } })
      .__TEST_MOCKS__?.ablySpacesMock;
  }

  /**
   * Get test mocks if in test mode
   * @returns Test mocks object or undefined if not in test mode
   */
  protected getMockAblyChat(): ChatClient | undefined {
    if (!isTestMode()) return undefined;

    // Access global mock if running in test mode
    return (globalThis as { __TEST_MOCKS__?: { ablyChatMock: ChatClient } })
      .__TEST_MOCKS__?.ablyChatMock;
  }

  /**
   * Check if this is a web CLI version and return a consistent error message
   * for commands that are not allowed in web CLI mode
   */
  protected checkWebCliRestrictions(): void {
    if (!this.isWebCliMode) {
      return; // Not in web CLI mode, no restrictions
    }

    const commandId = this.id || "";
    const commandIdForDisplay = commandId.replaceAll(":", " ");

    // Check if we're in anonymous mode
    if (this.isAnonymousWebMode()) {
      // Anonymous web CLI mode - check both base and anonymous restrictions
      let errorMessage: string | null = null;

      // First check if command is in the anonymous restricted list
      if (this.isRestrictedInAnonymousMode(commandId)) {
        // Provide specific messages for different command types
        if (commandId.startsWith("accounts")) {
          errorMessage = `Account management commands are only available when logged in. Please log in at https://ably.com/login.`;
        } else if (commandId.startsWith("apps")) {
          errorMessage = `App management commands are only available when logged in. Please log in at https://ably.com/login.`;
        } else if (commandId.startsWith("auth:keys")) {
          errorMessage = `API key management requires you to be logged in. Please log in at https://ably.com/login.`;
        } else if (commandId === "auth:revoke-token") {
          errorMessage = `Token revocation requires you to be logged in. Please log in at https://ably.com/login.`;
        } else if (commandId.startsWith("bench")) {
          errorMessage = `Benchmarking commands are only available when logged in. Please log in at https://ably.com/login.`;
        } else if (
          commandId === "channels:list" ||
          commandId === "rooms:list" ||
          commandId === "spaces:list" ||
          commandId.includes("logs")
        ) {
          errorMessage = `This command is not available in anonymous mode for privacy reasons. Please log in at https://ably.com/login.`;
        } else if (commandId.startsWith("integrations")) {
          errorMessage = `Integration management requires you to be logged in. Please log in at https://ably.com/login.`;
        } else if (commandId.startsWith("queues")) {
          errorMessage = `Queue management requires you to be logged in. Please log in at https://ably.com/login.`;
        } else if (commandId.startsWith("stats")) {
          errorMessage = `Stats commands are only available when logged in. Please log in at https://ably.com/login.`;
        } else {
          errorMessage = `This command is not available in anonymous mode. Please log in at https://ably.com/login.`;
        }
      }
      // Then check if command is in the base restricted list
      else if (!this.isAllowedInWebCliMode()) {
        // Provide specific messages for always-restricted commands
        if (commandId.includes("accounts login")) {
          errorMessage = `Please log in at https://ably.com/login to use authentication features.`;
        } else if (commandId.startsWith("config")) {
          errorMessage = `Local configuration is not supported in the web CLI. Please install the CLI locally.`;
        } else {
          errorMessage = `This command is not available in the web CLI. Please install the CLI locally.`;
        }
      }

      if (errorMessage) {
        this.fail(errorMessage, {}, "webCli");
      }
    } else {
      // Authenticated web CLI mode - only base restrictions apply
      if (!this.isAllowedInWebCliMode()) {
        let errorMessage = `This command is not available in the web CLI.`;

        // Provide specific messages for authenticated users
        if (commandIdForDisplay.includes("accounts login")) {
          errorMessage = `You are already logged in via the web CLI. This command is not available in the web CLI.`;
        } else if (commandIdForDisplay.includes("accounts list")) {
          errorMessage = `This feature is not available in the web CLI. Please use the web dashboard at https://ably.com/accounts/ instead.`;
        } else if (commandIdForDisplay.includes("accounts logout")) {
          errorMessage = `You cannot log out via the web CLI.`;
        } else if (commandIdForDisplay.includes("accounts switch")) {
          errorMessage = `You cannot change accounts in the web CLI. Please use the dashboard at https://ably.com/accounts/ to switch accounts.`;
        } else if (commandIdForDisplay.includes("apps switch")) {
          errorMessage = `You cannot switch apps from within the web CLI. Please use the web dashboard at https://ably.com/dashboard instead.`;
        } else if (commandIdForDisplay.includes("auth keys switch")) {
          errorMessage = `You cannot switch API keys from within the web CLI. Please use the web interface to change keys.`;
        } else if (commandId.startsWith("config")) {
          errorMessage = `Local configuration is not supported in the web CLI version.`;
        }

        this.fail(errorMessage, {}, "webCli");
      }
    }
  }

  /**
   * Create an Ably REST client with automatic auth info display
   */
  protected async createAblyRestClient(
    flags: BaseFlags,
    options?: {
      skipAuthInfo?: boolean;
    },
  ): Promise<Ably.PubSubHttpClient | null> {
    // Return cached client if it exists
    if (this._cachedRestClient) {
      return this._cachedRestClient;
    }

    const client = await this.createAblyClientInternal(flags, {
      type: "rest",
      skipAuthInfo: options?.skipAuthInfo,
    });

    // Cache the client for reuse
    if (client) {
      this._cachedRestClient = client as Ably.PubSubHttpClient;
    }

    return client as Ably.PubSubHttpClient | null;
  }

  /**
   * Create an Ably Realtime client with automatic auth info display
   */
  protected async createAblyRealtimeClient(
    flags: BaseFlags,
    options?: {
      skipAuthInfo?: boolean;
      autoConnect?: boolean;
    },
  ): Promise<Ably.PubSubRealtimeClient | null> {
    // Return cached client if it exists
    if (this._cachedRealtimeClient) {
      return this._cachedRealtimeClient;
    }

    const client = await this.createAblyClientInternal(flags, {
      type: "realtime",
      skipAuthInfo: options?.skipAuthInfo,
      autoConnect: options?.autoConnect,
    });

    // Cache the client for reuse
    if (client) {
      this._cachedRealtimeClient = client as Ably.PubSubRealtimeClient;
    }

    return client as Ably.PubSubRealtimeClient | null;
  }

  /**
   * Internal method that creates either REST or Realtime client
   * Shared functionality for both client types
   */
  private async createAblyClientInternal(
    flags: BaseFlags,
    options?: {
      type?: "rest" | "realtime";
      skipAuthInfo?: boolean;
      autoConnect?: boolean;
    },
  ): Promise<Ably.PubSubHttpClient | Ably.PubSubRealtimeClient | null> {
    const clientType = options?.type || "realtime";

    // If in test mode, skip connection and use mock
    if (isTestMode()) {
      this.debug(`Running in test mode, using mock Ably ${clientType} client`);
      const mock =
        options?.type === "rest"
          ? this.getMockAblyRest()
          : this.getMockAblyRealtime();

      if (mock) {
        // Return mock as appropriate type
        return mock;
      }

      this.fail(
        `No mock Ably ${clientType} client available in test mode`,
        flags,
        "client",
      );
    }

    // Track whether the user explicitly provided authentication via env vars
    const hasExplicitAuth = !!(
      process.env.ABLY_TOKEN || process.env.ABLY_API_KEY
    );

    // Auth resolution: env vars first, then config via ensureAppAndKey
    if (process.env.ABLY_TOKEN) {
      // ABLY_TOKEN env var — skip ensureAppAndKey, use token auth
    } else if (process.env.ABLY_API_KEY) {
      // ABLY_API_KEY env var — skip ensureAppAndKey, use key auth
    } else {
      const appAndKey = await this.ensureAppAndKey(flags);
      if (!appAndKey) {
        this.fail(
          `No app or API key configured for this command.\nPlease log in first with "ably accounts login" (recommended approach).\nAlternatively you can set the ABLY_API_KEY environment variable.`,
          flags,
          "auth",
        );
      }

      flags["api-key"] = appAndKey.apiKey;
    }

    // Show auth info at the start of the command (but not in Web CLI mode and not if skipped)
    // Only show if auth was not explicitly provided by the user (issue #81)
    if (!this.isWebCliMode && !options?.skipAuthInfo && !hasExplicitAuth) {
      await this.showAuthInfoIfNeeded(flags);
    }

    const clientOptions = this.getClientOptions(flags);

    // Make sure we have authentication after potentially modifying options
    if (!clientOptions.key && !clientOptions.token) {
      this.fail(
        'Authentication required. Please provide either an API key, a token, or log in first. Run "ably accounts login" to configure authentication.',
        flags,
        "auth",
      );
    }

    try {
      if (clientType === "rest") {
        return createHttpClient(clientOptions);
      }

      const autoConnect = options?.autoConnect !== false;
      const client = createRealtimeClient({ ...clientOptions, autoConnect });

      // If autoConnect is disabled, return the client immediately without waiting for connection
      if (!autoConnect) {
        return client;
      }

      return await this.waitForRealtimeConnection(client, flags, {
        clientOptions,
      });
    } catch (error: unknown) {
      // Handle any synchronous errors when creating the client
      const err = error as { code?: number } & Error; // Type assertion
      if (
        (err.code === 40_100 || err.message.includes("invalid key")) && // Unauthorized or invalid key format
        flags["api-key"]
      ) {
        // Provided key is invalid - reset it
        await this.handleInvalidKey(flags);
      }

      // Re-throw the error
      throw error;
    }
  }

  /**
   * Wait for a realtime client to connect, leaving the timing to the SDK.
   *
   * Only "failed" (or "closed") ends the wait. In "disconnected" and
   * "suspended" the SDK is still trying: immediately on a fallback host after
   * a server error, with a new token after a token error, or after its retry
   * delay. Those states are reported as warnings, and it's up to the user to
   * keep waiting, cancel, or set `--connect-timeout` to give up after N
   * seconds. That timeout is the one CLI timer, and only runs when asked for:
   * no SDK option limits the total time spent retrying.
   *
   * Pass `clientOptions` to get friendlier messages for invalid credentials,
   * and `subject` to name the connection in warnings.
   */
  protected waitForRealtimeConnection(
    client: Ably.PubSubRealtimeClient,
    flags: BaseFlags,
    options: { clientOptions?: Ably.ClientOptions; subject?: string } = {},
  ): Promise<Ably.PubSubRealtimeClient> {
    if (client.connection.state === "connected") {
      return Promise.resolve(client);
    }

    const connectTimeout = flags["connect-timeout"];

    return new Promise((resolve, reject) => {
      let lastReason: Ably.ErrorInfo | undefined;
      let timer: NodeJS.Timeout | undefined;

      const settle = () => {
        client.connection.off(onStateChange);
        if (timer) clearTimeout(timer);
      };

      const onStateChange = (stateChange: Ably.ConnectionStateChange) => {
        switch (stateChange.current) {
          case "connected": {
            settle();
            this.logCliEvent(
              flags,
              "realtimeClient",
              "connection",
              "Successfully connected to Ably Realtime.",
            );
            resolve(client);
            break;
          }

          case "failed": {
            settle();
            reject(
              this.connectionFailureError(
                stateChange,
                options.clientOptions,
                flags,
              ),
            );
            break;
          }

          // Terminal too: the SDK won't reconnect a closed client.
          case "closed": {
            settle();
            reject(stateChange.reason || new Error("Connection closed"));
            break;
          }

          case "disconnected":
          case "suspended": {
            lastReason = stateChange.reason ?? lastReason;
            this.logWarning(
              formatConnectionRetryWarning(stateChange, {
                subject: options.subject,
                connectTimeout,
              }),
              flags,
            );
            break;
          }
        }
      };

      if (connectTimeout) {
        timer = setTimeout(() => {
          settle();
          client.close();
          const reason = lastReason ? `: ${lastReason.message}` : "";
          reject(
            errorWithReason(
              `Timed out after ${connectTimeout}s connecting to Ably${reason}`,
              lastReason,
            ),
          );
        }, connectTimeout * 1000);
      }

      client.connection.on(onStateChange);
    });
  }

  /**
   * Turn a "failed" connection state change into the error the command
   * reports, with friendlier messages for invalid credentials.
   */
  private connectionFailureError(
    stateChange: Ably.ConnectionStateChange,
    clientOptions: Ably.ClientOptions | undefined,
    flags: BaseFlags,
  ): Error {
    const reason = stateChange.reason;
    if (!clientOptions || reason?.code !== 40_100) {
      return reason || new Error("Connection failed");
    }

    if (clientOptions.key) {
      void this.handleInvalidKey(flags);
    }

    const message = clientOptions.key
      ? "Invalid API key. Ensure you have a valid key configured."
      : "Invalid token. Please provide a valid Ably Token or JWT.";
    return Object.assign(new Error(message), {
      code: reason.code,
      statusCode: reason.statusCode,
    });
  }

  /**
   * Display the current account, app, and authentication information
   * This provides context to the user about which resources they're working with
   *
   * @param flags Command flags that may contain auth overrides
   * @param showAppInfo Whether to show app info (for data plane commands)
   */
  protected async displayAuthInfo(
    flags: BaseFlags,
    showAppInfo: boolean = true,
  ): Promise<void> {
    // Get account info
    const currentAccount = this.configManager.getCurrentAccount();
    const accountName =
      currentAccount?.accountName ||
      this.configManager.getCurrentAccountAlias() ||
      "Unknown Account";
    const accountId = currentAccount?.accountId || "";

    // Start building the display string
    const displayParts: string[] = [];

    // Only add account info if it shouldn't be hidden
    if (!this.shouldHideAccountInfo()) {
      displayParts.push(
        `${chalk.cyan("Account=")}${chalk.cyan.bold(accountName)}${accountId ? chalk.gray(` (${accountId})`) : ""}`,
      );
    }

    // Surface the server whenever it isn't Ably's default, so a command run
    // against localhost never looks identical to one run against production.
    const endpoint = this.formatBannerEndpoint(flags);
    if (endpoint) {
      displayParts.push(
        `${chalk.blue("Endpoint=")}${chalk.blue.bold(endpoint)}`,
      );
    }

    // For data plane commands, show app and auth info
    if (showAppInfo) {
      // Get app info
      const appId = flags.app || this.configManager.getCurrentAppId();
      if (appId) {
        let appName = this.configManager.getAppName(appId);

        // If the app name is missing, try to fetch it from the API and update
        // config. Local server accounts with no control plane configured have
        // nowhere to look it up, so skip the attempt entirely.
        const hasControlPlane =
          this.configManager.getAuthMethod() !== "apiKey" ||
          Boolean(this.configManager.getControlUrl());
        if (!appName && hasControlPlane) {
          try {
            // Get access token for control API
            const accessToken =
              process.env.ABLY_ACCESS_TOKEN ||
              this.configManager.getAccessToken();

            if (accessToken) {
              // Mirror createControlApi's host precedence (flag → env → stored
              // account host) so the banner's app-name lookup honours the host
              // the user picked at login. Without the account fallback this
              // call silently targets control.ably.net even when the user
              // logged in against a review/staging deployment, the lookup
              // 404s, and the banner degrades to showing the bare app ID.
              const account = this.configManager.getCurrentAccount();
              const controlApi = new ControlApi({
                accessToken,
                // A token from ABLY_ACCESS_TOKEN carries no stored account
                // choice, so it acts on the token's default account.
                accountId: process.env.ABLY_ACCESS_TOKEN
                  ? undefined
                  : account?.accountId,
                controlHost:
                  flags["control-host"] ??
                  process.env.ABLY_CONTROL_HOST ??
                  account?.controlHost,
                controlUrl: this.configManager.getControlUrl(),
              });
              const app = await controlApi.getApp(appId);
              appName = app.name;

              // Always persist the app name to avoid repeated lookups
              const existingConfig = this.configManager.getAppConfig(appId);
              if (existingConfig && existingConfig.apiKey) {
                // If there's an API key, update the full config
                this.configManager.storeAppKey(appId, existingConfig.apiKey, {
                  appName: app.name,
                  keyId: existingConfig.keyId,
                  keyName: existingConfig.keyName,
                });
              } else {
                // Even without an API key, persist the app name to avoid future lookups
                this.configManager.storeAppInfo(appId, { appName: app.name });
              }
            }
          } catch {
            // Leave the name unresolved — the ID below still identifies the app.
          }
        }

        // Only the name can be unknown; the ID always is known here. Showing
        // it alone beats pairing a real ID with an invented "Unknown App".
        displayParts.push(
          appName
            ? `${chalk.green("App=")}${chalk.green.bold(appName)} ${chalk.gray(`(${appId})`)}`
            : `${chalk.green("App=")}${chalk.green.bold(appId)}`,
        );

        // Check auth method - token or API key
        const tokenFromEnv = process.env.ABLY_TOKEN;
        if (tokenFromEnv) {
          // For token auth, show truncated token
          const truncatedToken =
            tokenFromEnv.length > 20
              ? `${tokenFromEnv.slice(0, 17)}...`
              : tokenFromEnv;
          displayParts.push(
            `${chalk.magenta("Auth=")}${chalk.magenta.bold("Token")} ${chalk.gray(`(${truncatedToken})`)}`,
          );
        } else {
          // For API key auth
          const apiKey =
            flags["api-key"] || this.configManager.getApiKey(appId);
          if (apiKey) {
            const keyId = extractKeyNameFromApiKey(apiKey);
            const keyName =
              this.configManager.getKeyName(appId) || "Default Key";
            // Format the full key name (app_id.key_id)
            const formattedKeyName = keyId.includes(".")
              ? keyId
              : `${appId}.${keyId}`;
            displayParts.push(
              `${chalk.yellow("Key=")}${chalk.yellow.bold(keyName)} ${chalk.gray(`(${formattedKeyName})`)}`,
            );
          }
        }

        const clientId = this.bannerClientId(flags);
        if (clientId) {
          displayParts.push(
            `${chalk.blue("Client=")}${chalk.blue.bold(clientId)}`,
          );
        }
      }
    }

    // Only display if we have parts to show
    if (displayParts.length > 0) {
      // Display the info on a single line with separator bullets
      this.log(
        `${chalk.dim("Using:")} ${displayParts.join(` ${chalk.dim("•")} `)}`,
      );
      this.log(""); // Add blank line for readability
    }
  }

  /**
   * The client ID shown in the banner. Invalid values are reported when the
   * client is built, so the banner just omits them.
   */
  private bannerClientId(flags: BaseFlags): string | undefined {
    if (process.env.ABLY_TOKEN) {
      const identity = readTokenIdentity(process.env.ABLY_TOKEN);
      if (identity.kind !== "jwt") return undefined;
      if (identity.clientId !== "*") return identity.clientId;
    }

    try {
      return this.resolveActingIdentity(flags).clientId;
    } catch {
      return undefined;
    }
  }

  /**
   * The identity this command acts as under API-key auth or a wildcard
   * token, resolved once.
   *
   * @throws InvalidClientIdError when the winning value is empty or "*".
   */
  private resolveActingIdentity(flags: BaseFlags): ClientIdentity {
    if (this.actingIdentity) return this.actingIdentity;

    const identity = resolveClientIdentity(
      this.identityFlag(flags),
      this.configManager,
    );
    this.actingIdentity =
      identity.clientId &&
      this.suffixClientIdPerProcess &&
      identity.source !== "flag"
        ? {
            ...identity,
            clientId: `${identity.clientId}-${randomUUID().slice(0, 8)}`,
          }
        : identity;
    return this.actingIdentity;
  }

  /**
   * Resolve host, port and TLS for the data plane from the first source that
   * supplies them: `--url`, `--endpoint`, `ABLY_URL`, `ABLY_ENDPOINT`, then the
   * account profile. Flags beat environment variables. The individual
   * `--port`/`--tls-port`/`--tls` flags are applied by the caller on top, so
   * they can override a single field.
   *
   * `--endpoint` and `ABLY_ENDPOINT` name a different server, so they start
   * from the SDK's default port and TLS rather than inheriting a profile's
   * (e.g. a local profile's `localhost:8081` without TLS).
   */
  private resolveDataPlaneRouting(
    flags: BaseFlags,
  ): DataPlaneConfig | undefined {
    if (flags.url) {
      return this.routingFromUrl(flags.url, "--url", flags);
    }

    if (flags.endpoint) {
      return { endpoint: flags.endpoint };
    }

    if (process.env.ABLY_URL) {
      return this.routingFromUrl(process.env.ABLY_URL, "ABLY_URL", flags);
    }

    if (process.env.ABLY_ENDPOINT) {
      return { endpoint: process.env.ABLY_ENDPOINT };
    }

    return this.configManager.getDataPlane();
  }

  /** Parse a routing URL, failing the command with the source named. */
  private routingFromUrl(
    raw: string,
    source: string,
    flags: BaseFlags,
  ): DataPlaneConfig {
    let parsed: ServerUrl;
    try {
      parsed = parseServerUrl(raw);
    } catch (error) {
      this.fail(
        `Invalid ${source} value: ${errorMessage(error)}`,
        flags,
        "routing",
      );
    }

    // The SDK routes by hostname, so a path would be silently discarded.
    if (parsed.path) {
      this.fail(
        `${source} must not include a path (got "${parsed.path}"). Ably routes by host, so use a value like http://localhost:8081.`,
        flags,
        "routing",
      );
    }

    return { endpoint: parsed.host, port: parsed.port, tls: parsed.tls };
  }

  /**
   * True for commands whose requests go to the Control API rather than to the
   * data plane. Overridden in ControlBaseCommand, and used by the banner to
   * name the server the command will actually talk to — `apps list` reaches a
   * control plane even though it also reports app and key context.
   */
  protected get usesControlApi(): boolean {
    return false;
  }

  /**
   * Render the server this command will talk to, or undefined when it is
   * Ably's default and so not worth stating. Whatever supplied the routing —
   * flag, environment variable, or the selected profile — the value is a URL,
   * so the banner reads the same for both planes and never hides a port.
   */
  private formatBannerEndpoint(flags: BaseFlags): string | undefined {
    if (this.usesControlApi) {
      // A locally-run control plane is stored as a full URL; a host override
      // has to be given the scheme its requests will use.
      const controlUrl = this.configManager.getControlUrl();
      if (controlUrl) return controlUrl;

      const host = flags["control-host"] ?? process.env.ABLY_CONTROL_HOST;
      return host ? `${controlHostScheme(host)}://${host}` : undefined;
    }

    return formatEndpointUrl(this.resolveDataPlaneRouting(flags));
  }

  /**
   * Display information for control plane commands
   * Shows only account information
   */
  protected async displayControlPlaneInfo(flags: BaseFlags): Promise<void> {
    if (
      !flags.quiet &&
      !this.shouldOutputJson(flags) &&
      !this.shouldSuppressOutput(flags)
    ) {
      await this.displayAuthInfo(flags, false);
    }
  }

  /**
   * Display information for data plane (product API) commands
   * Shows account, app, and authentication information
   */
  protected async displayDataPlaneInfo(flags: BaseFlags): Promise<void> {
    if (
      !flags.quiet &&
      !this.shouldOutputJson(flags) &&
      !this.shouldSuppressOutput(flags)
    ) {
      await this.displayAuthInfo(flags, true);
    }
  }

  protected async ensureAppAndKey(
    flags: BaseFlags,
  ): Promise<{ apiKey: string; appId: string } | null> {
    // If in web CLI mode, use environment variables directly
    if (this.isWebCliMode) {
      // Extract app ID from ABLY_API_KEY environment variable
      const apiKey = process.env.ABLY_API_KEY || "";
      if (!apiKey) {
        this.log("ABLY_API_KEY environment variable is not set");
        return null;
      }

      // Debug log the API key format (masking the secret part)
      const keyName = extractKeyNameFromApiKey(apiKey);
      const maskedKey = keyName ? `${keyName}:***` : apiKey;
      this.debug(`Using API key format: ${maskedKey}`);

      const appId = extractAppIdFromApiKey(apiKey);
      if (!appId) {
        this.log("Failed to extract app ID from API key");
        return null;
      }

      this.debug(`Extracted app ID: ${appId}`);
      return { apiKey, appId };
    }

    // Check if we have an app and key from flags or config
    let appId = flags.app || this.configManager.getCurrentAppId();
    let apiKey = this.configManager.getApiKey(appId);

    // When apiKey comes from ABLY_API_KEY env var but appId is missing, extract it from the key
    if (apiKey && !appId) {
      appId = extractAppIdFromApiKey(apiKey);
    }

    // If we have both, return them
    if (appId && apiKey) {
      return { apiKey, appId };
    }

    // Get access token for control API
    const accessToken =
      process.env.ABLY_ACCESS_TOKEN || this.configManager.getAccessToken();
    if (!accessToken) {
      return null;
    }

    const controlApi = new ControlApi({
      accessToken,
      // A token from ABLY_ACCESS_TOKEN carries no stored account choice, so it
      // acts on the token's default account.
      accountId: process.env.ABLY_ACCESS_TOKEN
        ? undefined
        : this.configManager.getCurrentAccount()?.accountId,
      controlHost: flags["control-host"] || process.env.ABLY_CONTROL_HOST,
    });

    // If no app is selected, prompt to select one
    if (!appId) {
      if (!this.shouldSuppressOutput(flags)) {
        this.log("Select an app to use for this command:");
      }

      const selectedApp = await this.interactiveHelper.selectApp(controlApi);

      if (!selectedApp) return null;

      appId = selectedApp.id;
      this.configManager.setCurrentApp(appId);
      // Store app name along with app ID
      this.configManager.storeAppInfo(appId, { appName: selectedApp.name });
      if (!this.shouldSuppressOutput(flags)) {
        this.log(`  Selected app: ${selectedApp.name} (${appId})\n`);
      }
    }

    // If no key is selected, prompt to select one
    if (!apiKey) {
      if (!this.shouldSuppressOutput(flags)) {
        this.log("Select an API key to use for this command:");
      }

      const selectedKey = await this.interactiveHelper.selectKey(
        controlApi,
        appId,
      );

      if (!selectedKey) return null;

      apiKey = selectedKey.key;
      // Store key with metadata including key name and ID
      this.configManager.storeAppKey(appId, apiKey, {
        keyId: selectedKey.id,
        keyName: selectedKey.name || "Unnamed key",
      });
      if (!this.shouldSuppressOutput(flags)) {
        this.log(
          `  Selected key: ${selectedKey.name || "Unnamed key"} (${selectedKey.id})\n`,
        );
      }
    }

    return { apiKey, appId };
  }

  /**
   * This hook runs before command execution
   * It's the oclif standard hook that runs before the run() method
   */
  /**
   * Emit a terminal "completed" line so JSON consumers know the command is
   * done. Suppressed when the command is being delegated to from another
   * command (the outer command emits its own terminator).
   */
  private logCompletedStatus(exitCode: 0 | 1): void {
    const isJsonMode =
      this.argv.includes("--json") || this.argv.includes("--pretty-json");
    if (!isJsonMode || this.argv.includes("--skip-completed-status")) return;

    const flags: BaseFlags = this.argv.includes("--pretty-json")
      ? { "pretty-json": true }
      : { json: true };
    this.log(
      this.formatJsonRecord(
        JsonRecordType.Status,
        { status: "completed", exitCode },
        flags,
      ),
    );
  }

  async finally(err: Error | undefined): Promise<void> {
    // Clean up cached clients
    try {
      if (this._cachedRealtimeClient) {
        const client = this._cachedRealtimeClient;

        if (
          client.connection.state !== "closed" &&
          client.connection.state !== "failed"
        ) {
          await new Promise<void>((resolve) => {
            const timeout = setTimeout(() => {
              resolve();
            }, 2000);

            const onClosedOrFailed = () => {
              clearTimeout(timeout);
              resolve();
            };

            client.connection.once("closed", onClosedOrFailed);
            client.connection.once("failed", onClosedOrFailed);

            client.close();
          });
        }
      }
    } catch (error) {
      // Log but don't throw cleanup errors
      this.debug(`Realtime client cleanup error: ${String(error)}`);
    }

    this.logCompletedStatus(err ? 1 : 0);

    // Call super to maintain the parent class functionality
    await super.finally(err);
  }

  protected formatJsonOutput(
    data: Record<string, unknown>,
    flags: BaseFlags,
  ): string {
    return escapeJsonControlChars(this.serializeJson(data, flags));
  }

  private serializeJson(data: Record<string, unknown>, flags: BaseFlags) {
    if (this.isPrettyJsonOutput(flags)) {
      try {
        return colorJson(data);
      } catch (error) {
        // Fallback to regular JSON.stringify
        this.debug(
          `Error using color-json: ${error instanceof Error ? error.message : String(error)}. Falling back to regular JSON.`,
        );
        return JSON.stringify(data, null, 2);
      }
    }

    // Compact single-line JSON output for --json (NDJSON-friendly)
    return JSON.stringify(data);
  }

  /**
   * Wraps data in a typed envelope with `type` and `command` fields.
   * - "result" and "error" types include `success: boolean`
   * - "event" and "log" types include only `type` and `command`
   *
   * Output is compact single-line for --json (NDJSON for streaming),
   * or pretty-printed for --pretty-json.
   */
  protected formatJsonRecord(
    type: JsonRecordType,
    data: Record<string, unknown>,
    flags: BaseFlags,
  ): string {
    const record = buildJsonRecord(type, this.id || "unknown", data);
    return this.formatJsonOutput(record, flags);
  }

  protected logJsonResult(
    data: Record<string, unknown>,
    flags: BaseFlags,
  ): void {
    this.log(this.formatJsonRecord(JsonRecordType.Result, data, flags));
  }

  protected logJsonEvent(
    data: Record<string, unknown>,
    flags: BaseFlags,
  ): void {
    this.log(this.formatJsonRecord(JsonRecordType.Event, data, flags));
  }

  /**
   * Log a progress message. Silent in JSON mode (structured events convey
   * the same information). Non-JSON mode: emits formatted text on stderr.
   */
  protected logProgress(message: string, flags: BaseFlags): void {
    if (!this.shouldOutputJson(flags)) {
      this.logToStderr(formatProgress(message));
    }
  }

  /**
   * Log a success message. Silent in JSON mode (the result record's
   * success:true already conveys this). Non-JSON mode: emits formatted
   * text on stderr.
   */
  protected logSuccessMessage(message: string, flags: BaseFlags): void {
    if (!this.shouldOutputJson(flags)) {
      this.logToStderr(formatSuccess(message));
    }
  }

  /**
   * Log a listening message for passive subscribe/stream commands.
   * JSON mode: emits a status event on stdout (agents need the signal).
   * Non-JSON mode: emits formatted text on stderr.
   */
  protected logListening(message: string, flags: BaseFlags): void {
    if (this.shouldOutputJson(flags)) {
      this.log(
        this.formatJsonRecord(
          JsonRecordType.Status,
          { status: "listening", message: stripAnsi(message) },
          flags,
        ),
      );
    } else {
      this.logToStderr(formatListening(message));
    }
  }

  /**
   * Log a holding message for commands that hold state (enter, set, acquire).
   * JSON mode: emits a status event on stdout (agents need the signal).
   * Non-JSON mode: emits formatted text on stderr.
   */
  protected logHolding(message: string, flags: BaseFlags): void {
    if (this.shouldOutputJson(flags)) {
      this.log(
        this.formatJsonRecord(
          JsonRecordType.Status,
          { status: "holding", message: stripAnsi(message) },
          flags,
        ),
      );
    } else {
      this.logToStderr(formatListening(message));
    }
  }

  /**
   * Log a warning message. JSON mode: emits a status event on stdout
   * (agents need actionable warnings). Non-JSON mode: emits formatted
   * text on stderr.
   */
  protected logWarning(message: string, flags: BaseFlags): void {
    if (this.shouldOutputJson(flags)) {
      this.log(
        this.formatJsonRecord(
          JsonRecordType.Status,
          { status: "warning", message: stripAnsi(message) },
          flags,
        ),
      );
    } else {
      this.logToStderr(formatWarning(message));
    }
  }

  protected getClientOptions(flags: BaseFlags): Ably.ClientOptions {
    const options: Ably.ClientOptions = {};
    const isJsonMode = this.shouldOutputJson(flags);

    // Handle authentication: ABLY_TOKEN env → flags["api-key"] (set by ensureAppAndKey) → ABLY_API_KEY env → config
    if (process.env.ABLY_TOKEN) {
      options.token = process.env.ABLY_TOKEN;
      this.applyTokenIdentity(options, process.env.ABLY_TOKEN, flags);
    } else if (flags["api-key"]) {
      this.applyApiKeyAuth(options, flags["api-key"], flags);
    } else if (process.env.ABLY_API_KEY) {
      this.applyApiKeyAuth(options, process.env.ABLY_API_KEY, flags);
    } else {
      const apiKey = this.configManager.getApiKey();
      if (apiKey) {
        options.key = apiKey;
        this.setClientId(options, flags);
      }
    }

    // Data plane routing: --url → --endpoint → ABLY_URL → ABLY_ENDPOINT →
    // account config, with the individual --port/--tls-port/--tls flags
    // overriding single fields on top. The URL forms set host, port and TLS
    // together, which is what a local server needs; --endpoint and
    // ABLY_ENDPOINT set only the SDK's endpoint, leaving port and TLS at the
    // SDK defaults.
    const dataPlane = this.resolveDataPlaneRouting(flags);

    if (dataPlane?.endpoint) {
      options.endpoint = dataPlane.endpoint;
    }

    if (flags.tls !== undefined) {
      options.tls = flags.tls === "true";
    } else if (dataPlane?.tls !== undefined) {
      options.tls = dataPlane.tls;
    }

    // The SDK reads `port` when TLS is off and `tlsPort` when it is on, so the
    // single resolved port has to be routed to whichever one is live.
    const tlsEnabled = options.tls !== false;

    if (flags.port !== undefined) {
      options.port = flags.port;
    } else if (dataPlane?.port !== undefined && !tlsEnabled) {
      options.port = dataPlane.port;
    }

    if (flags["tls-port"] !== undefined) {
      options.tlsPort = flags["tls-port"];
    } else if (dataPlane?.port !== undefined && tlsEnabled) {
      options.tlsPort = dataPlane.port;
    }

    // Always add a log handler to control SDK output formatting and destination
    options.logHandler = (message: string, level: number) => {
      // Allow commands to suppress SDK error logs during cleanup. Set by
      // SpacesBaseCommand.finally() to silence teardown noise (e.g. the
      // Spaces SDK's cursors module queues a presence enter that fails with
      // 80017 when the connection closes). Only suppresses error-level logs
      // (level <= 1); only active after run() completes — see the comment
      // in SpacesBaseCommand.finally() for the full safety rationale.
      if (this._suppressSdkErrorLogs && level <= 1) return;

      if (isJsonMode) {
        // JSON Mode Handling
        if (flags.verbose && level <= 2) {
          // Verbose JSON: Log ALL SDK messages via logCliEvent
          const logData = { sdkLogLevel: level, sdkMessage: message };
          this.logCliEvent(
            flags,
            "ablySdk",
            `LogLevel-${level}`,
            message,
            logData,
          );
        }
        // SDK errors (level <= 1) are surfaced by command-level error handling.
        // Raw SDK error output is only shown with --verbose (above).
      } else {
        // Non-JSON Mode Handling
        if (flags.verbose && level <= 2) {
          // Verbose Non-JSON: Log ALL SDK messages via logCliEvent (human-readable)
          const logData = { sdkLogLevel: level, sdkMessage: message };
          // logCliEvent handles non-JSON formatting when verbose is true
          this.logCliEvent(
            flags,
            "ablySdk",
            `LogLevel-${level}`,
            message,
            logData,
          );
        }
        // SDK errors (level <= 1) are surfaced by setupConnectionStateLogging(),
        // setupChannelStateLogging(), setupRoomStatusHandler(), and command-level
        // catch blocks. Raw SDK error output is only shown with --verbose (above).
        // If not verbose non-JSON and level > 1, suppress non-error SDK logs
      }
    };

    // Set logLevel to highest ONLY when using custom handler to capture everything needed by it
    options.logLevel = 4;

    // Add agent header to identify requests from the CLI. Web CLI traffic is
    // tagged separately so Ably can distinguish hosted vs local usage.
    (
      options as Ably.ClientOptions & { agents: Record<string, string> }
    ).agents = getAgents();

    return options;
  }

  // Initialize command and check restrictions
  async init() {
    await super.init();

    await resolveAgentContext((message) => this.logToStderr(message));

    // Set current command for interrupt feedback
    if (this.id) {
      // Convert command ID to readable format (e.g., "channels:subscribe" stays as is)
      process.env.ABLY_CURRENT_COMMAND = this.id;
    }

    // Check if command is allowed to run in web CLI mode
    this.checkWebCliRestrictions();
  }

  /**
   * Checks if a command is allowed to run in web CLI mode
   * This should be called by commands that are restricted in web CLI mode
   *
   * @returns True if command can run, false if it's restricted
   */
  protected isAllowedInWebCliMode(command?: string): boolean {
    if (!this.isWebCliMode) {
      return true; // Not in web CLI mode, allow all commands
    }

    // Use the current command ID if none provided
    const commandId = command || this.id || "";

    // Check if the command matches any restricted pattern
    return !WEB_CLI_RESTRICTED_COMMANDS.some((pattern) =>
      this.matchesCommandPattern(commandId, pattern),
    );
  }

  protected isPrettyJsonOutput(flags: BaseFlags): boolean {
    return (
      flags["pretty-json"] === true ||
      this.hasRawArgvFlag(flags, "--pretty-json")
    );
  }

  /**
   * Logs a CLI event.
   * If --verbose is enabled:
   *   - If --json or --pretty-json is also enabled, outputs the event as structured JSON.
   *   - Otherwise (normal mode), outputs the human-readable message prefixed with the component.
   * Does nothing if --verbose is not enabled.
   */
  protected logCliEvent(
    flags: BaseFlags,
    component: string,
    event: string,
    message: string,
    data: Record<string, unknown> = {},
  ): void {
    // Only log if verbose mode is enabled
    if (!flags.verbose) {
      return;
    }

    const isJsonMode = this.shouldOutputJson(flags);

    if (isJsonMode) {
      // Output structured JSON log with envelope
      const logEntry = {
        component,
        event,
        message,
        timestamp: new Date().toISOString(),
        ...data,
      };
      this.log(this.formatJsonRecord(JsonRecordType.Log, logEntry, flags));
    } else {
      // Output human-readable log in normal (verbose) mode
      this.log(`${chalk.dim(`[${component}]`)} ${message}`);
    }
  }

  /**
   * Helper method to parse and validate an API key
   * Returns null if invalid, or the parsed components if valid
   */
  protected parseApiKey(
    apiKey: string,
  ): { appId: string; keyId: string; keySecret: string } | null {
    if (!apiKey) return null;

    // API key format should be APP_ID.KEY_ID:KEY_SECRET
    const parts = apiKey.split(":");
    if (parts.length !== 2) {
      this.debug(`Invalid API key format: missing colon separator`);
      return null;
    }

    const keyParts = parts[0]!.split(".");
    if (keyParts.length !== 2) {
      this.debug(`Invalid API key format: missing period separator in key`);
      return null;
    }

    const appId = keyParts[0]!;
    const keyId = keyParts[1];
    const keySecret = parts[1];

    if (!appId || !keyId || !keySecret) {
      this.debug(`Invalid API key format: missing required parts`);
      return null;
    }

    return { appId, keyId, keySecret };
  }

  protected shouldOutputJson(flags: BaseFlags): boolean {
    return (
      flags.json === true ||
      flags["pretty-json"] === true ||
      flags.format === "json" ||
      this.hasRawArgvFlag(flags, "--json") ||
      this.hasRawArgvFlag(flags, "--pretty-json")
    );
  }

  /**
   * Check raw argv for a flag when flags haven't been parsed yet (empty object).
   * Used so pre-parse errors still respect --json/--pretty-json.
   */
  private hasRawArgvFlag(flags: BaseFlags, flag: string): boolean {
    return Object.keys(flags).length === 0 && this.argv.includes(flag);
  }

  /**
   * Determine if this command should show account/app info
   * Based on a centralized list of exceptions
   */
  protected shouldShowAuthInfo(): boolean {
    // Convert command ID to normalized format for comparison
    const commandId = (this.id || "").replaceAll(" ", ":").toLowerCase();

    // Check if command is in the exceptions list
    for (const skipCmd of SKIP_AUTH_INFO_COMMANDS) {
      // Check exact match
      if (commandId === skipCmd) {
        return false;
      }

      // Check if this is a subcommand of a skip command
      if (commandId.startsWith(skipCmd + ":")) {
        return false;
      }

      // Check if command ID path includes the skip command
      // This covers case when command ID is space-separated
      const spacedCommandId = this.id?.toLowerCase() || "";
      const spacedSkipCmd = skipCmd.replaceAll(":", " ").toLowerCase();

      if (
        spacedCommandId === spacedSkipCmd ||
        spacedCommandId.startsWith(spacedSkipCmd + " ")
      ) {
        return false;
      }
    }

    return true;
  }

  // Add this method to check if we should suppress output
  protected shouldSuppressOutput(flags: BaseFlags): boolean {
    return flags["token-only"] === true;
  }

  /**
   * Display auth info at the beginning of command execution
   * This should be called at the start of run() in command implementations
   */
  protected async showAuthInfoIfNeeded(flags: BaseFlags = {}): Promise<void> {
    // Skip if already shown
    if (this._authInfoShown) {
      this.debug(`Auth info already shown for command: ${this.id}`);
      return;
    }

    // Skip auth info if specified in the exceptions list
    if (!this.shouldShowAuthInfo()) {
      this.debug(`Skipping auth info display for command: ${this.id}`);
      return;
    }

    // Skip auth info if output is suppressed
    const shouldSuppress =
      flags.quiet ||
      this.shouldOutputJson(flags) ||
      flags["token-only"] ||
      this.shouldSuppressOutput(flags);
    if (shouldSuppress) {
      return;
    }

    // Skip auth info display in Web CLI mode
    if (this.isWebCliMode) {
      this.debug(`Skipping auth info display in Web CLI mode: ${this.id}`);
      return;
    }

    // Determine command type and show appropriate info
    if (
      this.id?.startsWith("apps") ||
      this.id?.startsWith("channels") ||
      this.id?.startsWith("auth") ||
      this.id?.startsWith("rooms") ||
      this.id?.startsWith("spaces") ||
      this.id?.startsWith("logs") ||
      this.id?.startsWith("connections") ||
      this.id?.startsWith("queues") ||
      this.id?.startsWith("bench")
    ) {
      // Data plane commands (product API)
      await this.displayDataPlaneInfo(flags);
      this._authInfoShown = true;
    } else if (
      this.id?.startsWith("accounts") ||
      this.id?.startsWith("integrations")
    ) {
      // Control plane commands
      await this.displayControlPlaneInfo(flags);
      this._authInfoShown = true;
    }
  }

  private async handleInvalidKey(flags: BaseFlags): Promise<void> {
    const appId = flags.app || this.configManager.getCurrentAppId();

    if (appId) {
      if (this.shouldOutputJson(flags)) {
        // In JSON mode, auto-remove the invalid key — it can't be used anyway
        this.configManager.removeApiKey(appId);
      } else {
        this.logToStderr(
          "The configured API key appears to be invalid or revoked.",
        );

        const shouldRemove = await promptForConfirmation(
          "Would you like to remove this invalid key from your configuration?",
        );

        if (shouldRemove) {
          this.configManager.removeApiKey(appId);
          this.logToStderr("Invalid key removed from configuration.");
        }
      }
    }
  }

  private applyApiKeyAuth(
    options: Ably.ClientOptions,
    apiKey: string,
    flags: BaseFlags,
  ): void {
    options.key = apiKey;

    // In web CLI mode, validate the API key format
    if (this.isWebCliMode) {
      const parsedKey = this.parseApiKey(apiKey);
      if (parsedKey) {
        this.debug(
          `Using API key with appId=${parsedKey.appId}, keyId=${parsedKey.keyId}`,
        );
      } else {
        this.log(
          chalk.yellow(
            `Warning: API key format appears to be invalid. Expected format: APP_ID.KEY_ID:KEY_SECRET`,
          ),
        );
      }
    }

    this.setClientId(options, flags);
  }

  /**
   * The --client-id value, but only when the command declares the shared
   * identity flag. Push and token commands declare their own --client-id to
   * name a target or filter, which must never become the CLI's own identity.
   */
  private identityFlag(flags: BaseFlags): string | undefined {
    return this.declaresIdentityFlag() ? flags["client-id"] : undefined;
  }

  private declaresIdentityFlag(): boolean {
    const declared = (this.constructor as { flags?: Record<string, unknown> })
      .flags?.["client-id"];
    return declared === clientIdFlag["client-id"];
  }

  /**
   * The client ID this command acts as under API-key auth. Fails the command
   * on a value the CLI cannot act as, such as "" or "*".
   */
  protected resolveClientId(flags: BaseFlags): string | undefined {
    const identity = this.validatedIdentity(flags, () =>
      this.resolveActingIdentity(flags),
    );

    this.logCliEvent(
      flags,
      "clientId",
      "resolved",
      identity.clientId
        ? `Acting as client ID ${identity.clientId} (from ${identity.source}).`
        : "Acting with no client ID.",
      { clientId: identity.clientId, source: identity.source },
    );

    return identity.clientId;
  }

  /**
   * The client ID to bind a minted token to: --client-id when given, which
   * may be "*" to let the holder assume any identity, otherwise the identity
   * the CLI itself acts as.
   */
  protected resolveTokenClientId(flags: BaseFlags): string | undefined {
    if (flags["client-id"] === undefined) return this.resolveClientId(flags);

    const identity = this.validatedIdentity(flags, () =>
      resolveClientIdentity(flags["client-id"], this.configManager, {
        allowWildcard: true,
      }),
    );

    // The client that issues the token acts as the token's identity, so the
    // default identity is never resolved. It cannot act as "*", and only
    // signs with the key, so it then acts with no client ID. The "none"
    // warning has already been shown.
    this.actingIdentity = {
      ...identity,
      clientId: identity.clientId === "*" ? undefined : identity.clientId,
      optedOut: false,
    };

    return identity.clientId;
  }

  /**
   * Resolve an identity, failing the command on an invalid value and warning
   * when the deprecated "none" opt-out was used.
   */
  private validatedIdentity(
    flags: BaseFlags,
    resolve: () => ClientIdentity,
  ): ClientIdentity {
    let identity;
    try {
      identity = resolve();
    } catch (error) {
      if (error instanceof InvalidClientIdError) {
        this.fail(error.message, flags, "clientId");
      }

      throw error;
    }

    if (identity.optedOut) {
      this.logWarning(
        `Acting with no client ID ("none" from ${describeClientIdSource(identity.source)}) is deprecated: apps that require identified clients reject it. Remove it to use your default client ID, or set ${CLIENT_ID_ENV_VAR}.`,
        flags,
      );
    }

    return identity;
  }

  private setClientId(options: Ably.ClientOptions, flags: BaseFlags): void {
    const clientId = this.resolveClientId(flags);
    if (clientId !== undefined) {
      options.clientId = clientId;
    }
  }

  /**
   * Under token auth the identity is the token's, never overridden. A JWT
   * must carry a clientId; a native Ably token is opaque, so its identity is
   * only known once Ably accepts it. A wildcard ("*") JWT lets its holder
   * pick an identity, so the CLI acts as the one it would under API-key auth.
   */
  private applyTokenIdentity(
    options: Ably.ClientOptions,
    token: string,
    flags: BaseFlags,
  ): void {
    const identity = readTokenIdentity(token);
    if (identity.kind === "jwt" && identity.clientId === "*") {
      this.setClientId(options, flags);
      return;
    }

    if (this.identityFlag(flags) && !this.shouldSuppressOutput(flags)) {
      this.logWarning(
        "--client-id is ignored when using token authentication; the client ID comes from the token.",
        flags,
      );
    }

    if (identity.kind === "jwt" && identity.clientId === undefined) {
      this.fail(
        `The JWT in ABLY_TOKEN has no ${CLIENT_ID_CLAIM} claim. Tokens used with the CLI must carry a client ID; re-issue it with "ably auth issue-jwt-token --client-id <id>".`,
        flags,
        "auth",
      );
    }

    this.logCliEvent(
      flags,
      "clientId",
      "resolved",
      identity.kind === "jwt"
        ? `Acting as client ID ${identity.clientId} (from token).`
        : "Acting as the client ID bound to the token.",
      {
        clientId: identity.kind === "jwt" ? identity.clientId : undefined,
        source: "token",
      },
    );
  }

  /**
   * Centralized handler for cleaning up resources like Ably connections
   * Includes a timeout to prevent hanging if cleanup takes too long
   * @param cleanupFunction The async function to perform cleanup
   * @param timeoutMs Timeout duration in milliseconds (default 5000)
   */
  protected setupCleanupHandler(
    cleanupFunction: () => Promise<void>,
    timeoutMs = 5_000,
  ): Promise<void> {
    // In interactive mode, respect the 5-second SIGINT timeout
    // Leave 500ms buffer for the process to exit cleanly
    const isInteractive = process.env.ABLY_INTERACTIVE_MODE === "true";
    const effectiveTimeout = isInteractive
      ? Math.min(timeoutMs, 4500)
      : timeoutMs;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.logToStderr(formatWarning("Cleanup operation timed out."));
        reject(new Error("Cleanup timed out")); // Reject promise on timeout
      }, effectiveTimeout);

      // Execute the cleanup function
      void (async () => {
        try {
          await cleanupFunction();
        } catch (error) {
          this.logToStderr(
            chalk.red(`Error during cleanup: ${(error as Error).message}`),
          );
          // Don't necessarily reject the main promise here, depends on desired behavior
          // For now, we just log it
        } finally {
          clearTimeout(timeout);
          resolve();
        }
      })();
    });
  }

  /**
   * Check if account information should be hidden for this command execution
   * This is the case when:
   * 1. No account is configured
   * 2. Explicit API key or token is provided
   * 3. Explicit access token is provided
   * 4. Environment variables are used for auth
   */
  protected shouldHideAccountInfo(): boolean {
    // Check if there's no account configured
    const currentAccount = this.configManager.getCurrentAccount();
    if (!currentAccount) {
      return true;
    }

    // Hide account info if explicit auth credentials are provided via env vars
    return (
      Boolean(process.env.ABLY_API_KEY) ||
      Boolean(process.env.ABLY_TOKEN) ||
      Boolean(process.env.ABLY_ACCESS_TOKEN)
    );
  }

  /**
   * Set up connection state logging for a Realtime client
   * This should be called after creating a Realtime client for long-running commands
   */
  protected setupConnectionStateLogging(
    client: Ably.PubSubRealtimeClient,
    flags: BaseFlags,
    options?: {
      component?: string;
      includeUserFriendlyMessages?: boolean;
    },
  ): () => void {
    const component = options?.component || "connection";
    const showUserMessages = options?.includeUserFriendlyMessages || false;
    const health = new ConnectionHealthMonitor((error) =>
      this.connectionLost.abort(error),
    );

    const connectionStateHandler = (
      stateChange: Ably.ConnectionStateChange,
    ) => {
      health.handle(stateChange);

      // Always emit in JSON mode so agents can observe connection lifecycle
      if (this.shouldOutputJson(flags)) {
        const eventData: Record<string, unknown> = {
          current: stateChange.current,
          previous: stateChange.previous,
        };
        if (stateChange.reason) {
          eventData.reason = {
            message: stateChange.reason.message,
            code: stateChange.reason.code,
            statusCode: stateChange.reason.statusCode,
          };
        }
        this.log(
          this.formatJsonRecord(
            JsonRecordType.Event,
            { component, event: "connectionStateChange", ...eventData },
            flags,
          ),
        );
      }

      // Verbose log (for non-JSON verbose, or JSON verbose with extra detail)
      this.logCliEvent(
        flags,
        component,
        stateChange.current,
        `Connection state changed to ${stateChange.current}`,
        { reason: stateChange.reason },
      );

      // User-friendly messages on stderr (visible even when piping JSON)
      if (showUserMessages) {
        switch (stateChange.current) {
          case "connected": {
            // Don't show connected message - it's implied by successful channel/space operations
            break;
          }
          case "disconnected": {
            this.logWarning("Disconnected from Ably.", flags);
            break;
          }
          case "failed": {
            this.logWarning(
              `Connection failed: ${stateChange.reason?.message || "Unknown error"}.`,
              flags,
            );
            break;
          }
          case "suspended": {
            this.logWarning("Connection suspended.", flags);
            break;
          }
          case "connecting": {
            // Don't show connecting message - it's too transient
            break;
          }
        }
      }
    };

    client.connection.on(connectionStateHandler);

    // Return cleanup function
    return () => {
      client.connection.off(connectionStateHandler);
    };
  }

  /**
   * Set up channel state logging for a channel
   * This should be called after creating/getting a channel for long-running commands
   */
  protected setupChannelStateLogging(
    channel: Ably.RealtimeChannel,
    flags: BaseFlags,
    options?: {
      component?: string;
      includeUserFriendlyMessages?: boolean;
    },
  ): () => void {
    const component = options?.component || "channel";
    const showUserMessages = options?.includeUserFriendlyMessages || false;

    const stateChangeHandler = (stateChange: Ably.ChannelStateChange) => {
      // Always emit in JSON mode so agents can observe channel lifecycle
      if (this.shouldOutputJson(flags)) {
        const eventData: Record<string, unknown> = {
          channel: channel.name,
          current: stateChange.current,
          previous: stateChange.previous,
        };
        if (stateChange.reason) {
          eventData.reason = {
            message: stateChange.reason.message,
            code: stateChange.reason.code,
            statusCode: stateChange.reason.statusCode,
          };
        }
        this.log(
          this.formatJsonRecord(
            JsonRecordType.Event,
            { component, event: "channelStateChange", ...eventData },
            flags,
          ),
        );
      }

      // Verbose log
      this.logCliEvent(
        flags,
        component,
        stateChange.current,
        `Channel '${channel.name}' state changed to ${stateChange.current}`,
        { channel: channel.name, reason: stateChange.reason },
      );

      // Channel state messages on stderr (visible even when piping JSON)
      if (showUserMessages) {
        switch (stateChange.current) {
          case "attached": {
            // Success will be shown by the command itself in context
            break;
          }
          case "failed": {
            this.logWarning(
              `Failed to attach to channel ${formatResource(channel.name)}: ${stateChange.reason?.message || "Unknown error"}.`,
              flags,
            );
            break;
          }
          case "detached": {
            this.logWarning(
              `Detached from channel ${formatResource(channel.name)}${stateChange.reason ? ` (Reason: ${stateChange.reason.message})` : ""}.`,
              flags,
            );
            break;
          }
          case "attaching": {
            // Don't show attaching message - only show when attached or failed
            break;
          }
        }
      }
    };

    channel.on(stateChangeHandler);

    // Return cleanup function
    return () => {
      channel.off(stateChangeHandler);
    };
  }

  /**
   * Parse a JSON string flag value.
   * Calls fail() (exits) if parsing fails.
   */
  protected parseJsonFlag(
    value: string,
    flagName: string,
    flags: BaseFlags = {},
  ): unknown {
    const trimmed = value.trim();
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      // If parsing fails and the value is wrapped in a single pair of quotes
      // (common when shells pass through values like '{"a":1}'), strip them and retry.
      if (
        trimmed.length >= 2 &&
        ((trimmed.startsWith("'") && trimmed.endsWith("'")) ||
          (trimmed.startsWith('"') && trimmed.endsWith('"')))
      ) {
        try {
          return JSON.parse(trimmed.slice(1, -1));
        } catch (innerError) {
          this.fail(
            `Invalid ${flagName} JSON: ${innerError instanceof Error ? innerError.message : String(innerError)}`,
            flags,
            "parse",
          );
        }
      }
      this.fail(
        `Invalid ${flagName} JSON: ${error instanceof Error ? error.message : String(error)}`,
        flags,
        "parse",
      );
    }
  }

  /**
   * Resolve a JSON input that may be either a literal JSON string or a
   * reference to a local file. Supports the documented `@path` prefix, bare
   * path prefixes (`/`, `./`, `../`), and bare paths that happen to exist on
   * disk. Returns the raw JSON string for the caller to parse.
   *
   * SECURITY: in web CLI mode the filesystem belongs to the shared
   * terminal-server container, not the user's machine — reading from it
   * would disclose server-side files. So in web CLI mode this NEVER touches the
   * filesystem: the input is always treated as a literal JSON string, and any
   * file reference (`@file` or a path prefix) is rejected with a clear error.
   * Any command that accepts a JSON-or-file input MUST go through this helper so
   * the restriction is inherited rather than re-implemented per command.
   */
  protected resolveJsonInput(
    input: string,
    inputLabel: string,
    flags: BaseFlags,
    component: string,
  ): string {
    // Web CLI: the filesystem is server-side. Never read it; treat the input as
    // literal data. Reject anything that looks like a file reference explicitly
    // so users get a clear message instead of a confusing JSON parse error.
    // Detection is prefix-based only — we must not probe `existsSync` here, as
    // that would itself touch the server's filesystem.
    if (this.isWebCliMode) {
      const looksLikeFileReference =
        input.startsWith("@") ||
        input.startsWith("/") ||
        input.startsWith("./") ||
        input.startsWith("../");
      if (looksLikeFileReference) {
        this.fail(
          `Loading ${inputLabel} from a file is not supported in the web CLI. Pass the JSON inline instead.`,
          flags,
          component,
        );
      }
      return input;
    }

    // Local CLI: load from a file when the input is a file reference.
    if (input.startsWith("@")) {
      const filePath = path.resolve(input.slice(1));
      if (!fs.existsSync(filePath)) {
        this.fail(`File not found: ${filePath}`, flags, component);
      }
      return fs.readFileSync(filePath, "utf8");
    }

    if (
      input.startsWith("/") ||
      input.startsWith("./") ||
      input.startsWith("../")
    ) {
      const filePath = path.resolve(input);
      if (!fs.existsSync(filePath)) {
        this.fail(`File not found: ${filePath}`, flags, component);
      }
      return fs.readFileSync(filePath, "utf8");
    }

    if (fs.existsSync(path.resolve(input))) {
      return fs.readFileSync(path.resolve(input), "utf8");
    }

    return input;
  }

  /**
   * Parse a flag value as a JSON object. Rejects arrays and primitives.
   */
  protected parseJsonObjectFlag(
    value: string,
    flagName: string,
    flags: BaseFlags = {},
  ): Record<string, unknown> {
    const parsed = this.parseJsonFlag(value, flagName, flags);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      this.fail(
        `${flagName} must be a JSON object, not ${Array.isArray(parsed) ? "an array" : typeof parsed}`,
        flags,
        "parse",
      );
    }
    return parsed as Record<string, unknown>;
  }

  /**
   * Unified error handler for command catch blocks.
   * Logs the error event, preserves structured error data (Ably codes, HTTP status),
   * and outputs either JSON error envelope or human-readable error.
   *
   * Return type `never` ensures TypeScript prevents code execution after this call.
   */
  protected fail(
    error: unknown,
    flags: BaseFlags,
    component: string,
    context?: Record<string, unknown>,
    hint?: string,
  ): never {
    // If error was already handled by a prior fail() call, re-throw it.
    // This prevents double error output when fail() is called inside a try
    // block (e.g., for validation) and the catch block also calls fail().
    if (error instanceof Error && "oclif" in error) throw error;

    const cmdError = CommandError.from(error, context);
    cmdError.message = AblyBaseCommand.sanitizeSdkErrorMessage(
      cmdError.message,
    );

    this.logCliEvent(
      flags,
      component,
      "fatalError",
      `Error: ${cmdError.message}`,
      {
        error: cmdError.message,
        ...(cmdError.code === undefined ? {} : { code: cmdError.code }),
        ...cmdError.context,
      },
    );

    // A command-specific hint passed by the caller takes precedence over the
    // global registry. Use this when an Ably error code is too generic to
    // attach a universally-applicable hint (e.g. 40400 means different things
    // in `channels get-message` vs `apps`/`keys` lookups).
    const friendlyHint =
      hint ??
      getFriendlyAblyErrorHint(
        cmdError.code ??
          (typeof cmdError.context.errorCode === "number"
            ? cmdError.context.errorCode
            : undefined),
        {
          tokenAuth: Boolean(process.env.ABLY_TOKEN),
          hasClientIdFlag: this.declaresIdentityFlag(),
        },
      );

    if (this.shouldOutputJson(flags)) {
      const jsonData = cmdError.toJsonData(friendlyHint);
      this.log(this.formatJsonRecord(JsonRecordType.Error, jsonData, flags));
      this.exit(1);
    }

    // Server error messages can echo remote values (channel names, client
    // IDs), so render their control characters visibly. JSON output above is
    // already safe: JSON.stringify escapes them.
    let humanMessage = escapeControlChars(cmdError.message);
    if (friendlyHint) {
      humanMessage += `\n${friendlyHint}`;
    }

    const code =
      cmdError.code ??
      (cmdError.context.errorCode as number | string | undefined);
    if (code !== undefined) {
      const helpUrl = cmdError.context.helpUrl as string | undefined;
      humanMessage += helpUrl
        ? `\nAbly error code: ${String(code)} (${escapeControlChars(helpUrl)})`
        : `\nAbly error code: ${String(code)}`;
    }

    this.error(humanMessage);
  }

  /**
   * Wait for interrupt/timeout, log the exit reason, and set cleanupInProgress.
   * Replaces the repeated 3-line pattern in subscribe commands.
   */
  protected async waitAndTrackCleanup(
    flags: BaseFlags,
    component: string,
    duration?: number,
  ): Promise<ExitReason> {
    const exitReason = await waitUntilInterruptedOrTimeout(
      duration,
      this.connectionLost.signal,
    );
    this.logCliEvent(flags, component, "runComplete", "Exiting wait loop", {
      exitReason,
    });

    // A subscription whose connection died must not report success.
    if (exitReason === "aborted") {
      this.fail(this.connectionLost.signal.reason, flags, component);
    }

    this.cleanupInProgress = exitReason === "signal";

    // For timeout cases in CLI commands, exit immediately to prevent hanging.
    // This is especially important for E2E tests and automated scenarios.
    if (exitReason === "timeout" && !isTestMode()) {
      if (!this.shouldOutputJson(flags)) {
        this.logToStderr("Duration elapsed – command finished cleanly.");
      }
      // Exiting here skips finally(), so emit its terminal line ourselves.
      this.logCompletedStatus(0);
      // Small delay to ensure output is flushed, then force-exit to prevent
      // hanging and avoid spurious cleanup messages (e.g. "Detached from channel").
      await new Promise<void>((resolve) => setTimeout(resolve, 200));
      process.exit(0);
    }

    return exitReason;
  }

  /**
   * Apply rewind configuration to channel options.
   * Mutates the provided channelOptions.params if rewind > 0.
   */
  protected configureRewind(
    channelOptions: Ably.ChannelOptions,
    rewind: number,
    flags: BaseFlags,
    component: string,
    channelName: string,
  ): void {
    if (rewind > 0) {
      this.logCliEvent(
        flags,
        component,
        "rewindEnabled",
        `Rewind enabled for ${channelName}`,
        { channel: channelName, count: rewind },
      );
      channelOptions.params = {
        ...channelOptions.params,
        rewind: rewind.toString(),
      };
    }
  }
}
export { BaseFlags } from "./types/cli.js";
