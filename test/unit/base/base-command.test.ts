import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
  MockInstance,
} from "vitest";
import fs from "node:fs";
import { AblyBaseCommand } from "../../../src/base-command.js";
import {
  ConfigManager,
  TomlConfigManager,
} from "../../../src/services/config-manager.js";
import { InteractiveHelper } from "../../../src/services/interactive-helper.js";
import { BaseFlags } from "../../../src/types/cli.js";
import { Command, Config } from "@oclif/core";
import type * as Ably from "@ably/pubsub-server";
import {
  getMockAblyRealtime,
  resetMockAblyRealtime,
} from "../../helpers/mock-ably-realtime.js";

// Create a testable implementation of the abstract AblyBaseCommand
class TestCommand extends AblyBaseCommand {
  // Expose protected methods for testing
  public testCheckWebCliRestrictions(): void {
    this.checkWebCliRestrictions();
  }

  public testIsAllowedInWebCliMode(command?: string): boolean {
    return this.isAllowedInWebCliMode(command);
  }

  public testShouldOutputJson(flags: BaseFlags): boolean {
    return this.shouldOutputJson(flags);
  }

  public testParseApiKey(apiKey: string) {
    return this.parseApiKey(apiKey);
  }

  public testEnsureAppAndKey(
    flags: BaseFlags,
  ): Promise<{ apiKey: string; appId: string } | null> {
    return this.ensureAppAndKey(flags);
  }

  // Make protected properties accessible for testing
  public get testConfigManager(): ConfigManager {
    return this.configManager;
  }

  public set testConfigManager(value: ConfigManager) {
    this.configManager = value;
  }

  public get testInteractiveHelper(): InteractiveHelper {
    return this.interactiveHelper;
  }

  public set testInteractiveHelper(value: InteractiveHelper) {
    this.interactiveHelper = value;
  }

  public get testIsWebCliMode(): boolean {
    return this.isWebCliMode;
  }

  public set testIsWebCliMode(value: boolean) {
    this.isWebCliMode = value;
  }

  public testIsAnonymousWebMode(): boolean {
    return this.isAnonymousWebMode();
  }

  public testMatchesCommandPattern(
    commandId: string,
    pattern: string,
  ): boolean {
    return this.matchesCommandPattern(commandId, pattern);
  }

  public testIsRestrictedInAnonymousMode(commandId: string): boolean {
    return this.isRestrictedInAnonymousMode(commandId);
  }

  public testGetClientOptions(flags: BaseFlags): Record<string, unknown> {
    return this.getClientOptions(flags);
  }

  public testWaitForRealtimeConnection(
    client: Ably.PubSubRealtimeClient,
    options: {
      clientOptions?: Ably.ClientOptions;
      connectTimeout?: number;
    } = {},
  ): Promise<Ably.PubSubRealtimeClient> {
    return this.waitForRealtimeConnection(
      client,
      { "connect-timeout": options.connectTimeout },
      { clientOptions: options.clientOptions },
    );
  }

  // Capture warnings rather than writing them to stderr
  public warnings: string[] = [];

  protected override logWarning(message: string): void {
    this.warnings.push(message);
  }

  async run(): Promise<void> {
    // Empty implementation
  }
}

type MockConfigManager = ConfigManager & {
  getCurrentAppId: ReturnType<typeof vi.fn>;
  getApiKey: ReturnType<typeof vi.fn>;
  getAccessToken: ReturnType<typeof vi.fn>;
  getEndpoint: ReturnType<typeof vi.fn>;
  getDataPlane: ReturnType<typeof vi.fn>;
  selectKey: ReturnType<typeof vi.fn>;
  selectApp: ReturnType<typeof vi.fn>;
  setCurrentApp: ReturnType<typeof vi.fn>;
  storeAppInfo: ReturnType<typeof vi.fn>;
  storeAppKey: ReturnType<typeof vi.fn>;
};

type MockInteractiveHelper = InteractiveHelper & {
  getApiKey: ReturnType<typeof vi.fn>;
  selectKey: ReturnType<typeof vi.fn>;
  selectApp: ReturnType<typeof vi.fn>;
};

describe("AblyBaseCommand", function () {
  let command: TestCommand;
  let configManagerStub: MockConfigManager;
  let interactiveHelperStub: MockInteractiveHelper;
  let _fsExistsStub: MockInstance<typeof fs.existsSync>;
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(function () {
    // Store original env vars to restore after tests
    originalEnv = { ...process.env };

    // Reset env before each test
    process.env = { ...originalEnv };

    // Stub fs.existsSync to prevent file system operations
    _fsExistsStub = vi.spyOn(fs, "existsSync").mockReturnValue(true);

    // Also stub fs.readFileSync to prevent actual file access
    vi.spyOn(fs, "readFileSync").mockReturnValue("");

    // Create stubs for dependencies
    configManagerStub = {
      getCurrentAppId: vi.fn(),
      getApiKey: vi.fn(),
      getAccessToken: vi.fn(),
      getEndpoint: vi.fn(),
      getDataPlane: vi.fn(),
      selectKey: vi.fn(),
      selectApp: vi.fn(),
      setCurrentApp: vi.fn(),
      storeAppInfo: vi.fn(),
      storeAppKey: vi.fn(),
      getClientId: vi.fn(),
      getDefaultClientId: vi.fn().mockReturnValue("ably-cli-default"),
    } as MockConfigManager;

    // Instead of stubbing loadConfig which is private, we'll stub methods that might access the file system
    vi.spyOn(
      TomlConfigManager.prototype as unknown as Record<string, unknown>,
      "ensureConfigDirExists",
    ).mockImplementation(() => {});
    vi.spyOn(
      TomlConfigManager.prototype as unknown as Record<string, unknown>,
      "saveConfig",
    ).mockImplementation(() => {});

    // Note: createStubInstance doesn't need sandbox explicitly.
    interactiveHelperStub = {
      getApiKey: vi.fn(),
      selectKey: vi.fn(),
      selectApp: vi.fn(),
    } as MockInteractiveHelper;

    // Mock a minimal config
    const mockConfig = {
      root: "",
      // Mock other properties as needed
    } as unknown as Config;

    command = new TestCommand([], mockConfig);

    // Replace the command's dependencies with our stubs
    command.testConfigManager = configManagerStub;
    command.testInteractiveHelper = interactiveHelperStub;
  });

  afterEach(function () {
    // Restore original env
    process.env = originalEnv;
    vi.restoreAllMocks();
  });

  describe("checkWebCliRestrictions", function () {
    it("should not throw error when not in web CLI mode", function () {
      command.testIsWebCliMode = false;
      expect(() => command.testCheckWebCliRestrictions()).not.toThrow();
    });

    it("should throw error when in authenticated web CLI mode and command is restricted", function () {
      command.testIsWebCliMode = true;
      process.env.ABLY_ANONYMOUS_USER_MODE = "false";
      // Mock command ID to be a restricted command
      Object.defineProperty(command, "id", {
        value: "accounts:login",
        configurable: true,
      });

      expect(() => command.testCheckWebCliRestrictions()).toThrow(
        /already logged in/,
      );
    });

    it("should not throw error when in authenticated web CLI mode but command is allowed", function () {
      command.testIsWebCliMode = true;
      process.env.ABLY_ANONYMOUS_USER_MODE = "false";
      // Mock command ID to be an allowed command
      Object.defineProperty(command, "id", {
        value: "channels:publish",
        configurable: true,
      });

      expect(() => command.testCheckWebCliRestrictions()).not.toThrow();
    });

    it("should throw error for anonymous-restricted commands in anonymous mode", function () {
      command.testIsWebCliMode = true;
      process.env.ABLY_ANONYMOUS_USER_MODE = "true";

      // Test various anonymous-restricted commands
      const testCases = [
        {
          id: "accounts:current",
          expectedError:
            /Account management commands are only available when logged in/,
        },
        {
          id: "apps:list",
          expectedError:
            /App management commands are only available when logged in/,
        },
        {
          id: "auth:keys:list",
          expectedError: /API key management requires you to be logged in/,
        },
        {
          id: "auth:revoke-token",
          expectedError: /Token revocation requires you to be logged in/,
        },
        {
          id: "channels:list",
          expectedError: /not available in anonymous mode for privacy reasons/,
        },
        {
          id: "bench:channel",
          expectedError:
            /Benchmarking commands are only available when logged in/,
        },
        {
          id: "integrations:list",
          expectedError: /Integration management requires you to be logged in/,
        },
        {
          id: "queues:list",
          expectedError: /Queue management requires you to be logged in/,
        },
        {
          id: "stats:account",
          expectedError: /Stats commands are only available when logged in/,
        },
        {
          id: "stats:app",
          expectedError: /Stats commands are only available when logged in/,
        },
        {
          id: "logs:tail",
          expectedError: /not available in anonymous mode for privacy reasons/,
        },
      ];

      testCases.forEach(({ id, expectedError }) => {
        Object.defineProperty(command, "id", { value: id, configurable: true });
        expect(() => command.testCheckWebCliRestrictions()).toThrow(
          expectedError,
        );
      });
    });

    it("should allow non-restricted commands in anonymous mode", function () {
      command.testIsWebCliMode = true;
      process.env.ABLY_ANONYMOUS_USER_MODE = "true";

      // Test commands that should be allowed
      const allowedCommands = [
        "channels:publish",
        "rooms:get",
        "spaces:get",
        "help",
      ];

      allowedCommands.forEach((id) => {
        Object.defineProperty(command, "id", { value: id, configurable: true });
        expect(() => command.testCheckWebCliRestrictions()).not.toThrow();
      });
    });

    it("should throw error for base restricted commands in anonymous mode", function () {
      command.testIsWebCliMode = true;
      process.env.ABLY_ANONYMOUS_USER_MODE = "true";

      // Test base restricted commands with their specific error messages
      // Note: accounts:login is caught by the anonymous restrictions first since it starts with "accounts"
      const testCases = [
        {
          id: "accounts:login",
          expectedError:
            /Account management commands are only available when logged in/,
        },
        {
          id: "config",
          expectedError:
            /Local configuration is not supported in the web CLI\. Please install the CLI locally/,
        },
        {
          id: "config:set",
          expectedError:
            /Local configuration is not supported in the web CLI\. Please install the CLI locally/,
        },
        {
          id: "accounts:current",
          expectedError:
            /Account management commands are only available when logged in/,
        },
        {
          id: "accounts:switch",
          expectedError:
            /Account management commands are only available when logged in/,
        },
        {
          id: "apps:switch",
          expectedError:
            /App management commands are only available when logged in/,
        },
        {
          id: "apps:delete",
          expectedError:
            /App management commands are only available when logged in/,
        },
        {
          id: "auth:keys:switch",
          expectedError: /API key management requires you to be logged in/,
        },
      ];

      testCases.forEach(({ id, expectedError }) => {
        Object.defineProperty(command, "id", { value: id, configurable: true });
        expect(() => command.testCheckWebCliRestrictions()).toThrow(
          expectedError,
        );
      });
    });

    it("should allow auth:keys commands when authenticated in web CLI mode", function () {
      command.testIsWebCliMode = true;
      process.env.ABLY_ANONYMOUS_USER_MODE = "false"; // Authenticated

      // These should be allowed when authenticated
      const allowedCommands = [
        "auth:keys:list",
        "auth:keys:create",
        "auth:keys:revoke",
      ];

      allowedCommands.forEach((id) => {
        Object.defineProperty(command, "id", { value: id, configurable: true });
        expect(() => command.testCheckWebCliRestrictions()).not.toThrow();
      });
    });
  });

  describe("isAllowedInWebCliMode", function () {
    it("should return true when not in web CLI mode", function () {
      command.testIsWebCliMode = false;
      expect(command.testIsAllowedInWebCliMode()).toBe(true);
    });

    it("should return false for restricted commands", function () {
      command.testIsWebCliMode = true;
      expect(command.testIsAllowedInWebCliMode("accounts:login")).toBe(false);
      expect(command.testIsAllowedInWebCliMode("accounts:logout")).toBe(false);
      expect(command.testIsAllowedInWebCliMode("config")).toBe(false);
      expect(command.testIsAllowedInWebCliMode("config:set")).toBe(false);
    });

    it("should return true for allowed commands", function () {
      command.testIsWebCliMode = true;
      expect(command.testIsAllowedInWebCliMode("help")).toBe(true);
      expect(command.testIsAllowedInWebCliMode("channels:publish")).toBe(true);
    });
  });

  describe("terminal output sanitising", function () {
    it("log() keeps colours but drops other escape sequences", function () {
      const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
      const cmd = new TestCommand([], { root: "/cli" } as unknown as Config);

      cmd.log(
        "\u001B[36mcyan\u001B[39m \u001B[2J\u001B]0;title\u0007%s",
        "done\r",
      );

      expect(consoleLog).toHaveBeenCalledWith("\u001B[36mcyan\u001B[39m done");
    });

    it("catch() escapes the message of an error that bypassed fail()", async function () {
      const error = new Error("channel \u001B[2J\u001B]0;title\u0007");
      const catchError = (
        command as unknown as { catch(err: Error): Promise<unknown> }
      ).catch.bind(command);

      await expect(catchError(error)).rejects.toBe(error);
      expect(error.message).toBe(
        String.raw`channel \u001b[2J\u001b]0;title\u0007`,
      );
    });

    it("catch() also sanitises the stack, which DEBUG output prints", async function () {
      const error = new Error("channel \u001B]0;title\u0007");
      const catchError = (
        command as unknown as { catch(err: Error): Promise<unknown> }
      ).catch.bind(command);

      await expect(catchError(error)).rejects.toBe(error);
      expect(error.stack).not.toContain("\u001B");
      expect(error.stack).toContain(String.raw`\u001b]0;title\u0007`);
    });

    it("catch() keeps colours in oclif errors but strips other sequences", async function () {
      const error = Object.assign(
        new Error("\u001B[31mfailed\u001B[39m \u001B[2J"),
        { oclif: { exit: 1 } },
      );
      const catchError = (
        command as unknown as { catch(err: Error): Promise<unknown> }
      ).catch.bind(command);

      await expect(catchError(error)).rejects.toBe(error);
      expect(error.message).toBe("\u001B[31mfailed\u001B[39m ");
    });

    it("logToStderr() drops non-SGR escape sequences", function () {
      const superLogToStderr = vi
        .spyOn(Command.prototype, "logToStderr")
        .mockImplementation(() => {});

      command.logToStderr("warn \u001B]8;;https://evil.example\u001B\\link");

      expect(superLogToStderr).toHaveBeenCalledWith("warn link");
    });
  });

  describe("shouldOutputJson", function () {
    it("should return true when json flag is true", function () {
      const flags: BaseFlags = { json: true };
      expect(command.testShouldOutputJson(flags)).toBe(true);
    });

    it("should return true when pretty-json flag is true", function () {
      const flags: BaseFlags = { "pretty-json": true };
      expect(command.testShouldOutputJson(flags)).toBe(true);
    });

    it("should return true when format is json", function () {
      const flags: BaseFlags = { format: "json" };
      expect(command.testShouldOutputJson(flags)).toBe(true);
    });

    it("should return false when no json flags are present", function () {
      const flags: BaseFlags = {};
      expect(command.testShouldOutputJson(flags)).toBe(false);
    });
  });

  describe("parseApiKey", function () {
    it("should correctly parse a valid API key", function () {
      const validKey = "appId.keyId:keySecret";
      const result = command.testParseApiKey(validKey);

      expect(result).not.toBeNull();
      expect(result?.appId).toBe("appId");
      expect(result?.keyId).toBe("keyId");
      expect(result?.keySecret).toBe("keySecret");
    });

    it("should return null for an API key without colon", function () {
      const invalidKey = "appId.keyId";
      const result = command.testParseApiKey(invalidKey);

      expect(result).toBeNull();
    });

    it("should return null for an API key without period", function () {
      const invalidKey = "appIdkeyId:keySecret";
      const result = command.testParseApiKey(invalidKey);

      expect(result).toBeNull();
    });

    it("should return null for an empty API key", function () {
      expect(command.testParseApiKey("")).toBeNull();
    });
  });

  describe("Anonymous Web Mode", function () {
    let originalWebCliMode: string | undefined;
    let originalRestrictedMode: string | undefined;

    beforeEach(function () {
      originalWebCliMode = process.env.ABLY_WEB_CLI_MODE;
      originalRestrictedMode = process.env.ABLY_ANONYMOUS_USER_MODE;
    });

    afterEach(function () {
      if (originalWebCliMode === undefined) {
        delete process.env.ABLY_WEB_CLI_MODE;
      } else {
        process.env.ABLY_WEB_CLI_MODE = originalWebCliMode;
      }

      if (originalRestrictedMode === undefined) {
        delete process.env.ABLY_ANONYMOUS_USER_MODE;
      } else {
        process.env.ABLY_ANONYMOUS_USER_MODE = originalRestrictedMode;
      }
    });

    it("should detect anonymous mode when web CLI mode and ABLY_ANONYMOUS_USER_MODE is true", function () {
      process.env.ABLY_WEB_CLI_MODE = "true";
      process.env.ABLY_ANONYMOUS_USER_MODE = "true";

      const cmd = new TestCommand([], {} as Config);
      cmd.testConfigManager = configManagerStub;
      expect(cmd.testIsAnonymousWebMode()).toBe(true);
    });

    it("should not detect anonymous mode when ABLY_ANONYMOUS_USER_MODE is not set", function () {
      process.env.ABLY_WEB_CLI_MODE = "true";
      delete process.env.ABLY_ANONYMOUS_USER_MODE;

      const cmd = new TestCommand([], {} as Config);
      cmd.testConfigManager = configManagerStub;
      expect(cmd.testIsAnonymousWebMode()).toBe(false);
    });

    it("should not detect anonymous mode when ABLY_ANONYMOUS_USER_MODE is false", function () {
      process.env.ABLY_WEB_CLI_MODE = "true";
      process.env.ABLY_ANONYMOUS_USER_MODE = "false";

      const cmd = new TestCommand([], {} as Config);
      cmd.testConfigManager = configManagerStub;
      expect(cmd.testIsAnonymousWebMode()).toBe(false);
    });

    it("should not detect anonymous mode when not in web CLI mode", function () {
      delete process.env.ABLY_WEB_CLI_MODE;
      process.env.ABLY_ANONYMOUS_USER_MODE = "true";

      const cmd = new TestCommand([], {} as Config);
      cmd.testConfigManager = configManagerStub;
      expect(cmd.testIsAnonymousWebMode()).toBe(false);
    });

    it("should identify commands restricted in anonymous mode", function () {
      const cmd = new TestCommand([], {} as Config);
      cmd.testConfigManager = configManagerStub;

      // Commands with wildcards
      expect(cmd.testIsRestrictedInAnonymousMode("accounts")).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("accounts:list")).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("apps:create")).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("auth:keys:list")).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("bench:channel")).toBe(true);
      expect(
        cmd.testIsRestrictedInAnonymousMode("integrations:rules:create"),
      ).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("queues:publish")).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("logs:tail")).toBe(true);

      // Specific commands
      expect(cmd.testIsRestrictedInAnonymousMode("channels:list")).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("rooms:list")).toBe(true);
      expect(cmd.testIsRestrictedInAnonymousMode("auth:revoke-token")).toBe(
        true,
      );

      // Commands that should be allowed
      expect(cmd.testIsRestrictedInAnonymousMode("channels:publish")).toBe(
        false,
      );
      expect(cmd.testIsRestrictedInAnonymousMode("rooms:get")).toBe(false);
    });

    it("should match command patterns correctly", function () {
      const cmd = new TestCommand([], {} as Config);
      cmd.testConfigManager = configManagerStub;

      // Wildcard patterns
      expect(cmd.testMatchesCommandPattern("accounts", "accounts*")).toBe(true);
      expect(cmd.testMatchesCommandPattern("accounts:list", "accounts*")).toBe(
        true,
      );
      expect(
        cmd.testMatchesCommandPattern("accountsettings", "accounts*"),
      ).toBe(true);

      // Exact matches
      expect(
        cmd.testMatchesCommandPattern("channels:list", "channels:list"),
      ).toBe(true);
      expect(
        cmd.testMatchesCommandPattern("channels:list", "channels:lis"),
      ).toBe(false);

      // Non-matches
      expect(
        cmd.testMatchesCommandPattern("channels:publish", "channels:list"),
      ).toBe(false);
      expect(cmd.testMatchesCommandPattern("account", "accounts*")).toBe(false);
    });
  });

  describe("ensureAppAndKey", function () {
    it("should use app and key from flags and config if available", async function () {
      const flags: BaseFlags = {
        app: "testAppId",
      };

      // Configure config manager to return the API key for the given app
      configManagerStub.getApiKey.mockReturnValue("testApiKey");

      const result = await command.testEnsureAppAndKey(flags);

      expect(result).not.toBeNull();
      expect(result?.appId).toBe("testAppId");
      expect(result?.apiKey).toBe("testApiKey");
      expect(configManagerStub.getApiKey).toHaveBeenCalledWith("testAppId");
    });

    it("should use app and key from config if available", async function () {
      const flags: BaseFlags = {};

      configManagerStub.getCurrentAppId.mockReturnValue("configAppId");
      configManagerStub.getApiKey.mockReturnValue("configApiKey");

      const result = await command.testEnsureAppAndKey(flags);

      expect(result).not.toBeNull();
      expect(result?.appId).toBe("configAppId");
      expect(result?.apiKey).toBe("configApiKey");
      expect(configManagerStub.getApiKey).toHaveBeenCalledWith("configAppId");
    });

    it("should use ABLY_API_KEY environment variable if available", async function () {
      const flags: BaseFlags = {};

      // Reset relevant stubs — no app in config, but getApiKey falls back to env var
      configManagerStub.getCurrentAppId.mockReturnValue();
      configManagerStub.getApiKey.mockReturnValue("envApp.keyId:keySecret");

      // Set environment variable (getApiKey reads this internally)
      process.env.ABLY_API_KEY = "envApp.keyId:keySecret";

      const result = await command.testEnsureAppAndKey(flags);

      // Should extract appId from the key and return without interactive selection
      expect(result).not.toBeNull();
      expect(result?.appId).toBe("envApp");
      expect(result?.apiKey).toBe("envApp.keyId:keySecret");
    });

    it("should handle web CLI mode appropriately", async function () {
      const flags: BaseFlags = {};
      command.testIsWebCliMode = true;
      process.env.ABLY_API_KEY = "webApp.keyId:keySecret";

      const result = await command.testEnsureAppAndKey(flags);

      expect(result).not.toBeNull();
      expect(result?.appId).toBe("webApp");
      expect(result?.apiKey).toBe("webApp.keyId:keySecret");
    });

    it("should return null if no authentication is available", async function () {
      const flags: BaseFlags = {};

      // Reset all required stubs to return empty values
      configManagerStub.getCurrentAppId.mockReturnValue("");
      configManagerStub.getApiKey.mockReturnValue("");
      configManagerStub.getAccessToken.mockReturnValue("");

      // Make sure environment variable is not set
      delete process.env.ABLY_API_KEY;

      const result = await command.testEnsureAppAndKey(flags);

      expect(result).toBeNull();
    });
  });

  describe("endpoint handling", function () {
    it("should set endpoint in client options when ABLY_ENDPOINT env var is provided", function () {
      process.env.ABLY_ENDPOINT = "custom-endpoint.example.com";
      process.env.ABLY_API_KEY = "test-key:secret";

      const flags: BaseFlags = {};

      const clientOptions = command.testGetClientOptions(flags);

      expect(clientOptions.endpoint).toBe("custom-endpoint.example.com");

      delete process.env.ABLY_ENDPOINT;
      delete process.env.ABLY_API_KEY;
    });

    it("should not set endpoint when env var is not provided", function () {
      delete process.env.ABLY_ENDPOINT;
      process.env.ABLY_API_KEY = "test-key:secret";

      const flags: BaseFlags = {};

      const clientOptions = command.testGetClientOptions(flags);

      expect(clientOptions.endpoint).toBeUndefined();

      delete process.env.ABLY_API_KEY;
    });

    it("should set endpoint from ABLY_ENDPOINT env var alongside other options", function () {
      process.env.ABLY_ENDPOINT = "custom-endpoint.example.com";
      process.env.ABLY_API_KEY = "test-key:secret";

      const flags: BaseFlags = {};

      const clientOptions = command.testGetClientOptions(flags);

      expect(clientOptions.endpoint).toBe("custom-endpoint.example.com");
      expect(clientOptions.key).toBe("test-key:secret");

      delete process.env.ABLY_ENDPOINT;
      delete process.env.ABLY_API_KEY;
    });
  });

  describe("waitForRealtimeConnection", function () {
    let mock: ReturnType<typeof getMockAblyRealtime>;
    let client: Ably.PubSubRealtimeClient;

    // Move the mock connection to a state, notifying listeners once (the
    // mock's own state setter also emits a "stateChange" event, which a
    // catch-all listener would see as a second change).
    const emitState = (current: string, reason?: unknown) => {
      mock.connection.errorReason = reason ?? null;
      mock.connection._emit({
        current,
        previous: "connecting",
        reason,
      } as unknown as Parameters<typeof mock.connection._emit>[0]);
    };

    beforeEach(function () {
      resetMockAblyRealtime();
      mock = getMockAblyRealtime();
      mock.connection._setState("connecting");
      client = mock as unknown as Ably.PubSubRealtimeClient;
    });

    it("resolves at once for a connected client", async function () {
      mock.connection._setState("connected");

      await expect(command.testWaitForRealtimeConnection(client)).resolves.toBe(
        client,
      );
    });

    it("keeps waiting through the SDK's immediate retry after a server error", async function () {
      const wait = command.testWaitForRealtimeConnection(client);

      emitState("disconnected", {
        message: "Service unavailable",
        code: 50_003,
        statusCode: 503,
      });
      emitState("connecting");
      emitState("connected");

      await expect(wait).resolves.toBe(client);
      expect(mock.close).not.toHaveBeenCalled();
      expect(command.warnings).toEqual([
        "Connection disconnected: Service unavailable. Retrying; press Ctrl+C to cancel, or use --connect-timeout to limit the wait.",
      ]);
    });

    it("warns on each disconnected or suspended state without giving up", async function () {
      const wait = command.testWaitForRealtimeConnection(client);
      let settled = false;
      void wait.then(() => (settled = true));

      emitState("disconnected", { message: "Unable to connect" });
      emitState("connecting");
      emitState("disconnected", { message: "Unable to connect" });
      emitState("suspended");
      await Promise.resolve();

      expect(settled).toBe(false);
      expect(command.warnings).toEqual([
        "Connection disconnected: Unable to connect. Retrying; press Ctrl+C to cancel, or use --connect-timeout to limit the wait.",
        "Connection disconnected: Unable to connect. Retrying; press Ctrl+C to cancel, or use --connect-timeout to limit the wait.",
        "Connection suspended. Retrying; press Ctrl+C to cancel, or use --connect-timeout to limit the wait.",
      ]);

      emitState("connected");
      await expect(wait).resolves.toBe(client);
    });

    it("escapes control characters in the server's reason", async function () {
      const wait = command.testWaitForRealtimeConnection(client);

      emitState("disconnected", { message: "bad\u001B[2Jreason" });
      emitState("connected");
      await wait;

      expect(command.warnings[0]).not.toContain("\u001B");
    });

    it("rejects with the SDK's reason when the connection fails", async function () {
      const wait = command.testWaitForRealtimeConnection(client);
      const reason = Object.assign(new Error("Account disabled"), {
        code: 40_300,
        statusCode: 403,
      });

      emitState("failed", reason);

      await expect(wait).rejects.toBe(reason);
    });

    it("rejects with an invalid key message for a key auth failure", async function () {
      const wait = command.testWaitForRealtimeConnection(client, {
        clientOptions: { key: "app.key:secret" },
      });

      emitState(
        "failed",
        Object.assign(new Error("Unauthorized"), {
          code: 40_100,
          statusCode: 401,
        }),
      );

      await expect(wait).rejects.toThrow(/Invalid API key/);
    });

    it("rejects when the connection is closed", async function () {
      const wait = command.testWaitForRealtimeConnection(client);

      emitState("closed");

      await expect(wait).rejects.toThrow("Connection closed");
    });

    describe("with --connect-timeout", function () {
      beforeEach(function () {
        vi.useFakeTimers();
      });

      afterEach(function () {
        vi.useRealTimers();
      });

      it("gives up after the timeout with the SDK's last reason", async function () {
        const wait = command.testWaitForRealtimeConnection(client, {
          connectTimeout: 30,
        });
        const failure = wait.catch((error: unknown) => error);

        emitState("disconnected", {
          message: "Unable to connect (and no more fallback hosts to try)",
          code: 80_003,
          statusCode: 404,
        });
        emitState("connecting");
        await vi.advanceTimersByTimeAsync(30_000);

        expect(await failure).toMatchObject({
          message:
            "Timed out after 30s connecting to Ably: Unable to connect (and no more fallback hosts to try)",
          code: 80_003,
          statusCode: 404,
        });
        expect(mock.close).toHaveBeenCalled();
        expect(command.warnings).toEqual([
          "Connection disconnected: Unable to connect (and no more fallback hosts to try). Retrying until the 30s connect timeout.",
        ]);
      });

      it("gives up after the timeout when the SDK gave no reason yet", async function () {
        const wait = command.testWaitForRealtimeConnection(client, {
          connectTimeout: 5,
        });
        const failure = wait.catch((error: unknown) => error);

        await vi.advanceTimersByTimeAsync(5000);

        expect(await failure).toBeInstanceOf(Error);
        expect(((await failure) as Error).message).toBe(
          "Timed out after 5s connecting to Ably",
        );
      });

      it("doesn't time out once connected", async function () {
        const wait = command.testWaitForRealtimeConnection(client, {
          connectTimeout: 5,
        });

        emitState("connected");
        await vi.advanceTimersByTimeAsync(10_000);

        await expect(wait).resolves.toBe(client);
        expect(mock.close).not.toHaveBeenCalled();
      });
    });
  });

  describe("local server data plane resolution", function () {
    beforeEach(function () {
      delete process.env.ABLY_ENDPOINT;
      process.env.ABLY_API_KEY = "test-key:secret";
    });

    afterEach(function () {
      delete process.env.ABLY_API_KEY;
    });

    it("applies a stored plaintext endpoint, port and tls setting", function () {
      configManagerStub.getDataPlane.mockReturnValue({
        endpoint: "localhost",
        port: 8081,
        tls: false,
      });

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.endpoint).toBe("localhost");
      expect(clientOptions.tls).toBe(false);
      expect(clientOptions.port).toBe(8081);
      // With TLS off the SDK reads `port`, so tlsPort must stay unset.
      expect(clientOptions.tlsPort).toBeUndefined();
    });

    it("routes a stored port to tlsPort when TLS is on", function () {
      configManagerStub.getDataPlane.mockReturnValue({
        endpoint: "server.example.com",
        port: 8443,
        tls: true,
      });

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.tls).toBe(true);
      expect(clientOptions.tlsPort).toBe(8443);
      expect(clientOptions.port).toBeUndefined();
    });

    it("treats an unset tls value as TLS enabled", function () {
      configManagerStub.getDataPlane.mockReturnValue({
        endpoint: "server.example.com",
        port: 8443,
      });

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.tlsPort).toBe(8443);
      expect(clientOptions.port).toBeUndefined();
    });

    it("lets explicit flags override stored values", function () {
      configManagerStub.getDataPlane.mockReturnValue({
        endpoint: "localhost",
        port: 8081,
        tls: false,
      });

      const clientOptions = command.testGetClientOptions({
        port: 9999,
        tls: "true",
        "tls-port": 8443,
      });

      expect(clientOptions.tls).toBe(true);
      expect(clientOptions.port).toBe(9999);
      expect(clientOptions.tlsPort).toBe(8443);
    });

    it("uses the SDK default port and TLS for ABLY_ENDPOINT, not the stored ones", function () {
      process.env.ABLY_ENDPOINT = "other.example.com";
      configManagerStub.getDataPlane.mockReturnValue({
        endpoint: "localhost",
        port: 8081,
        tls: false,
      });

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.endpoint).toBe("other.example.com");
      expect(clientOptions.port).toBeUndefined();
      expect(clientOptions.tlsPort).toBeUndefined();
      expect(clientOptions.tls).toBeUndefined();

      delete process.env.ABLY_ENDPOINT;
    });

    it("applies ABLY_URL as host, port and TLS together", function () {
      process.env.ABLY_URL = "http://localhost:8081";
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.endpoint).toBe("localhost");
      expect(clientOptions.tls).toBe(false);
      expect(clientOptions.port).toBe(8081);
      expect(clientOptions.tlsPort).toBeUndefined();

      delete process.env.ABLY_URL;
    });

    it("accepts a schemeless ABLY_URL for loopback hosts", function () {
      process.env.ABLY_URL = "localhost:8081";
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.endpoint).toBe("localhost");
      expect(clientOptions.tls).toBe(false);
      expect(clientOptions.port).toBe(8081);

      delete process.env.ABLY_URL;
    });

    it("lets ABLY_URL win over ABLY_ENDPOINT and the profile", function () {
      process.env.ABLY_URL = "http://localhost:9091";
      process.env.ABLY_ENDPOINT = "ignored.example.com";
      configManagerStub.getDataPlane.mockReturnValue({
        endpoint: "localhost",
        port: 8081,
        tls: false,
      });

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.endpoint).toBe("localhost");
      expect(clientOptions.port).toBe(9091);

      delete process.env.ABLY_URL;
      delete process.env.ABLY_ENDPOINT;
    });

    it("lets --url win over ABLY_URL", function () {
      process.env.ABLY_URL = "http://localhost:9091";
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({
        url: "http://localhost:7071",
      });

      expect(clientOptions.port).toBe(7071);

      delete process.env.ABLY_URL;
    });

    it("uses the SDK default port and TLS for --endpoint, not the stored ones", function () {
      configManagerStub.getDataPlane.mockReturnValue({
        endpoint: "localhost",
        port: 8081,
        tls: false,
      });

      const clientOptions = command.testGetClientOptions({
        endpoint: "other.example.com",
      });

      expect(clientOptions.endpoint).toBe("other.example.com");
      expect(clientOptions.port).toBeUndefined();
      expect(clientOptions.tlsPort).toBeUndefined();
      expect(clientOptions.tls).toBeUndefined();
    });

    it("lets explicit --port and --tls flags apply on top of --endpoint", function () {
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({
        endpoint: "localhost",
        port: 9999,
        tls: "false",
      });

      expect(clientOptions.endpoint).toBe("localhost");
      expect(clientOptions.port).toBe(9999);
      expect(clientOptions.tls).toBe(false);
    });

    it("lets --endpoint win over ABLY_URL and ABLY_ENDPOINT", function () {
      process.env.ABLY_URL = "http://localhost:9091";
      process.env.ABLY_ENDPOINT = "ignored.example.com";
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({
        endpoint: "ap-southeast-2-a.fallback.main.cluster.ably.net",
      });

      expect(clientOptions.endpoint).toBe(
        "ap-southeast-2-a.fallback.main.cluster.ably.net",
      );
      expect(clientOptions.port).toBeUndefined();
      expect(clientOptions.tls).toBeUndefined();

      delete process.env.ABLY_URL;
      delete process.env.ABLY_ENDPOINT;
    });

    it("lets --url win over --endpoint", function () {
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({
        endpoint: "ignored.example.com",
        url: "http://localhost:7071",
      });

      expect(clientOptions.endpoint).toBe("localhost");
      expect(clientOptions.port).toBe(7071);
    });

    it("lets an explicit --port override a --url port", function () {
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({
        port: 1234,
        url: "http://localhost:8081",
      });

      expect(clientOptions.endpoint).toBe("localhost");
      expect(clientOptions.port).toBe(1234);
    });

    it("fails on an ABLY_URL that includes a path", function () {
      process.env.ABLY_URL = "http://localhost:8081/realtime";
      configManagerStub.getDataPlane.mockReturnValue();

      expect(() => command.testGetClientOptions({})).toThrow(
        /must not include a path/,
      );

      delete process.env.ABLY_URL;
    });

    it("fails on an unparseable ABLY_URL, naming the source", function () {
      process.env.ABLY_URL = "ws://localhost:8081";
      configManagerStub.getDataPlane.mockReturnValue();

      expect(() => command.testGetClientOptions({})).toThrow(/ABLY_URL/);

      delete process.env.ABLY_URL;
    });

    it("leaves routing options unset for a managed account", function () {
      // A managed account has no routing overrides stored.
      configManagerStub.getDataPlane.mockReturnValue();

      const clientOptions = command.testGetClientOptions({});

      expect(clientOptions.endpoint).toBeUndefined();
      expect(clientOptions.tls).toBeUndefined();
      expect(clientOptions.port).toBeUndefined();
      expect(clientOptions.tlsPort).toBeUndefined();
    });
  });
});
