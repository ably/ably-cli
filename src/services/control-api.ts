import fetch, { type RequestInit } from "node-fetch";
import { CommandError } from "../errors/command-error.js";
import { getAgentName, getCliVersion } from "../utils/version.js";
import isTestMode from "../utils/test-mode.js";
import type { TokenRefreshMiddleware } from "./token-refresh-middleware.js";

export interface ControlApiOptions {
  accessToken: string;
  // The account that account-scoped requests (apps, account stats) act on.
  // A token can reach several accounts, and /me reports only the token's
  // default one, so the account chosen at login has to be passed in.
  // Without it, the account from /me is used.
  accountId?: string;
  controlHost?: string;
  // Full base URL for a locally-run control plane, e.g.
  // "http://localhost:8082". Takes precedence over controlHost, which is only
  // a hostname and so cannot express a port or a plaintext scheme.
  controlUrl?: string;
  logErrors?: boolean;
  tokenRefreshMiddleware?: TokenRefreshMiddleware;
}

export interface App {
  accountId: string;
  apnsAuthType?: "certificate" | "token" | null;
  apnsCertificate?: string | null;
  apnsCertificateConfigured?: boolean;
  apnsIssuerKey?: string | null;
  apnsPrivateKey?: string | null;
  apnsSigningKey?: string | null;
  apnsSigningKeyConfigured?: boolean;
  apnsSigningKeyId?: string | null;
  apnsTopicHeader?: string | null;
  apnsUseSandboxEndpoint?: boolean | null;
  apnsUsesSandboxCert?: boolean;
  created: number;
  fcmProjectId?: string | null;
  fcmServiceAccount?: string | null;
  fcmServiceAccountConfigured?: boolean;
  id: string;
  modified: number;
  name: string;
  status: string;
  tlsOnly: boolean;
  [key: string]: unknown;
}

export interface AppStats {
  appId?: string;
  entries: {
    [key: string]: number;
  };
  intervalId: string;
  schema?: string;
  unit: string;
}

// Since account stats have the same structure as app stats
export type AccountStats = AppStats;

export interface Key {
  appId: string;
  capability: unknown;
  created: number;
  id: string;
  key: string;
  modified: number;
  name: string;
  revocable: boolean;
  status: string;
}

// `matcher` rules select channels by match expression (e.g. "chat:*");
// `namespace` rules predate them and match a first segment plus everything
// beneath it. A rule's mode is fixed at creation.
export type ChannelRuleMode = "matcher" | "namespace";

export interface Namespace {
  appId: string;
  authenticated?: boolean;
  batchingEnabled?: boolean;
  batchingInterval?: number | null;
  conflationEnabled?: boolean;
  conflationInterval?: number | null;
  conflationKey?: string;
  created: number;
  exposeTimeSerial?: boolean;
  id: string;
  mode?: ChannelRuleMode;
  modified: number;
  mutableMessages?: boolean;
  persistLast?: boolean;
  persisted: boolean;
  populateChannelRegistry?: boolean;
  pushEnabled: boolean;
  tlsOnly?: boolean;
}

// Retry/failure policy for rule types invoked with invocationMode
// "BEFORE_PUBLISH" (chat moderation and before-publish webhook rule types).
export interface BeforePublishConfig {
  failedAction: string;
  maxRetries: number;
  retryTimeout: number;
  tooManyRequestsAction: string;
}

export interface Rule {
  _links?: {
    self: string;
  };
  appId: string;
  beforePublishConfig?: BeforePublishConfig;
  created: number;
  id: string;
  invocationMode?: string;
  modified: number;
  requestMode?: string;
  ruleType: string;
  source: {
    channelFilter?: string;
    type: string;
  };
  chatRoomFilter?: string;
  target: unknown;
  version: string;
}

// Define RuleData interface for rule creation and updates
export interface RuleData {
  beforePublishConfig?: BeforePublishConfig;
  chatRoomFilter?: string;
  invocationMode?: string;
  requestMode?: string;
  ruleType: string;
  source: {
    channelFilter?: string;
    type: string;
  };
  status?: "disabled" | "enabled";
  target: Record<string, unknown>; // Target is highly variable
}

// Type for updating a rule, allowing partial source/target
export interface RuleUpdateData {
  beforePublishConfig?: BeforePublishConfig;
  chatRoomFilter?: string;
  invocationMode?: string;
  requestMode?: string;
  // The Control API picks the PATCH schema by ruleType, so every update
  // must carry the rule's current type, even when it is not changing.
  ruleType: string;
  source?: Partial<{
    // Allow partial source
    channelFilter: string;
    type: string;
  }>;
  status?: "disabled" | "enabled";
  target?: Partial<Record<string, unknown>>; // Allow partial target
}

export interface Queue {
  amqp: {
    queueName: string;
    uri: string;
  };
  appId: string;
  deadletter: boolean;
  deadletterId: string;
  id: string;
  maxLength: number;
  messages: {
    ready: number;
    total: number;
    unacknowledged: number;
  };
  name: string;
  region: string;
  state: string;
  stats: {
    acknowledgementRate: null | number;
    deliveryRate: null | number;
    publishRate: null | number;
  };
  stomp: {
    destination: string;
    host: string;
    uri: string;
  };
  ttl: number;
}

export interface HelpResponse {
  answer: string;
  links: {
    breadcrumbs: string[];
    description: null | string;
    label: string;
    title: string;
    type: string;
    url: string;
  }[];
}

export interface Conversation {
  messages: {
    content: string;
    role: "assistant" | "user";
  }[];
}

// Response type for Control API /me endpoint
export interface MeResponse {
  account: { id: string; name: string };
  user: { email: string };
}

export interface AccountSummary {
  id: string;
  name: string;
}

/**
 * Scheme used to reach a control plane host. A locally-run control plane is
 * served over plaintext; everything else is HTTPS. Exported so the "Using:"
 * banner renders the same URL the requests will actually go to.
 */
export function controlHostScheme(host: string): "http" | "https" {
  return host.includes("local") ? "http" : "https";
}

/**
 * Normalise a control plane base URL, once, so a malformed stored value fails
 * with a diagnosable message at construction rather than as a raw TypeError
 * from inside every request.
 *
 * The dedicated Control API service (control.ably.net, and a locally-run
 * control plane) serves at `/v1/`, so a bare origin gets that suffix; a
 * caller-supplied path is taken as the full prefix and left alone.
 */
function normalizeControlBaseUrl(raw: string): string {
  const base = raw.replace(/\/+$/, "");

  let parsed: URL | undefined;
  try {
    parsed = new URL(base);
  } catch {
    // Fall through to the shared error below.
  }

  // "localhost:8082" parses, as a URL whose scheme is "localhost" — so the
  // scheme has to be checked, not just the parse.
  if (
    !parsed ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    throw new Error(
      `Invalid control plane URL "${raw}". Expected a value like http://localhost:8082.`,
    );
  }

  return parsed.pathname === "/" ? `${base}/v1` : base;
}

export class ControlApi {
  private accessToken: string;
  private accountId?: string;
  private controlHost: string;
  private controlUrl?: string;
  private logErrors: boolean;
  private tokenRefreshMiddleware?: TokenRefreshMiddleware;

  constructor(options: ControlApiOptions) {
    this.accessToken = options.accessToken;
    this.accountId = options.accountId || undefined;
    this.controlHost = options.controlHost || "control.ably.net";
    this.controlUrl =
      options.controlUrl === undefined
        ? undefined
        : normalizeControlBaseUrl(options.controlUrl);
    this.tokenRefreshMiddleware = options.tokenRefreshMiddleware;
    // Explicit options.logErrors overrides env var; otherwise suppress in CI/test
    if (options.logErrors === undefined) {
      const suppressErrors =
        process.env.SUPPRESS_CONTROL_API_ERRORS === "true" ||
        process.env.CI === "true" ||
        isTestMode();
      this.logErrors = !suppressErrors;
    } else {
      this.logErrors = options.logErrors;
    }
  }

  /**
   * The account that account-scoped requests act on: the one given at
   * construction, otherwise the token's default account from /me.
   */
  private async resolveAccountId(): Promise<string> {
    if (this.accountId) return this.accountId;

    const meResponse = await this.getMe();
    return meResponse.account.id;
  }

  /**
   * Resolve the base URL that request paths are appended to.
   *
   * An explicit controlUrl states the base directly (normalised at
   * construction). For host-only configuration the prefix is inferred: the
   * dedicated Control API service (control.ably.net) serves at `/v1/`, while
   * the website itself (ably.com and Heroku review apps) proxies the Control
   * API at `/api/v1/`.
   */
  private baseUrl(): string {
    if (this.controlUrl) return this.controlUrl;

    // Match hosts whose first label starts with "control" so both `control.`
    // and `control-*.` variants route correctly, case insensitively so
    // ABLY_CONTROL_HOST values aren't locale-sensitive.
    const isControlService = /^control[-.]/i.test(this.controlHost);
    const prefix = isControlService ? "/v1" : "/api/v1";
    return `${controlHostScheme(this.controlHost)}://${this.controlHost}${prefix}`;
  }

  // Ask a question to the Ably AI agent
  async askHelp(
    question: string,
    conversation?: Conversation,
  ): Promise<HelpResponse> {
    const payload = {
      question,
      ...(conversation && { context: conversation.messages }),
    };

    return this.request<HelpResponse>("/help", "POST", payload);
  }

  // Create a new app
  async createApp(appData: { name: string; tlsOnly?: boolean }): Promise<App> {
    const accountId = await this.resolveAccountId();

    // Use correct path with account ID prefix
    return this.request<App>(`/accounts/${accountId}/apps`, "POST", appData);
  }

  // Create a new key for an app
  async createKey(
    appId: string,
    keyData: {
      capability?: Record<string, string[]>;
      name: string;
    },
  ): Promise<Key> {
    return this.request<Key>(`/apps/${appId}/keys`, "POST", keyData);
  }

  async createNamespace(
    appId: string,
    namespaceData: {
      authenticated?: boolean;
      batchingEnabled?: boolean;
      batchingInterval?: number;
      id: string;
      conflationEnabled?: boolean;
      conflationInterval?: number;
      conflationKey?: string;
      exposeTimeSerial?: boolean;
      mode?: ChannelRuleMode;
      mutableMessages?: boolean;
      persistLast?: boolean;
      persisted?: boolean;
      populateChannelRegistry?: boolean;
      pushEnabled?: boolean;
      tlsOnly?: boolean;
    },
  ): Promise<Namespace> {
    return this.request<Namespace>(
      `/apps/${appId}/namespaces`,
      "POST",
      namespaceData,
    );
  }

  async createQueue(
    appId: string,
    queueData: {
      maxLength?: number;
      name: string;
      region?: string;
      ttl?: number;
    },
  ): Promise<Queue> {
    return this.request<Queue>(`/apps/${appId}/queues`, "POST", queueData);
  }

  // Create a new rule with typed RuleData interface
  async createRule(appId: string, ruleData: RuleData): Promise<Rule> {
    return this.request<Rule>(`/apps/${appId}/rules`, "POST", ruleData);
  }

  // Delete an app
  async deleteApp(appId: string): Promise<void> {
    // Delete app uses /apps/{appId} path
    return this.request<void>(`/apps/${appId}`, "DELETE");
  }

  async deleteNamespace(appId: string, namespaceId: string): Promise<void> {
    return this.request<void>(
      `/apps/${appId}/namespaces/${namespaceId}`,
      "DELETE",
    );
  }

  async deleteQueue(appId: string, queueId: string): Promise<void> {
    return this.request<void>(`/apps/${appId}/queues/${queueId}`, "DELETE");
  }

  async deleteRule(appId: string, ruleId: string): Promise<void> {
    return this.request<void>(`/apps/${appId}/rules/${ruleId}`, "DELETE");
  }

  // Get account stats
  async getAccountStats(
    options: {
      by?: string;
      end?: number;
      limit?: number;
      start?: number;
      unit?: string;
    } = {},
  ): Promise<AccountStats[]> {
    const queryParams = new URLSearchParams();
    if (options.start) queryParams.append("start", options.start.toString());
    if (options.end) queryParams.append("end", options.end.toString());
    if (options.by) queryParams.append("by", options.by);
    if (options.limit) queryParams.append("limit", options.limit.toString());
    if (options.unit) queryParams.append("unit", options.unit);

    const queryString = queryParams.toString()
      ? `?${queryParams.toString()}`
      : "";

    const accountId = await this.resolveAccountId();

    // Account stats require the account ID in the path
    return this.request<AccountStats[]>(
      `/accounts/${accountId}/stats${queryString}`,
    );
  }

  // Get an app by ID
  async getApp(appId: string): Promise<App> {
    // There's no single app GET endpoint, need to get all apps and filter
    const apps = await this.listApps();
    const app = apps.find((a) => a.id === appId);

    if (!app) {
      throw new Error(`App with ID "${appId}" not found`);
    }

    return app;
  }

  // Get app stats
  async getAppStats(
    appId: string,
    options: {
      by?: string;
      end?: number;
      limit?: number;
      start?: number;
      unit?: string;
    } = {},
  ): Promise<AppStats[]> {
    const queryParams = new URLSearchParams();
    if (options.start) queryParams.append("start", options.start.toString());
    if (options.end) queryParams.append("end", options.end.toString());
    if (options.by) queryParams.append("by", options.by);
    if (options.limit) queryParams.append("limit", options.limit.toString());
    if (options.unit) queryParams.append("unit", options.unit);

    const queryString = queryParams.toString()
      ? `?${queryParams.toString()}`
      : "";

    // App ID-specific operations don't need account ID in the path
    return this.request<AppStats[]>(`/apps/${appId}/stats${queryString}`);
  }

  // Get KEY by Key name "<appId>.<keyId>" or value "<appId>.<keyId>:<keySecret>", keyId or key label
  async getKey(appId: string, keyIdentifier: string): Promise<Key> {
    const keys = await this.listKeys(appId);

    const matchingKey = keys.find((k) => {
      // Full key value (contains colon) e.g. "s57drg.3bnE1Q:secretpart"
      if (keyIdentifier.includes(":") && k.key === keyIdentifier) return true;
      // Full key name e.g. "s57drg.3bnE1Q"
      if (keyIdentifier.includes(".") && `${k.appId}.${k.id}` === keyIdentifier)
        return true;
      // Key ID only e.g. "3bnE1Q"
      if (k.id === keyIdentifier) return true;
      // Key label/name e.g. "Root"
      if (k.name === keyIdentifier) return true;
      return false;
    });

    if (!matchingKey) {
      throw new Error(`Key "${keyIdentifier}" not found`);
    }

    return matchingKey;
  }

  // Get all accounts for the authenticated user
  async getAccounts(): Promise<AccountSummary[]> {
    try {
      return await this.request<AccountSummary[]>("/me/accounts");
    } catch (error: unknown) {
      // Graceful degradation: fall back to single account from /me if endpoint not available
      if (error instanceof CommandError && error.statusCode === 404) {
        const me = await this.getMe();
        return [{ id: me.account.id, name: me.account.name }];
      }
      throw error;
    }
  }

  // Get user and account info. The account is the token's default account,
  // which is not necessarily the one selected at login.
  async getMe(): Promise<MeResponse> {
    return this.request<MeResponse>("/me");
  }

  // Get user info and the account that account-scoped requests act on. Same
  // as getMe unless an account other than the token's default was selected.
  async getMeForSelectedAccount(): Promise<MeResponse> {
    const me = await this.getMe();
    if (!this.accountId || me.account.id === this.accountId) return me;

    const accounts = await this.getAccounts();
    const selected = accounts.find((a) => a.id === this.accountId);
    if (!selected) {
      throw new Error(
        `Account ${this.accountId} is not accessible with the current access token.`,
      );
    }

    return { account: selected, user: me.user };
  }

  async getNamespace(appId: string, namespaceId: string): Promise<Namespace> {
    // Individual namespace GET endpoint is no longer available;
    // list all namespaces and filter by ID instead.
    const namespaces = await this.listNamespaces(appId);
    const namespace = namespaces.find((ns) => ns.id === namespaceId);
    if (!namespace) {
      throw new Error(`Namespace with ID "${namespaceId}" not found`);
    }
    return namespace;
  }

  async getRule(appId: string, ruleId: string): Promise<Rule> {
    return this.request<Rule>(`/apps/${appId}/rules/${ruleId}`);
  }

  // Get all apps
  async listApps(): Promise<App[]> {
    const accountId = await this.resolveAccountId();

    // Use correct path with account ID prefix
    return this.request<App[]>(`/accounts/${accountId}/apps`);
  }

  // List all keys for an app
  async listKeys(appId: string): Promise<Key[]> {
    return this.request<Key[]>(`/apps/${appId}/keys`);
  }

  // Namespace (Channel Rules) methods
  async listNamespaces(appId: string): Promise<Namespace[]> {
    return this.request<Namespace[]>(`/apps/${appId}/namespaces`);
  }

  // Queues methods
  async listQueues(appId: string): Promise<Queue[]> {
    return this.request<Queue[]>(`/apps/${appId}/queues`);
  }

  // Rules (Integrations) methods
  async listRules(appId: string): Promise<Rule[]> {
    return this.request<Rule[]>(`/apps/${appId}/rules`);
  }

  // Revoke a key
  async revokeKey(appId: string, keyId: string): Promise<void> {
    return this.request<void>(`/apps/${appId}/keys/${keyId}/revoke`, "POST");
  }

  // Update an app
  async updateApp(appId: string, appData: Partial<App>): Promise<App> {
    return this.request<App>(`/apps/${appId}`, "PATCH", appData);
  }

  // Update an existing key
  async updateKey(
    appId: string,
    keyId: string,
    keyData: {
      capability?: Record<string, string[]>;
      name?: string;
    },
  ): Promise<Key> {
    return this.request<Key>(`/apps/${appId}/keys/${keyId}`, "PATCH", keyData);
  }

  async updateNamespace(
    appId: string,
    namespaceId: string,
    namespaceData: {
      authenticated?: boolean;
      batchingEnabled?: boolean;
      batchingInterval?: number;
      conflationEnabled?: boolean;
      conflationInterval?: number;
      conflationKey?: string;
      exposeTimeSerial?: boolean;
      mutableMessages?: boolean;
      persistLast?: boolean;
      persisted?: boolean;
      populateChannelRegistry?: boolean;
      pushEnabled?: boolean;
      tlsOnly?: boolean;
    },
  ): Promise<Namespace> {
    return this.request<Namespace>(
      `/apps/${appId}/namespaces/${namespaceId}`,
      "PATCH",
      namespaceData,
    );
  }

  // Update a rule with typed RuleData interface
  async updateRule(
    appId: string,
    ruleId: string,
    ruleData: RuleUpdateData,
  ): Promise<Rule> {
    return this.request<Rule>(
      `/apps/${appId}/rules/${ruleId}`,
      "PATCH",
      ruleData,
    );
  }

  // Upload Apple Push Notification Service P12 certificate for an app
  async uploadApnsP12(
    appId: string,
    certificateData: Buffer | string,
    options: {
      password?: string;
      useForSandbox?: boolean;
    } = {},
  ): Promise<App> {
    const certBuffer =
      typeof certificateData === "string"
        ? Buffer.from(certificateData, "base64")
        : certificateData;
    const formData = new FormData();
    formData.append(
      "p12File",
      new Blob([new Uint8Array(certBuffer)], { type: "application/x-pkcs12" }),
      "certificate.p12",
    );
    formData.append("p12Pass", options.password ?? "");

    if (options.useForSandbox) {
      await this.request<App>(`/apps/${appId}/pkcs12`, "POST", formData);
      return this.updateApp(appId, {
        apnsUseSandboxEndpoint: options.useForSandbox,
      });
    }

    return this.request<App>(`/apps/${appId}/pkcs12`, "POST", formData);
  }

  private async request<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    // If we have a token refresh middleware, get a valid token before each request
    if (this.tokenRefreshMiddleware) {
      this.accessToken =
        await this.tokenRefreshMiddleware.getValidAccessToken();
    }

    const url = `${this.baseUrl()}${path}`;

    const isFormData = body instanceof FormData;
    const options: RequestInit = {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${this.accessToken}`,
        ...(!isFormData && { "Content-Type": "application/json" }),
        "Ably-Agent": `${getAgentName()}/${getCliVersion()}`,
      },
      method,
    };

    if (body && (method === "POST" || method === "PUT" || method === "PATCH")) {
      options.body = isFormData ? body : JSON.stringify(body);
    }

    const response = await fetch(url, options);

    if (!response.ok) {
      const responseBody = await response.text();
      // Attempt to parse JSON, otherwise use raw text
      let responseData: unknown = responseBody;
      try {
        responseData = JSON.parse(responseBody);
      } catch {
        /* Ignore parsing errors, keep as string */
      }

      // Build a user-friendly error message, including the message from the response if available
      let errorMessage = `API request failed (${response.status} ${response.statusText})`;
      if (
        typeof responseData === "object" &&
        responseData !== null &&
        "message" in responseData &&
        typeof responseData.message === "string"
      ) {
        errorMessage += `: ${responseData.message}`;
      } else if (
        typeof responseData === "string" &&
        responseData.length < 100
      ) {
        // Include short string responses directly
        errorMessage += `: ${responseData}`;
      }

      // Extract structured error fields from the API response
      const errorContext: Record<string, unknown> = {};
      if (typeof responseData === "object" && responseData !== null) {
        const data = responseData as Record<string, unknown>;
        if (typeof data.code === "number") {
          errorContext.errorCode = data.code;
        }
        if (typeof data.href === "string") {
          errorContext.helpUrl = data.href;
        }
      }

      throw new CommandError(errorMessage, {
        statusCode: response.status,
        context: errorContext,
      });
    }

    if (response.status === 204) {
      return {} as T;
    }

    const text = await response.text();
    if (!text) {
      return {} as T;
    }

    return JSON.parse(text) as T;
  }
}
