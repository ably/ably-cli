import { AblyBaseCommand } from "./base-command.js";
import { controlApiFlags, oauthHostFlag } from "./flags.js";
import { ControlApi, App } from "./services/control-api.js";
import { OAuthClient } from "./services/oauth-client.js";
import { TokenRefreshMiddleware } from "./services/token-refresh-middleware.js";
import { BaseFlags } from "./types/cli.js";
import { errorMessage } from "./utils/errors.js";
import isWebCliMode from "./utils/web-mode.js";

export abstract class ControlBaseCommand extends AblyBaseCommand {
  // Control API commands get core + hidden control API flags + oauth-host
  // (so token refresh can target the authorization server that minted the
  // token even when --control-host points elsewhere).
  static globalFlags = { ...controlApiFlags, ...oauthHostFlag };

  protected override get usesControlApi(): boolean {
    return true;
  }

  /**
   * Create a Control API instance for making requests
   */
  protected createControlApi(flags: BaseFlags): ControlApi {
    let accessToken = process.env.ABLY_ACCESS_TOKEN;
    let tokenRefreshMiddleware: TokenRefreshMiddleware | undefined;

    // Routing is resolved from the selected profile even when the token comes
    // from the environment — the local control plane URL is a property of the
    // profile, not of the credentials. `account` is the narrower thing: the
    // profile we also take the token from, which ABLY_ACCESS_TOKEN replaces.
    const profile = this.configManager.getCurrentAccount();
    const account = accessToken ? undefined : profile;

    const hasHostOverride = Boolean(
      flags["control-host"] || process.env.ABLY_CONTROL_HOST,
    );
    const controlUrl = hasHostOverride
      ? undefined
      : this.configManager.getControlUrl();

    // A local server account only reaches a control plane if one was given at
    // login. Fail with a pointer rather than silently querying the managed
    // Control API while a local profile is selected.
    if (profile?.authMethod === "apiKey" && !controlUrl && !hasHostOverride) {
      this.fail(
        `Control API commands aren't available for local server "${this.configManager.getCurrentAccountAlias()}" because it was configured without a control plane URL.\nRe-run "ably accounts login --local" with --control-url if you are running the control plane locally, set ABLY_CONTROL_HOST to send just this command to a hosted control plane, or switch to a managed account with "ably accounts switch".`,
        flags,
        "auth",
      );
    }

    if (!accessToken) {
      if (!account) {
        this.fail(
          `No access token provided. Please set the ABLY_ACCESS_TOKEN environment variable or configure an account with "ably accounts login".`,
          flags,
          "auth",
        );
      }

      accessToken = this.configManager.getAccessToken();

      // Set up token refresh middleware for OAuth accounts.
      // The OAuth issuer is an immutable property of the token — only the host
      // that minted it can refresh it. Prefer the stored oauthHost so a
      // --control-host override (intended for control-plane routing) does not
      // silently direct refresh traffic at the wrong authorization server,
      // which would return invalid_grant and wipe a valid session.
      if (this.configManager.getAuthMethod() === "oauth") {
        const oauthHost = account.oauthHost ?? flags["oauth-host"];
        const oauthClient = new OAuthClient({
          oauthHost,
        });
        tokenRefreshMiddleware = new TokenRefreshMiddleware(
          this.configManager,
          oauthClient,
        );
      }
    }

    if (!accessToken) {
      this.fail(
        `No access token provided. Please set the ABLY_ACCESS_TOKEN environment variable or configure an account with "ably accounts login".`,
        flags,
        "auth",
      );
    }

    if (isWebCliMode() && flags["control-host"]) {
      this.fail(
        "The --control-host flag is not available in web CLI mode.",
        flags,
        "auth",
      );
    }

    // Prefer the stored account host (what the user picked at login time) so
    // later commands don't silently target the default control plane when the
    // user originally logged in against a review / staging deployment. The
    // flag still wins if explicitly passed, to allow one-off overrides.
    const controlHost = flags["control-host"] ?? account?.controlHost;

    return new ControlApi({
      accessToken,
      // The account picked at login. A token from ABLY_ACCESS_TOKEN carries
      // no stored choice, so it acts on the token's default account.
      accountId: account?.accountId,
      controlHost,
      controlUrl,
      tokenRefreshMiddleware,
    });
  }

  /**
   * Resolve app ID or fail the command with a standard error.
   * Returns the app ID string — never returns null.
   */
  protected async requireAppId(flags: BaseFlags): Promise<string> {
    const appId = await this.resolveAppId(flags);
    if (!appId) {
      this.fail(
        'No app specified. Use --app flag or select an app with "ably apps switch"',
        flags,
        "app",
      );
    }
    return appId;
  }

  protected formatDate(timestamp: number): string {
    return new Date(timestamp).toISOString();
  }

  /**
   * Resolves the app ID from the flags, current configuration, or interactive prompt
   */
  protected async resolveAppId(flags: BaseFlags): Promise<string> {
    // If app is provided in flags, use it (it could be ID or name)
    if (flags.app) {
      // Try to parse as app ID or name
      return this.resolveAppIdFromNameOrId(flags.app, flags);
    }

    // Try to get from current app configuration
    const currentAppId = this.configManager.getCurrentAppId();
    if (currentAppId) {
      return currentAppId;
    }

    // No app ID found, try to prompt for it
    return this.promptForApp(flags);
  }

  /**
   * Resolves an app ID from a name or ID
   */
  protected async resolveAppIdFromNameOrId(
    appNameOrId: string,
    flags: BaseFlags = {},
  ): Promise<string> {
    const controlApi = this.createControlApi(flags);

    try {
      const apps = await controlApi.listApps();
      const matchingApp = apps.find(
        (app: App) => app.name === appNameOrId || app.id === appNameOrId,
      );

      if (matchingApp) {
        return matchingApp.id;
      }

      this.fail(
        `App "${appNameOrId}" not found. Run "ably apps list" to see available apps.`,
        flags,
        "app",
      );
    } catch (error) {
      this.fail(
        `Failed to look up app "${appNameOrId}": ${errorMessage(error)}`,
        flags,
        "app",
      );
    }
  }

  /**
   * Resolve an account alias or ID to the account alias.
   * Matches by alias first (exact), then by accountId (exact).
   * Returns the alias string needed by configManager methods.
   */
  protected resolveAccountAlias(aliasOrId: string, flags: BaseFlags): string {
    const accounts = this.configManager.listAccounts();

    // Try alias match first
    const byAlias = accounts.find((a) => a.alias === aliasOrId);
    if (byAlias) return byAlias.alias;

    // Try accountId match
    const byId = accounts.find((a) => a.account.accountId === aliasOrId);
    if (byId) return byId.alias;

    this.fail(
      `Account "${aliasOrId}" not found. Run "ably accounts list" to see available accounts.`,
      flags,
      "account",
      {
        availableAccounts: accounts.map(({ account, alias }) => ({
          alias,
          id: account.accountId,
          name: account.accountName,
        })),
      },
    );
  }

  /**
   * Extract the appId from a key identifier.
   *
   * Accepts two formats — both embed the appId:
   *   1. Key name        — "<appId>.<keyId>"              (contains ".", no ":")
   *   2. Full key value  — "<appId>.<keyId>:<keySecret>"  (contains ":" and ".")
   */
  protected resolveAppIdForKey(
    keyNameOrValue: string,
    flags: BaseFlags,
  ): string {
    // Both accepted formats always contain "." — reject bare identifiers
    if (!keyNameOrValue || !keyNameOrValue.includes(".")) {
      this.fail(
        `Invalid key identifier "${keyNameOrValue}". Expected key name "<appId>.<keyId>" or full key value "<appId>.<keyId>:<keySecret>". Run "ably auth keys list" to see available keys.`,
        flags,
        "keyResolve",
      );
    }

    if (keyNameOrValue.includes(":")) {
      // Full key value — appId is before the first dot
      return keyNameOrValue.split(".")[0]!;
    }

    // Key name — appId is the first segment
    return keyNameOrValue.split(".")[0]!;
  }

  /**
   * Prompts the user to select an app
   */
  protected async promptForApp(flags: BaseFlags = {}): Promise<string> {
    try {
      const controlApi = this.createControlApi(flags);
      const apps = await controlApi.listApps();

      if (apps.length === 0) {
        this.fail(
          'No apps found in your account. Run "ably apps create" to create one.',
          flags,
          "app",
        );
      }

      // Prompt the user to choose an app from the list
      const app = await this.interactiveHelper.selectApp(controlApi);
      if (!app) {
        this.fail("No app selected.", flags, "app");
      }

      // Save the selected app ID as the current app
      this.configManager.setCurrentApp(app.id);

      return app.id;
    } catch (error) {
      this.fail(`Failed to get apps: ${errorMessage(error)}`, flags, "app");
    }
  }

  /**
   * Run the Control API command with standard error handling.
   * Returns the result directly — never returns null.
   */
  protected async runControlCommand<T>(
    flags: BaseFlags,
    apiCall: (api: ControlApi) => Promise<T>,
    errorPrefix = "Error executing command",
  ): Promise<T> {
    try {
      // Display account info at start of command
      await this.showAuthInfoIfNeeded(flags);

      // Create API and execute the command
      const api = this.createControlApi(flags);
      return await apiCall(api);
    } catch (error: unknown) {
      this.fail(error, flags, "controlApi", {
        errorPrefix,
      });
    }
  }
}
