import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import nock from "nock";
import {
  nockControl,
  controlApiCleanup,
} from "../../helpers/control-api-test-helpers.js";
import { ControlApi } from "../../../src/services/control-api.js";
import { CommandError } from "../../../src/errors/command-error.js";
import { getCliVersion } from "../../../src/utils/version.js";
import { resolveAgentContextWith } from "../../helpers/agent-env.js";

describe("ControlApi", function () {
  const accessToken = "test-access-token";
  const controlHost = "control.ably.test";
  let api: ControlApi;

  beforeEach(function () {
    // Create fresh instance for each test
    api = new ControlApi({ accessToken, controlHost, logErrors: false });

    // Ensure all nock interceptors are cleared
    controlApiCleanup();
  });

  afterEach(function () {
    // Ensure no pending nock mocks
    controlApiCleanup();
  });

  describe("#constructor", function () {
    it("should send the CLI's Ably-Agent header with the agent context", async function () {
      await resolveAgentContextWith({ CLAUDECODE: "1" });
      const { ControlApi: ResolvedControlApi } =
        await import("../../../src/services/control-api.js");
      const scope = nock("https://control.ably.test")
        .matchHeader(
          "Ably-Agent",
          `ably-cli/${getCliVersion()} agent/claude interactive/false`,
        )
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      try {
        await new ResolvedControlApi({ accessToken, controlHost }).getMe();
      } finally {
        vi.unstubAllEnvs();
      }

      expect(scope.isDone()).toBe(true);
    });

    it("should use provided control host", function () {
      const customApi = new ControlApi({
        accessToken,
        controlHost: "control.custom.host",
        logErrors: false,
      });

      // Set up nock to intercept request to custom host
      const scope = nock("https://control.custom.host")
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      // Make request to verify host
      return customApi.getMe().then(() => {
        expect(scope.isDone()).toBe(true);
      });
    });

    it("should use default control host if not provided", function () {
      const defaultApi = new ControlApi({ accessToken, logErrors: false });

      // Set up nock to intercept request to default host
      const scope = nockControl()
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      // Make request to verify host
      return defaultApi.getMe().then(() => {
        expect(scope.isDone()).toBe(true);
      });
    });

    it("should serve a controlUrl origin at /v1", function () {
      const localApi = new ControlApi({
        accessToken,
        controlUrl: "http://localhost:8082",
        logErrors: false,
      });

      const scope = nock("http://localhost:8082")
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      return localApi.getMe().then(() => {
        expect(scope.isDone()).toBe(true);
      });
    });

    it("should treat a controlUrl path as the full prefix", function () {
      const localApi = new ControlApi({
        accessToken,
        controlUrl: "http://localhost:8082/api/v1/",
        logErrors: false,
      });

      const scope = nock("http://localhost:8082")
        .get("/api/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      return localApi.getMe().then(() => {
        expect(scope.isDone()).toBe(true);
      });
    });

    it("should reject a malformed controlUrl with a diagnosable error", function () {
      // Validating at construction beats a raw TypeError from inside every
      // request, which carries no URL and no context.
      expect(
        () =>
          new ControlApi({
            accessToken,
            controlUrl: "localhost:8082",
            logErrors: false,
          }),
      ).toThrow(/Invalid control plane URL "localhost:8082"/);
    });
  });

  describe("#listApps", function () {
    it("should fetch list of apps", async function () {
      const accountId = "test-account-id";
      const expectedApps = [
        { id: "app1", name: "Test App 1" },
        { id: "app2", name: "Test App 2" },
      ];

      // First set up the getMe interceptor
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, {
          account: { id: accountId, name: "Test Account" },
          user: { email: "test@example.com" },
        });

      // Then set up the listApps interceptor with the correct path
      nock(`https://${controlHost}`)
        .get(`/v1/accounts/${accountId}/apps`)
        .reply(200, expectedApps);

      const apps = await api.listApps();

      expect(apps).toEqual(expectedApps);
    });

    it("should handle empty app list", async function () {
      const accountId = "test-account-id";

      // First set up the getMe interceptor
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, {
          account: { id: accountId, name: "Test Account" },
          user: { email: "test@example.com" },
        });

      // Then set up the listApps interceptor with the correct path
      nock(`https://${controlHost}`)
        .get(`/v1/accounts/${accountId}/apps`)
        .reply(200, []);

      const apps = await api.listApps();

      expect(apps).toBeInstanceOf(Array);
      expect(apps).toHaveLength(0);
    });

    it("should handle error response", async function () {
      const accountId = "test-account-id";

      // First set up the getMe interceptor
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, {
          account: { id: accountId, name: "Test Account" },
          user: { email: "test@example.com" },
        });

      // Then set up the listApps interceptor with the correct path and error response
      nock(`https://${controlHost}`)
        .get(`/v1/accounts/${accountId}/apps`)
        .reply(401, { message: "Unauthorized" });

      await expect(api.listApps()).rejects.toThrow("Unauthorized");
    });
  });

  describe("#createApp", function () {
    it("should create an app", async function () {
      const appData = { name: "New Test App" };
      const expectedApp = { id: "new-app-id", name: "New Test App" };
      const accountId = "test-account-id";

      // Set up nock to intercept getMe request
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: accountId } });

      // Set up nock to intercept createApp request
      nock(`https://${controlHost}`)
        .post(`/v1/accounts/${accountId}/apps`, appData)
        .reply(201, expectedApp);

      const app = await api.createApp(appData);

      expect(app).toEqual(expectedApp);
    });

    it("should handle error when creating app", async function () {
      const appData = { name: "Invalid App" };
      const accountId = "test-account-id";

      // Set up nock to intercept getMe request
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: accountId } });

      // Set up nock to intercept createApp request with error
      nock(`https://${controlHost}`)
        .post(`/v1/accounts/${accountId}/apps`, appData)
        .reply(400, { message: "Invalid app name" });

      await expect(api.createApp(appData)).rejects.toThrow("Invalid app name");
    });
  });

  describe("#updateApp", function () {
    it("should update an app", async function () {
      const appId = "test-app-id";
      const updateData = { name: "Updated App Name" };
      const expectedApp = { id: appId, name: "Updated App Name" };

      // Set up nock to intercept request
      nock(`https://${controlHost}`)
        .patch(`/v1/apps/${appId}`, updateData)
        .reply(200, expectedApp);

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      const app = await api.updateApp(appId, updateData);

      expect(app).toEqual(expectedApp);
    });
  });

  describe("#deleteApp", function () {
    it("should delete an app", async function () {
      const appId = "test-app-id";

      // Set up nock to intercept request
      nock(`https://${controlHost}`).delete(`/v1/apps/${appId}`).reply(204);

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      await expect(api.deleteApp(appId)).resolves.toBeDefined();
      // No assertion needed as the test would fail if the promise was rejected
    });
  });

  describe("#getApp", function () {
    it("should get an app by ID", async function () {
      const accountId = "test-account-id";
      const appId = "test-app-id";
      const expectedApp = { id: appId, name: "Test App" };
      const allApps = [expectedApp, { id: "other-app", name: "Other App" }];

      // First set up the getMe interceptor
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, {
          account: { id: accountId, name: "Test Account" },
          user: { email: "test@example.com" },
        });

      // Set up nock for listApps since getApp uses that internally
      nock(`https://${controlHost}`)
        .get(`/v1/accounts/${accountId}/apps`)
        .reply(200, allApps);

      const app = await api.getApp(appId);

      expect(app).toEqual(expectedApp);
    });

    it("should throw error if app not found", async function () {
      const accountId = "test-account-id";
      const appId = "non-existent-app";
      const allApps = [{ id: "other-app", name: "Other App" }];

      // First set up the getMe interceptor
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, {
          account: { id: accountId, name: "Test Account" },
          user: { email: "test@example.com" },
        });

      // Set up nock for listApps with apps that don't include our target
      nock(`https://${controlHost}`)
        .get(`/v1/accounts/${accountId}/apps`)
        .reply(200, allApps);

      await expect(api.getApp(appId)).rejects.toThrow("not found");
    });
  });

  describe("#getMe", function () {
    it("should get user and account info", async function () {
      const expectedResponse = {
        user: { id: "user-id", email: "test@example.com" },
        account: { id: "account-id", name: "Test Account" },
      };

      // Set up nock to intercept request
      nock(`https://${controlHost}`).get("/v1/me").reply(200, expectedResponse);

      const info = await api.getMe();

      expect(info).toEqual(expectedResponse);
    });
  });

  describe("with a selected accountId", function () {
    const selectedAccountId = "selected-account-id";
    let scopedApi: ControlApi;

    beforeEach(function () {
      scopedApi = new ControlApi({
        accessToken,
        accountId: selectedAccountId,
        controlHost,
        logErrors: false,
      });
    });

    it("should list apps for the selected account without calling /me", async function () {
      const scope = nock(`https://${controlHost}`)
        .get(`/v1/accounts/${selectedAccountId}/apps`)
        .reply(200, [{ id: "app1", name: "App 1" }]);

      const apps = await scopedApi.listApps();

      expect(apps).toEqual([{ id: "app1", name: "App 1" }]);
      expect(scope.isDone()).toBe(true);
    });

    it("should create apps in the selected account", async function () {
      nock(`https://${controlHost}`)
        .post(`/v1/accounts/${selectedAccountId}/apps`)
        .reply(201, { id: "new-app", name: "New App" });

      const app = await scopedApi.createApp({ name: "New App" });

      expect(app).toEqual({ id: "new-app", name: "New App" });
    });

    it("should fetch stats for the selected account", async function () {
      nock(`https://${controlHost}`)
        .get(`/v1/accounts/${selectedAccountId}/stats`)
        .reply(200, []);

      await expect(scopedApi.getAccountStats()).resolves.toEqual([]);
    });

    it("should report the selected account when it is not the token's default", async function () {
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, {
          account: { id: "default-account-id", name: "Default Account" },
          user: { email: "test@example.com" },
        })
        .get("/v1/me/accounts")
        .reply(200, [
          { id: "default-account-id", name: "Default Account" },
          { id: selectedAccountId, name: "Selected Account" },
        ]);

      const me = await scopedApi.getMeForSelectedAccount();

      expect(me).toEqual({
        account: { id: selectedAccountId, name: "Selected Account" },
        user: { email: "test@example.com" },
      });
    });

    it("should skip /me/accounts when the selected account is the default", async function () {
      const meResponse = {
        account: { id: selectedAccountId, name: "Selected Account" },
        user: { email: "test@example.com" },
      };
      nock(`https://${controlHost}`).get("/v1/me").reply(200, meResponse);

      await expect(scopedApi.getMeForSelectedAccount()).resolves.toEqual(
        meResponse,
      );
    });

    it("should fail when the token cannot reach the selected account", async function () {
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, {
          account: { id: "default-account-id", name: "Default Account" },
          user: { email: "test@example.com" },
        })
        .get("/v1/me/accounts")
        .reply(200, [{ id: "default-account-id", name: "Default Account" }]);

      await expect(scopedApi.getMeForSelectedAccount()).rejects.toThrow(
        selectedAccountId,
      );
    });
  });

  describe("API key operations", function () {
    it("should list API keys for an app", async function () {
      const appId = "test-app-id";
      const expectedKeys = [
        { id: "key1", name: "Test Key 1" },
        { id: "key2", name: "Test Key 2" },
      ];

      // Set up nock to intercept request
      nock(`https://${controlHost}`)
        .get(`/v1/apps/${appId}/keys`)
        .reply(200, expectedKeys);

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      const keys = await api.listKeys(appId);

      expect(keys).toEqual(expectedKeys);
    });

    it("should create an API key", async function () {
      const appId = "test-app-id";
      const keyData = {
        name: "New Key",
        capabilities: { "channel:*": ["publish", "subscribe"] },
      };
      const expectedKey = {
        id: "new-key-id",
        name: "New Key",
        key: "appId.keyId:secret",
      };

      // Set up nock to intercept request
      nock(`https://${controlHost}`)
        .post(`/v1/apps/${appId}/keys`, keyData)
        .reply(201, expectedKey);

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      const key = await api.createKey(appId, keyData);

      expect(key).toEqual(expectedKey);
    });

    it("should handle error when creating API key", async function () {
      const appId = "test-app-id";
      const keyData = {
        name: "New Key",
        capabilities: { "channel:*": ["publish", "subscribe"] },
      };

      // Set up nock to intercept request
      nock(`https://${controlHost}`)
        .post(`/v1/apps/${appId}/keys`, keyData)
        .reply(400, { message: "Bad Request" });

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      await expect(api.createKey(appId, keyData)).rejects.toThrow(
        "Bad Request",
      );
    });

    it("should handle error when listing API keys", async function () {
      const appId = "test-app-id";

      // Set up nock to intercept request
      nock(`https://${controlHost}`)
        .get(`/v1/apps/${appId}/keys`)
        .reply(404, { message: "Key not found" });

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      await expect(api.listKeys(appId)).rejects.toThrow("Key not found");
    });

    it("should handle error when revoking API key", async function () {
      const appId = "test-app-id";
      const keyId = "test-key-id";

      // Set up nock to intercept request
      nock(`https://${controlHost}`)
        .post(`/v1/apps/${appId}/keys/${keyId}/revoke`)
        .reply(500, { message: "Failed to revoke key" });

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      await expect(api.revokeKey(appId, keyId)).rejects.toThrow(
        "Failed to revoke key",
      );
    });

    it("should handle error when updating API key", async function () {
      const appId = "test-app-id";
      const keyId = "test-key-id";
      const updateData = {
        name: "Updated Key Name",
        capabilities: { "channel:*": ["publish", "subscribe"] },
      };

      // Set up nock to intercept request
      nock(`https://${controlHost}`)
        .patch(`/v1/apps/${appId}/keys/${keyId}`, updateData)
        .reply(500, { message: "Failed to update key" });

      // Intercept any calls to /me
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(200, { account: { id: "test-account-id" } });

      await expect(api.updateKey(appId, keyId, updateData)).rejects.toThrow(
        "Failed to update key",
      );
    });
  });

  describe("structured error output", function () {
    it("should throw CommandError instead of plain Error on API failure", async function () {
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(400, { message: "Bad Request" });

      await expect(api.getMe()).rejects.toBeInstanceOf(CommandError);
    });

    it("should preserve Ably errorCode and helpUrl from API response", async function () {
      nock(`https://${controlHost}`).get("/v1/me").reply(400, {
        message: "Unable to modify existing channel namespace id with POST",
        code: 40300,
        statusCode: 400,
        href: "https://help.ably.io/error/40300",
        details: null,
      });

      const error = await api.getMe().catch((error_) => error_);
      const cmdError = error as CommandError;
      expect(cmdError.statusCode).toBe(400);
      expect(cmdError.context.errorCode).toBe(40300);
      expect(cmdError.context.helpUrl).toBe("https://help.ably.io/error/40300");
    });

    it("should include errorCode and helpUrl in toJsonData() output", async function () {
      nock(`https://${controlHost}`).get("/v1/me").reply(400, {
        message: "Namespace not found",
        code: 40400,
        href: "https://help.ably.io/error/40400",
      });

      const error = await api.getMe().catch((error_) => error_);
      const cmdError = error as CommandError;
      const jsonData = cmdError.toJsonData();
      const errorObj = jsonData.error as Record<string, unknown>;
      expect(errorObj.statusCode).toBe(400);
      expect(errorObj.message).toContain("Namespace not found");
      // Context fields stay at top level
      expect(jsonData.errorCode).toBe(40400);
      expect(jsonData.helpUrl).toBe("https://help.ably.io/error/40400");
    });

    it("should not include errorCode or helpUrl when API response lacks them", async function () {
      nock(`https://${controlHost}`)
        .get("/v1/me")
        .reply(500, { message: "Internal Server Error" });

      const error = await api.getMe().catch((error_) => error_);
      const cmdError = error as CommandError;
      expect(cmdError.statusCode).toBe(500);
      expect(cmdError.context.errorCode).toBeUndefined();
      expect(cmdError.context.helpUrl).toBeUndefined();
    });

    it("should not write to stderr on API failure", async function () {
      const stderrSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      nock(`https://${controlHost}`).get("/v1/me").reply(400, {
        message: "Bad Request",
        code: 40300,
        href: "https://help.ably.io/error/40300",
      });

      await api.getMe().catch(() => {});

      expect(stderrSpy).not.toHaveBeenCalled();
      stderrSpy.mockRestore();
    });

    it("should handle non-JSON error responses gracefully", async function () {
      nock(`https://${controlHost}`).get("/v1/me").reply(502, "Bad Gateway");

      const error = await api.getMe().catch((error_) => error_);
      const cmdError = error as CommandError;
      expect(cmdError).toBeInstanceOf(CommandError);
      expect(cmdError.statusCode).toBe(502);
      expect(cmdError.message).toContain("Bad Gateway");
      expect(cmdError.context.errorCode).toBeUndefined();
      expect(cmdError.context.helpUrl).toBeUndefined();
    });
  });
});
