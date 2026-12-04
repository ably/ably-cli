import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Config } from "@oclif/core";
import nock from "nock";
import stripAnsi from "strip-ansi";

import { AblyBaseCommand } from "../../../src/base-command.js";
import { BaseFlags } from "../../../src/types/cli.js";
import { ConfigManager } from "../../../src/services/config-manager.js";

// Test implementation of AblyBaseCommand for testing protected methods
class TestCommand extends AblyBaseCommand {
  /** Stands in for extending ControlBaseCommand, which overrides this. */
  public controlApiCommand = false;

  protected override get usesControlApi(): boolean {
    return this.controlApiCommand;
  }

  // Implement the abstract run method required by oclif
  async run(): Promise<void> {
    // No-op for testing
  }

  // For direct testing of shouldHideAccountInfo
  public testShouldHideAccountInfo(): boolean {
    return this.shouldHideAccountInfo();
  }

  // For direct testing of showAuthInfoIfNeeded
  public async testShowAuthInfoIfNeeded(flags: BaseFlags = {}): Promise<void> {
    return this.showAuthInfoIfNeeded(flags);
  }

  // For direct testing of displayAuthInfo
  public async testDisplayAuthInfo(
    flags: BaseFlags = {},
    showAppInfo: boolean = true,
  ): Promise<void> {
    return this.displayAuthInfo(flags, showAppInfo);
  }

  // Expose other protected methods for testing
  public testShouldShowAuthInfo(): boolean {
    return this.shouldShowAuthInfo();
  }

  public testShouldOutputJson(flags: BaseFlags = {}): boolean {
    return this.shouldOutputJson(flags);
  }

  public testShouldSuppressOutput(flags: BaseFlags = {}): boolean {
    return this.shouldSuppressOutput(flags);
  }

  public async testDisplayDataPlaneInfo(flags: BaseFlags = {}): Promise<void> {
    return this.displayDataPlaneInfo(flags);
  }

  public async testDisplayControlPlaneInfo(
    flags: BaseFlags = {},
  ): Promise<void> {
    return this.displayControlPlaneInfo(flags);
  }
}

describe("Auth Info Display", function () {
  let command: TestCommand;
  let configManagerStub: {
    getCurrentAccount: ReturnType<typeof vi.fn>;
    getCurrentAppId: ReturnType<typeof vi.fn>;
    getAppName: ReturnType<typeof vi.fn>;
    getApiKey: ReturnType<typeof vi.fn>;
    getEndpoint: ReturnType<typeof vi.fn>;
    getDataPlane: ReturnType<typeof vi.fn>;
    getControlUrl: ReturnType<typeof vi.fn>;
    getKeyName: ReturnType<typeof vi.fn>;
    getAccessToken: ReturnType<typeof vi.fn>;
    getAppConfig: ReturnType<typeof vi.fn>;
    storeAppInfo: ReturnType<typeof vi.fn>;
    storeAppKey: ReturnType<typeof vi.fn>;
    getAuthMethod: ReturnType<typeof vi.fn>;
  };
  let logStub: ReturnType<typeof vi.fn>;
  let debugStub: ReturnType<typeof vi.fn>;

  /**
   * Run displayAuthInfo and return the rendered "Using:" line, with colour
   * stripped — labels and values are coloured separately, so assertions on
   * "Endpoint=<value>" only see contiguous text once the codes are gone.
   */
  const usingLine = async (
    showAppInfo = true,
    flags: BaseFlags = {},
  ): Promise<string> => {
    await command.testDisplayAuthInfo(flags, showAppInfo);
    const outputCalls = logStub.mock.calls.map((call) => call[0]);
    const line = outputCalls.find(
      (output) => typeof output === "string" && output.includes("Using:"),
    );
    return typeof line === "string" ? stripAnsi(line) : "";
  };

  beforeEach(function () {
    // Create mock config manager
    configManagerStub = {
      getCurrentAccount: vi.fn(),
      getCurrentAppId: vi.fn(),
      getAppName: vi.fn(),
      getApiKey: vi.fn(),
      getEndpoint: vi.fn(),
      getDataPlane: vi.fn(),
      getControlUrl: vi.fn(),
      getKeyName: vi.fn(),
      getAccessToken: vi.fn(),
      getAppConfig: vi.fn(),
      storeAppInfo: vi.fn(),
      storeAppKey: vi.fn(),
      getAuthMethod: vi.fn(),
    };

    // Initialize command with stubs
    command = new TestCommand([], {} as unknown as Config);

    // Replace the command's configManager with our stub
    (
      command as unknown as { configManager: Partial<ConfigManager> }
    ).configManager = configManagerStub;

    // Set up common stub behaviors - will be overridden in specific tests
    configManagerStub.getCurrentAccount.mockReturnValue({
      accountId: "test-account-id",
      accountName: "Test Account",
      accessToken: "test-token",
    });

    // Stub log and debug methods
    logStub = vi.spyOn(
      command as unknown as { log: (...args: unknown[]) => void },
      "log",
    );
    debugStub = vi.spyOn(
      command as unknown as { debug: (...args: unknown[]) => void },
      "debug",
    );

    // Make sure environment variables are clean
    delete process.env.ABLY_API_KEY;
    delete process.env.ABLY_TOKEN;
    delete process.env.ABLY_ACCESS_TOKEN;
  });

  afterEach(function () {
    vi.restoreAllMocks();
  });

  describe("shouldHideAccountInfo", function () {
    it("should return true when no account is configured", function () {
      configManagerStub.getCurrentAccount.mockReturnValue();
      expect(command.testShouldHideAccountInfo()).toBe(true);
    });

    it("should return true when ABLY_API_KEY environment variable is set", function () {
      process.env.ABLY_API_KEY = "app-id.key:secret";
      expect(command.testShouldHideAccountInfo()).toBe(true);
    });

    it("should return true when ABLY_TOKEN environment variable is set", function () {
      process.env.ABLY_TOKEN = "some-token";
      expect(command.testShouldHideAccountInfo()).toBe(true);
      delete process.env.ABLY_TOKEN;
    });

    it("should return true when ABLY_ACCESS_TOKEN environment variable is set", function () {
      process.env.ABLY_ACCESS_TOKEN = "some-access-token";
      expect(command.testShouldHideAccountInfo()).toBe(true);
    });

    it("should return false when account is configured and no auth overrides", function () {
      expect(command.testShouldHideAccountInfo()).toBe(false);
    });
  });

  describe("displayAuthInfo", function () {
    let shouldHideAccountInfoStub: ReturnType<typeof vi.fn>;

    beforeEach(function () {
      // Stub shouldHideAccountInfo
      shouldHideAccountInfoStub = vi.spyOn(
        command as unknown as { shouldHideAccountInfo: () => boolean },
        "shouldHideAccountInfo",
      );

      // Set up stubs for app info (already stubbed via configManagerStub in parent beforeEach)
      configManagerStub.getCurrentAppId.mockReturnValue("test-app-id");
      configManagerStub.getAppName.mockReturnValue("Test App");
      configManagerStub.getApiKey.mockReturnValue("test-app-id.key:secret");
      configManagerStub.getKeyName.mockReturnValue("Test Key");
    });

    it("should not include account info when shouldHideAccountInfo returns true", async function () {
      // Setup
      shouldHideAccountInfoStub.mockReturnValue(true);

      // Execute
      await command.testDisplayAuthInfo({});

      // Verify that the log output doesn't contain account info
      expect(logStub).toHaveBeenCalled();
      const outputCalls = logStub.mock.calls.map((call) => call[0]);
      const outputWithUsingPrefix = outputCalls.find(
        (output) => typeof output === "string" && output.includes("Using:"),
      );
      expect(outputWithUsingPrefix).not.toContain("Account=");
      expect(outputWithUsingPrefix).toContain("App=");
    });

    it("should include account info when shouldHideAccountInfo returns false", async function () {
      // Setup
      shouldHideAccountInfoStub.mockReturnValue(false);

      // Execute
      await command.testDisplayAuthInfo({});

      // Verify that the log output contains account info
      expect(logStub).toHaveBeenCalled();
      const outputCalls = logStub.mock.calls.map((call) => call[0]);
      const outputWithUsingPrefix = outputCalls.find(
        (output) => typeof output === "string" && output.includes("Using:"),
      );
      expect(outputWithUsingPrefix).toContain("Account=");
    });

    describe("endpoint display", function () {
      beforeEach(function () {
        shouldHideAccountInfoStub.mockReturnValue(false);
        delete process.env.ABLY_ENDPOINT;
        delete process.env.ABLY_URL;
        delete process.env.ABLY_CONTROL_HOST;
      });

      afterEach(function () {
        delete process.env.ABLY_ENDPOINT;
        delete process.env.ABLY_URL;
        delete process.env.ABLY_CONTROL_HOST;
      });

      it("shows the profile's own endpoint as a URL", async function () {
        // Running against a local server must never look identical to running
        // against production, so the profile's routing is always stated.
        configManagerStub.getDataPlane.mockReturnValue({
          endpoint: "localhost",
          port: 8081,
          tls: false,
        });

        expect(await usingLine()).toContain("Endpoint=http://localhost:8081");
      });

      it("omits the endpoint for a managed account on Ably's own endpoints", async function () {
        configManagerStub.getDataPlane.mockReturnValue();

        expect(await usingLine()).not.toContain("Endpoint=");
      });

      it("shows the endpoint when ABLY_ENDPOINT redirects a managed account", async function () {
        process.env.ABLY_ENDPOINT = "other.example.com";
        configManagerStub.getDataPlane.mockReturnValue();

        expect(await usingLine()).toContain(
          "Endpoint=https://other.example.com",
        );
      });

      it("shows the endpoint when ABLY_ENDPOINT redirects away from the profile", async function () {
        process.env.ABLY_ENDPOINT = "other.example.com";
        configManagerStub.getDataPlane.mockReturnValue({
          endpoint: "localhost",
          port: 8081,
          tls: false,
        });

        // The profile's port and TLS don't carry over to another server, so
        // traffic (and the displayed URL) uses the SDK's defaults.
        expect(await usingLine()).toContain(
          "Endpoint=https://other.example.com",
        );
        expect(await usingLine()).not.toContain(":8081");
      });

      it("shows the endpoint from --url", async function () {
        configManagerStub.getDataPlane.mockReturnValue();

        expect(
          await usingLine(true, { url: "http://localhost:9000" }),
        ).toContain("Endpoint=http://localhost:9000");
      });

      it("shows the stored control URL on control plane commands", async function () {
        command.controlApiCommand = true;
        configManagerStub.getControlUrl.mockReturnValue(
          "http://localhost:8082",
        );

        expect(await usingLine(false)).toContain(
          "Endpoint=http://localhost:8082",
        );
      });

      it("shows ABLY_CONTROL_HOST as a URL on control plane commands", async function () {
        command.controlApiCommand = true;
        process.env.ABLY_CONTROL_HOST = "control.example.com";

        expect(await usingLine(false)).toContain(
          "Endpoint=https://control.example.com",
        );
      });

      it("omits the endpoint on control plane commands with no override", async function () {
        command.controlApiCommand = true;

        expect(await usingLine(false)).not.toContain("Endpoint=");
      });

      it("names the control plane, not the data plane, for control commands that show app info", async function () {
        // `apps list` reports app and key context but talks to a control plane.
        command.controlApiCommand = true;
        configManagerStub.getControlUrl.mockReturnValue(
          "http://localhost:8082",
        );
        configManagerStub.getDataPlane.mockReturnValue({
          endpoint: "localhost",
          port: 8081,
          tls: false,
        });

        const banner = await usingLine();

        expect(banner).toContain("Endpoint=http://localhost:8082");
        expect(banner).not.toContain("8081");
        expect(banner).toContain("App=");
      });
    });

    it("should not display anything when there are no parts to show", async function () {
      // Setup - hide account and don't show app info
      shouldHideAccountInfoStub.mockReturnValue(true);

      // Execute - setting showAppInfo to false means no app info is included
      await command.testDisplayAuthInfo({}, false);

      // Verify that nothing was logged
      expect(logStub).not.toHaveBeenCalled();
    });

    it("should display app and auth info when ABLY_TOKEN env var is set", async function () {
      // Setup
      shouldHideAccountInfoStub.mockReturnValue(true);
      process.env.ABLY_TOKEN = "test-token-value";

      // Execute
      await command.testDisplayAuthInfo({});

      // Cleanup
      delete process.env.ABLY_TOKEN;

      // Verify output includes token info but not account info
      expect(logStub).toHaveBeenCalled();
      const outputCalls = logStub.mock.calls.map((call) => call[0]);
      const outputWithUsingPrefix = outputCalls.find(
        (output) => typeof output === "string" && output.includes("Using:"),
      );
      expect(outputWithUsingPrefix).not.toContain("Account=");
      expect(outputWithUsingPrefix).toContain("App=");
      // The token is shown in a special format that may include ANSI color codes
      expect(outputWithUsingPrefix).toContain("Token");
    });

    it("should display app and key info when API key is provided", async function () {
      // Setup
      shouldHideAccountInfoStub.mockReturnValue(true);

      // Execute with API key
      await command.testDisplayAuthInfo({
        "api-key": "test-app-id.key:secret",
      });

      // Verify output includes key info but not account info
      expect(logStub).toHaveBeenCalled();
      const outputCalls = logStub.mock.calls.map((call) => call[0]);
      const outputWithUsingPrefix = outputCalls.find(
        (output) => typeof output === "string" && output.includes("Using:"),
      );
      expect(outputWithUsingPrefix).not.toContain("Account=");
      expect(outputWithUsingPrefix).toContain("App=");
      expect(outputWithUsingPrefix).toContain("Key=");
    });

    it("uses the stored account controlHost when fetching a missing app name", async function () {
      const customHost = "review-abc.herokuapp.com";
      const appId = "review-app-id";
      const accountId = "review-account-id";

      shouldHideAccountInfoStub.mockReturnValue(false);
      configManagerStub.getCurrentAccount.mockReturnValue({
        accountId,
        accountName: "Review Account",
        controlHost: customHost,
      });
      configManagerStub.getCurrentAppId.mockReturnValue(appId);
      // Reset the parent beforeEach's "Test App" defaults so we exercise the
      // missing-app-name branch (where ControlApi is consulted).
      configManagerStub.getAppName.mockReset();
      configManagerStub.getApiKey.mockReset();
      configManagerStub.getAppConfig.mockReset();
      configManagerStub.getAccessToken.mockReturnValue("review-access-token");

      const reviewScope = nock(`https://${customHost}`)
        .get("/api/v1/me")
        .reply(200, {
          account: { id: accountId, name: "Review Account" },
          user: { email: "review@example.com" },
        })
        .get(`/api/v1/accounts/${accountId}/apps`)
        .reply(200, [{ id: appId, name: "Review App", accountId }]);

      // Fail loud if anything reaches the production control plane.
      const productionTrap = nock("https://control.ably.net")
        .get(/.*/)
        .reply(404);

      try {
        await command.testDisplayAuthInfo({});

        const banner = logStub.mock.calls
          .map((call) => call[0])
          .find(
            (output) => typeof output === "string" && output.includes("Using:"),
          ) as string | undefined;

        expect(reviewScope.isDone()).toBe(true);
        expect(productionTrap.isDone()).toBe(false);
        expect(banner).toBeDefined();
        expect(banner).toContain("Review App");
        expect(banner).not.toContain("Unknown App");
        expect(configManagerStub.storeAppInfo).toHaveBeenCalledWith(appId, {
          appName: "Review App",
        });
      } finally {
        nock.cleanAll();
      }
    });

    describe("unresolved app name", function () {
      beforeEach(function () {
        shouldHideAccountInfoStub.mockReturnValue(false);
        configManagerStub.getCurrentAppId.mockReturnValue("3p4xqQ");
        configManagerStub.getAppName.mockReturnValue();
        configManagerStub.getApiKey.mockReturnValue("3p4xqQ.keyid:secret");
      });

      it("shows the bare app ID rather than inventing a name", async function () {
        // A local server account with no control plane has nowhere to look the
        // name up. The ID is known, so pairing it with a placeholder would be
        // stating something false.
        configManagerStub.getAuthMethod.mockReturnValue("apiKey");
        configManagerStub.getControlUrl.mockReturnValue();

        const banner = await usingLine();

        expect(banner).toContain("App=3p4xqQ");
        expect(banner).not.toContain("Unknown App");
        expect(banner).not.toContain("(3p4xqQ)");
      });

      it("pairs name and ID once the name is known", async function () {
        configManagerStub.getAppName.mockReturnValue("My App");

        const banner = await usingLine();

        expect(banner).toContain("App=My App");
        expect(banner).toContain("(3p4xqQ)");
      });
    });
  });

  describe("showAuthInfoIfNeeded", function () {
    let displayDataPlaneInfoStub: ReturnType<typeof vi.fn>;
    let displayControlPlaneInfoStub: ReturnType<typeof vi.fn>;
    let shouldShowAuthInfoStub: ReturnType<typeof vi.fn>;
    let shouldOutputJsonStub: ReturnType<typeof vi.fn>;
    let shouldSuppressOutputStub: ReturnType<typeof vi.fn>;

    beforeEach(function () {
      // Create stubs
      displayDataPlaneInfoStub = vi.spyOn(
        command as unknown as {
          displayDataPlaneInfo: (flags: BaseFlags) => Promise<void>;
        },
        "displayDataPlaneInfo",
      );
      displayControlPlaneInfoStub = vi.spyOn(
        command as unknown as {
          displayControlPlaneInfo: (flags: BaseFlags) => Promise<void>;
        },
        "displayControlPlaneInfo",
      );
      shouldShowAuthInfoStub = vi.spyOn(
        command as unknown as { shouldShowAuthInfo: () => boolean },
        "shouldShowAuthInfo",
      );
      shouldOutputJsonStub = vi.spyOn(
        command as unknown as {
          shouldOutputJson: (flags: BaseFlags) => boolean;
        },
        "shouldOutputJson",
      );
      shouldSuppressOutputStub = vi.spyOn(
        command as unknown as {
          shouldSuppressOutput: (flags: BaseFlags) => boolean;
        },
        "shouldSuppressOutput",
      );

      // Default behavior - will be overridden in specific tests
      shouldShowAuthInfoStub.mockReturnValue(true);
      shouldOutputJsonStub.mockReturnValue(false);
      shouldSuppressOutputStub.mockReturnValue(false);

      // Default to non-web CLI mode
      (command as unknown as { isWebCliMode: boolean }).isWebCliMode = false;
    });

    it("should skip display when shouldShowAuthInfo returns false", async function () {
      shouldShowAuthInfoStub.mockReturnValue(false);

      await command.testShowAuthInfoIfNeeded({});

      expect(debugStub).toHaveBeenCalledOnce();
      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should skip display when quiet flag is true", async function () {
      await command.testShowAuthInfoIfNeeded({ quiet: true });

      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should skip display when in JSON output mode", async function () {
      shouldOutputJsonStub.mockReturnValue(true);

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should skip display when token-only flag is true", async function () {
      await command.testShowAuthInfoIfNeeded({ "token-only": true });

      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should skip display when shouldSuppressOutput returns true", async function () {
      shouldSuppressOutputStub.mockReturnValue(true);

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    // Note: The logic for skipping display when API key or token is explicitly provided
    // has been moved to createAblyClientInternal to properly differentiate between
    // user-provided and configured credentials. These tests now verify that
    // showAuthInfoIfNeeded itself doesn't filter based on these flags.

    it("should skip display in Web CLI mode", async function () {
      (command as unknown as { isWebCliMode: boolean }).isWebCliMode = true;

      await command.testShowAuthInfoIfNeeded({});

      expect(debugStub).toHaveBeenCalledOnce();
      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should call displayDataPlaneInfo for apps: commands", async function () {
      Object.defineProperty(command, "id", { value: "apps:list" });

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).toHaveBeenCalledOnce();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should call displayDataPlaneInfo for channels: commands", async function () {
      Object.defineProperty(command, "id", { value: "channels:publish" });

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).toHaveBeenCalledOnce();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should call displayDataPlaneInfo for auth: commands", async function () {
      Object.defineProperty(command, "id", { value: "auth:issue-ably-token" });

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).toHaveBeenCalledOnce();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should call displayDataPlaneInfo for rooms: commands", async function () {
      Object.defineProperty(command, "id", { value: "rooms:list" });

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).toHaveBeenCalledOnce();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should call displayControlPlaneInfo for accounts: commands", async function () {
      Object.defineProperty(command, "id", { value: "accounts:list" });

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).toHaveBeenCalledOnce();
    });

    it("should call displayControlPlaneInfo for integrations: commands", async function () {
      Object.defineProperty(command, "id", { value: "integrations:list" });

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).toHaveBeenCalledOnce();
    });

    it("should not call any display method for other commands", async function () {
      Object.defineProperty(command, "id", { value: "help" });

      await command.testShowAuthInfoIfNeeded({});

      expect(displayDataPlaneInfoStub).not.toHaveBeenCalled();
      expect(displayControlPlaneInfoStub).not.toHaveBeenCalled();
    });

    it("should pass flags to display methods", async function () {
      Object.defineProperty(command, "id", { value: "apps:list" });
      const flags = { app: "test-app", verbose: true };

      await command.testShowAuthInfoIfNeeded(flags);

      expect(displayDataPlaneInfoStub).toHaveBeenCalledWith(flags);
    });
  });
});
