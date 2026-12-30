// Per-variable CLI reference rendered by `ably env` and `ably env <NAME>`.
// Intentionally trimmed to "what it is and what it overrides" — the long-form
// prose with side-effect notes, doc cross-links, and obtaining flows lives in
// docs/Environment-Variables/General-Usage.md and is the source of truth.
//
// Editing convention:
//   - Plain strings only. No chalk, no template helpers.
//   - Inline `code-spans` use backticks (rendered cyan).
//   - Inline **bold-spans** use double asterisks.
//   - One inline URL max per variable, only the canonical "where to get one"
//     link. All other doc references go in `relatedLinks` (JSON-only).
//   - Variable order matters: rendering follows array order.

export type EnvVarCategory =
  | "Authentication"
  | "App Selection"
  | "Configuration"
  | "Behavioral Control"
  | "Host Override";

export type Block =
  | { kind: "paragraph"; text: string }
  | { kind: "bullets"; items: readonly string[] }
  | { kind: "numbered"; items: readonly string[] }
  | { kind: "code"; lines: readonly string[] }
  | { kind: "note"; text: string }
  | { kind: "important"; text: string }
  | {
      kind: "table";
      headers: readonly string[];
      rows: readonly (readonly string[])[];
    };

export class DetailSection {
  constructor(
    public readonly heading: string,
    public readonly blocks: readonly Block[],
  ) {}
}

export class Example {
  constructor(public readonly lines: readonly string[]) {}
}

export class EnvVarEntry {
  constructor(
    public readonly name: string,
    public readonly category: EnvVarCategory,
    public readonly summary: string,
    public readonly format: string,
    public readonly default_: string,
    public readonly precedence: string | null,
    public readonly appliesTo: readonly string[],
    public readonly intro: string,
    public readonly example: Example,
    public readonly details: readonly DetailSection[],
  ) {}
}

export class CrossCuttingSection {
  constructor(
    public readonly heading: string,
    public readonly blocks: readonly Block[],
  ) {}
}

export class RelatedLink {
  constructor(
    public readonly text: string,
    public readonly url: string,
    public readonly blurb: string,
  ) {}
}

export interface Prerequisite {
  label: string;
  commands: readonly string[];
  authVars: readonly string[];
}

export class EnvVarsData {
  constructor(
    public readonly meta: {
      lede: string;
      note: string;
      prerequisites: readonly Prerequisite[];
    },
    public readonly variables: readonly EnvVarEntry[],
    public readonly crossCutting: {
      authResolutionOrder: CrossCuttingSection;
      oneShotUsage: CrossCuttingSection;
      cicdUsage: CrossCuttingSection;
      commandsByAuthType: CrossCuttingSection;
    },
    public readonly relatedLinks: readonly RelatedLink[],
  ) {}
}

const ABLY_API_KEY = new EnvVarEntry(
  "ABLY_API_KEY",
  "Authentication",
  "API key for data plane commands",
  "APP_ID.KEY_ID:KEY_SECRET",
  "None",
  "`ABLY_TOKEN` > **`ABLY_API_KEY`** > config file > interactive prompt",
  [
    "channels",
    "rooms",
    "spaces",
    "connections",
    "bench",
    "logs",
    "auth issue-ably-token",
    "auth issue-jwt-token",
    "auth revoke-token",
  ],
  "Authenticate data plane commands with an Ably API key. Manage keys in the Ably dashboard: https://ably.com/accounts/any/apps/any/app_keys",
  new Example([
    `export ABLY_API_KEY="your-app-id.key-id:key-secret"`,
    `ably channels publish my-channel "Hello"`,
  ]),
  [
    new DetailSection("Login bypass", [
      {
        kind: "paragraph",
        text: "Bypasses the `ably login` workflow and skips interactive app/key selection. Useful in scripts and CI/CD pipelines.",
      },
    ]),
    new DetailSection("Client ID", [
      {
        kind: "paragraph",
        text: "Acts as one client ID per install, generated once and saved in the config. Set a fixed one with `ABLY_CLIENT_ID`, or override it per command with `--client-id <value>`.",
      },
    ]),
  ],
);

const ABLY_TOKEN = new EnvVarEntry(
  "ABLY_TOKEN",
  "Authentication",
  "Token/JWT for data plane commands",
  "Ably token string or JWT string",
  "None",
  "**`ABLY_TOKEN`** > `ABLY_API_KEY` > config file > interactive prompt",
  ["channels", "rooms", "spaces", "connections", "bench", "logs"],
  "Authenticate data plane commands with an Ably token or JWT (**highest priority** of all auth methods). Issue with `ably auth issue-ably-token` or `ably auth issue-jwt-token`.",
  new Example([
    `export ABLY_TOKEN="$(ably auth issue-ably-token --token-only)"`,
    `ably channels subscribe my-channel`,
  ]),
  [
    new DetailSection("Login bypass", [
      {
        kind: "paragraph",
        text: "Bypasses the `ably login` workflow and skips interactive app/key selection. Useful in scripts and CI/CD pipelines.",
      },
    ]),
    new DetailSection("Client ID", [
      {
        kind: "paragraph",
        text: "Comes from the token, which must carry one (`--client-id` and `ABLY_CLIENT_ID` are ignored). The CLI always connects as a server, which Ably accepts under token auth only from a JWT with the `x-ably-clientType: server` claim (`ably auth issue-jwt-token --client-type server`). The exception is a JWT whose client ID is `*`, which lets its holder choose: the CLI then acts as `--client-id`, `ABLY_CLIENT_ID`, or its default client ID.",
      },
    ]),
    new DetailSection("Token expiry", [
      {
        kind: "paragraph",
        text: "The CLI does not refresh tokens. If the token expires during a long-running command (e.g. `channels subscribe`), the connection fails. Prefer `ABLY_API_KEY` for long-running commands.",
      },
    ]),
    new DetailSection("", [
      {
        kind: "important",
        text: "`ABLY_TOKEN` overrides any API key, so `auth issue-ably-token` (which requires a key) fails when set. Run `unset ABLY_TOKEN` before issuing tokens.",
      },
    ]),
  ],
);

const ABLY_ACCESS_TOKEN = new EnvVarEntry(
  "ABLY_ACCESS_TOKEN",
  "Authentication",
  "Access token for Control API commands",
  "OAuth 2.0 bearer token string",
  "None",
  "**`ABLY_ACCESS_TOKEN`** > config file access token",
  ["accounts", "apps", "auth keys", "integrations", "queues", "push", "stats"],
  "Authenticate Control API commands with an access token. Create one in the Ably dashboard: https://ably.com/users/access_tokens",
  new Example([
    `export ABLY_ACCESS_TOKEN="your-access-token"`,
    `ably apps list --json`,
  ]),
  [
    new DetailSection("Login bypass", [
      {
        kind: "paragraph",
        text: "Bypasses the `ably login` workflow and skips account config lookup. Useful in scripts and CI/CD pipelines.",
      },
    ]),
  ],
);

const ABLY_APP_ID = new EnvVarEntry(
  "ABLY_APP_ID",
  "App Selection",
  "Default app for `--app` flag",
  "App ID (e.g., `abc123`) or app name (e.g., `My App`)",
  "None",
  "`--app` CLI flag > **`ABLY_APP_ID`** > current app config > interactive prompt",
  ["any command accepting --app"],
  "Provide a default value for the `--app` flag across commands.",
  new Example([`export ABLY_APP_ID="your-app-id"`, `ably auth keys list`]),
  [],
);

const ABLY_CLIENT_ID = new EnvVarEntry(
  "ABLY_CLIENT_ID",
  "Configuration",
  "Client ID the CLI acts as",
  "Any client ID except an empty string or `*`",
  "A stable ID generated once per install",
  "`--client-id` CLI flag > **`ABLY_CLIENT_ID`** > `client.id` in config > generated default",
  ["channels", "rooms", "spaces", "connections", "bench", "logs", "auth"],
  "Set the client ID every data plane command acts as under API key auth, so a machine or CI job keeps one identity across runs.",
  new Example([
    `export ABLY_CLIENT_ID="deploy-bot"`,
    `ably channels publish my-channel hello`,
  ]),
  [
    new DetailSection("Token authentication", [
      {
        kind: "paragraph",
        text: "Ignored when `ABLY_TOKEN` is set — the client ID comes from the token — unless the token is a JWT whose client ID is `*`. A wildcard token lets its holder choose, so the CLI acts as `ABLY_CLIENT_ID` (or `--client-id`).",
      },
    ]),
  ],
);

const ABLY_CLI_CONFIG_DIR = new EnvVarEntry(
  "ABLY_CLI_CONFIG_DIR",
  "Configuration",
  "Custom config directory",
  "Directory path",
  "~/.ably",
  null,
  ["all commands"],
  "Override the directory where the CLI stores its configuration file.",
  new Example([
    `export ABLY_CLI_CONFIG_DIR="/path/to/custom/config"`,
    `ably accounts login`,
  ]),
  [],
);

const ABLY_HISTORY_FILE = new EnvVarEntry(
  "ABLY_HISTORY_FILE",
  "Configuration",
  "Custom history file location",
  "File path",
  "~/.ably/history",
  null,
  ["ably interactive"],
  "Override the location of the interactive mode command history file.",
  new Example([
    `export ABLY_HISTORY_FILE="/path/to/custom/history"`,
    `ably interactive`,
  ]),
  [
    new DetailSection("", [
      {
        kind: "note",
        text: "Defaults to `~/.ably/history`; only set this to use a custom location.",
      },
    ]),
  ],
);

const ABLY_CLI_DEFAULT_DURATION = new EnvVarEntry(
  "ABLY_CLI_DEFAULT_DURATION",
  "Behavioral Control",
  "Auto-exit long-running commands (seconds)",
  'Number (seconds). Value <= 0 is treated as "run forever".',
  "None (forever)",
  "`--duration` flag > **`ABLY_CLI_DEFAULT_DURATION`** > run forever",
  ["subscribe", "stream", "enter", "set", "acquire"],
  "Auto-exit long-running commands after N seconds.",
  new Example([
    `ABLY_CLI_DEFAULT_DURATION=30 ably channels subscribe my-channel`,
  ]),
  [],
);

const ABLY_CONNECT_TIMEOUT = new EnvVarEntry(
  "ABLY_CONNECT_TIMEOUT",
  "Behavioral Control",
  "Give up connecting after N seconds",
  "Whole number of seconds, 1 or more",
  "None (wait while the SDK retries)",
  "`--connect-timeout` flag > **`ABLY_CONNECT_TIMEOUT`** > wait while the SDK retries",
  ["subscribe", "enter", "set", "acquire", "connections test"],
  "Limit how long commands that open a realtime connection spend connecting to Ably.",
  new Example([`ABLY_CONNECT_TIMEOUT=30 ably channels subscribe my-channel`]),
  [
    new DetailSection("Behaviour", [
      {
        kind: "paragraph",
        text: "Without it, a command keeps waiting while the SDK retries, warning on each disconnect, until the connection fails for good or you press Ctrl+C. With it, the command gives up after N seconds and reports the last reason the SDK gave for not connecting.",
      },
      {
        kind: "note",
        text: "Covers only connecting. Once connected, `--duration` controls how long a command keeps running.",
      },
    ]),
  ],
);

const ABLY_CLI_NON_INTERACTIVE = new EnvVarEntry(
  "ABLY_CLI_NON_INTERACTIVE",
  "Behavioral Control",
  'Auto-confirm "Did you mean?" prompts',
  '`"true"`',
  "Not set",
  null,
  ["all commands"],
  "Skip confirmation prompts for non-interactive/automated use.",
  new Example([
    `export ABLY_CLI_NON_INTERACTIVE=true`,
    `ably chanels publish my-channel "Hello"`,
  ]),
  [
    new DetailSection("Scope", [
      {
        kind: "paragraph",
        text: "Only auto-confirms `Did you mean...?` suggestions for mistyped commands and topic-command disambiguation.",
      },
      {
        kind: "important",
        text: "Does **not** skip prompts for destructive operations — those still require the `--force` flag. Output formatting, spinners, and other interactive features are also unaffected.",
      },
    ]),
  ],
);

const ABLY_TELEMETRY = new EnvVarEntry(
  "ABLY_TELEMETRY",
  "Behavioral Control",
  "Control the agent fields sent in `Ably-Agent`",
  '`"log"` to print instead of sending; any value other than `"true"` or `"1"` turns it off',
  "Not set (fields are sent)",
  "`DO_NOT_TRACK` (any value but `0` or `false`) > **`ABLY_TELEMETRY`**",
  ["all commands"],
  "Stop the CLI adding the coding agent's name and whether the run is interactive to the `Ably-Agent` header it sends with every request.",
  new Example([`ABLY_TELEMETRY=log ably apps list`]),
  [
    new DetailSection("What is sent", [
      {
        kind: "paragraph",
        text: "By default the CLI adds `agent/<name>` when it runs under a coding agent such as Claude Code, Cursor, Codex or Gemini CLI, and `interactive/true` or `interactive/false`, for example `ably-cli/2.0.1 agent/claude interactive/false`. Commands that use an Ably SDK also send the SDK and Node.js versions, as they did before. The two fields never include prompts, file contents, paths or other environment variable values.",
      },
      {
        kind: "note",
        text: "With `false`, or any value other than `true`, `1` or `log`, the two fields are left out. `DO_NOT_TRACK` set to any value other than `0` or `false` does the same. With `log` the CLI prints the fields it would add to stderr and leaves them out.",
      },
    ]),
  ],
);

const ABLY_ENDPOINT = new EnvVarEntry(
  "ABLY_ENDPOINT",
  "Host Override",
  "Override Realtime/REST API endpoint",
  "Routing policy ID (e.g. `main`), `nonprod:<id>`, or a hostname or IP address (passed to the SDK's `endpoint` option as-is)",
  "SDK default",
  "`--url` > `--endpoint` > `ABLY_URL` > **`ABLY_ENDPOINT`** > account config endpoint > SDK default",
  ["channels", "rooms", "spaces", "connections", "bench", "logs"],
  "Override the Ably Realtime/REST API endpoint for all data plane commands.",
  new Example([
    `export ABLY_ENDPOINT="custom-endpoint.example.com"`,
    `ably channels publish my-channel "Hello"`,
  ]),
  [
    new DetailSection("Endpoint only", [
      {
        kind: "paragraph",
        text: "Sets the **endpoint only**, with the SDK default port and TLS. A profile's port and TLS setting are not used, so a local profile's `localhost:8081` without TLS doesn't carry over to another server. The `--endpoint` flag (alias `--host`) does the same for a single command.",
      },
      {
        kind: "important",
        text: "To set host, port and TLS together — what pointing at a local server needs — use `ABLY_URL` instead.",
      },
    ]),
  ],
);

const ABLY_URL = new EnvVarEntry(
  "ABLY_URL",
  "Host Override",
  "Route Realtime/REST API calls to a URL",
  "Full URL, e.g. `http://localhost:8081` (scheme optional for loopback hosts)",
  "SDK default",
  "`--url` > `--endpoint` > **`ABLY_URL`** > `ABLY_ENDPOINT` > account config endpoint > SDK default",
  ["channels", "rooms", "spaces", "connections", "bench", "logs"],
  "Point all data plane commands at a specific server, typically one running locally.",
  new Example([
    `export ABLY_URL="http://localhost:8081"`,
    `export ABLY_API_KEY="appId.keyId:keySecret"`,
    `ably channels publish my-channel "Hello"`,
  ]),
  [
    new DetailSection("Behaviour", [
      {
        kind: "paragraph",
        text: "Sets host, port and TLS in one value, unlike `ABLY_ENDPOINT` which sets only the host. A missing scheme defaults to `http` for loopback hosts and `https` otherwise, so `localhost:8081` and `http://localhost:8081` are equivalent.",
      },
      {
        kind: "paragraph",
        text: "The URL must not include a path — Ably routes by host, so a path would be silently discarded.",
      },
      {
        kind: "important",
        text: "For repeated use, `ably accounts login --local --url http://localhost:8081` stores the same routing as a profile so no environment variable is needed.",
      },
    ]),
  ],
);

const AUTH_RESOLUTION_ORDER = new CrossCuttingSection(
  "Authentication Resolution Order",
  [
    {
      kind: "paragraph",
      text: "Data plane commands (channels, rooms, spaces, etc.):",
    },
    {
      kind: "numbered",
      items: [
        "`ABLY_TOKEN` environment variable (token auth)",
        "`ABLY_API_KEY` environment variable (API key auth)",
        "API key from logged-in account configuration (`~/.ably/config`)",
        "Interactive prompt to select app and key (requires `ABLY_ACCESS_TOKEN` or logged-in account)",
      ],
    },
    {
      kind: "paragraph",
      text: "Control API commands (accounts, apps, auth keys, etc.):",
    },
    {
      kind: "numbered",
      items: [
        "`ABLY_ACCESS_TOKEN` environment variable",
        "Access token from logged-in account configuration (`~/.ably/config`)",
      ],
    },
    { kind: "paragraph", text: "Login bypass summary:" },
    {
      kind: "table",
      headers: ["Variable", "What it bypasses", "Error on invalid credential"],
      rows: [
        [
          "`ABLY_API_KEY`",
          "Skips interactive app/key selection. App ID extracted from key.",
          '"Invalid API key. Ensure you have a valid key configured." (40100)',
        ],
        [
          "`ABLY_TOKEN`",
          "Skips interactive app/key selection. Token passed directly to SDK.",
          '"Invalid token. Please provide a valid Ably Token or JWT." (40100)',
        ],
        [
          "`ABLY_ACCESS_TOKEN`",
          "Skips account config lookup. Token used as bearer token for Control API.",
          "HTTP 401 from Control API",
        ],
      ],
    },
    { kind: "paragraph", text: "When any auth env var is set:" },
    {
      kind: "bullets",
      items: [
        "The account/app info banner is suppressed",
        "No `~/.ably/` config files are required",
      ],
    },
  ],
);

const ONE_SHOT_USAGE = new CrossCuttingSection(
  "Running Commands Without Login (One-Shot Usage)",
  [
    {
      kind: "paragraph",
      text: 'Environment variables enable "one-shot" command execution without any prior login, config files, or interactive prompts:',
    },
    {
      kind: "code",
      lines: [
        "# Data plane: publish with no setup",
        `ABLY_API_KEY="appId.keyId:keySecret" ably channels publish my-channel "Hello"`,
        "",
        "# Token auth: issue and use in one line",
        `ABLY_TOKEN="$(ABLY_API_KEY='appId.keyId:keySecret' ably auth issue-ably-token --token-only)" ably channels subscribe my-channel`,
        "",
        "# Control API: manage apps with no login",
        `ABLY_ACCESS_TOKEN="your-access-token" ably apps list --json`,
        "",
        "# Fully contextless: combine auth + app + non-interactive",
        `export ABLY_ACCESS_TOKEN="your-access-token"`,
        `export ABLY_APP_ID="your-app-id"`,
        `export ABLY_CLI_NON_INTERACTIVE=true`,
        `ably auth keys list --json`,
      ],
    },
  ],
);

const CICD_USAGE = new CrossCuttingSection("CI/CD Usage", [
  {
    kind: "paragraph",
    text: "Environment variables are the recommended authentication method for CI/CD pipelines:",
  },
  {
    kind: "code",
    lines: [
      "# GitHub Actions: store secrets in repository settings",
      `ABLY_API_KEY="\${{ secrets.ABLY_API_KEY }}" ably channels publish deploy-notifications "Deployment v1.2.3 complete"`,
      `ABLY_ACCESS_TOKEN="\${{ secrets.ABLY_ACCESS_TOKEN }}" ably apps list --json`,
      "",
      "# Combine with duration for scripted subscribe",
      `ABLY_API_KEY="\${{ secrets.ABLY_API_KEY }}" ABLY_CLI_DEFAULT_DURATION=10 ably channels subscribe my-channel --json`,
      "",
      "# Comprehensive workflow-level setup",
      `export ABLY_ACCESS_TOKEN="\${{ secrets.ABLY_ACCESS_TOKEN }}"`,
      `export ABLY_APP_ID="my-production-app"`,
      `export ABLY_CLI_NON_INTERACTIVE=true`,
      `ably auth keys list --json`,
    ],
  },
]);

const COMMANDS_BY_AUTH_TYPE = new CrossCuttingSection("Commands by Auth Type", [
  { kind: "paragraph", text: "Data Plane (`ABLY_API_KEY` / `ABLY_TOKEN`):" },
  {
    kind: "table",
    headers: ["Command group", "Subcommands"],
    rows: [
      [
        "`channels`",
        "publish, subscribe, list, history, occupancy, inspect, presence, annotations",
      ],
      ["`rooms`", "messages, presence, typing, reactions, occupancy"],
      ["`spaces`", "locks, cursors, members, locations, occupancy"],
      ["`connections`", "test"],
      ["`bench`", "publish, subscribe"],
      ["`logs`", "channel-lifecycle, connection-lifecycle, push"],
      ["`auth`", "issue-ably-token, issue-jwt-token, revoke-token"],
    ],
  },
  { kind: "paragraph", text: "Control API (`ABLY_ACCESS_TOKEN`):" },
  {
    kind: "table",
    headers: ["Command group", "Subcommands"],
    rows: [
      ["`accounts`", "login, switch, list, current, logout"],
      ["`apps`", "list, create, delete, update, current, switch"],
      ["`auth keys`", "list, create, update, revoke, switch, current, get"],
      ["`integrations`", "list, create, delete, update"],
      ["`queues`", "list, create, delete"],
      ["`push`", "device registrations, channel subscriptions, config"],
      ["`stats`", "app, account"],
    ],
  },
  { kind: "paragraph", text: "Hybrid:" },
  {
    kind: "paragraph",
    text: "Any data plane command when no API key is configured triggers the interactive app/key selection flow, which uses `ABLY_ACCESS_TOKEN` (or a logged-in account) to call the Control API.",
  },
]);

export const ENV_VARS_DATA: EnvVarsData = new EnvVarsData(
  {
    lede: "The Ably CLI supports environment variables for authentication and configuration. These bypass the `ably login` workflow and are useful in scripts, CI/CD pipelines, and automated workflows.",
    note: "The CLI does not automatically load `.env` files. Set them in your shell or CI.",
    prerequisites: [
      {
        label: "Data plane commands",
        commands: [
          "channels",
          "rooms",
          "spaces",
          "connections",
          "bench",
          "logs",
          "auth",
        ],
        authVars: ["ABLY_API_KEY", "ABLY_TOKEN"],
      },
      {
        label: "Control API commands",
        commands: [
          "accounts",
          "apps",
          "auth keys",
          "integrations",
          "queues",
          "push",
          "stats",
        ],
        authVars: ["ABLY_ACCESS_TOKEN"],
      },
    ],
  },
  [
    ABLY_API_KEY,
    ABLY_TOKEN,
    ABLY_ACCESS_TOKEN,
    ABLY_URL,
    ABLY_ENDPOINT,
    ABLY_APP_ID,
    ABLY_CLIENT_ID,
    ABLY_CLI_CONFIG_DIR,
    ABLY_HISTORY_FILE,
    ABLY_CLI_DEFAULT_DURATION,
    ABLY_CONNECT_TIMEOUT,
    ABLY_CLI_NON_INTERACTIVE,
    ABLY_TELEMETRY,
  ],
  {
    authResolutionOrder: AUTH_RESOLUTION_ORDER,
    oneShotUsage: ONE_SHOT_USAGE,
    cicdUsage: CICD_USAGE,
    commandsByAuthType: COMMANDS_BY_AUTH_TYPE,
  },
  [
    new RelatedLink(
      "Authentication overview",
      "https://ably.com/docs/auth",
      "API key format, basic vs token auth, and security guidance",
    ),
    new RelatedLink(
      "API keys",
      "https://ably.com/docs/platform/account/app/api",
      "Create and manage API keys in the dashboard",
    ),
    new RelatedLink(
      "Token authentication",
      "https://ably.com/docs/auth/token",
      "Token auth flows, TTL limits, and token refresh",
    ),
    new RelatedLink(
      "JWTs",
      "https://ably.com/docs/auth/token/jwt",
      "JWT creation, claims, channel-scoped claims, and per-connection rate limits",
    ),
    new RelatedLink(
      "Capabilities",
      "https://ably.com/docs/auth/capabilities",
      "Capability operations and wildcard syntax for keys and tokens",
    ),
    new RelatedLink(
      "Access tokens",
      "https://ably.com/docs/platform/account/access-tokens",
      "Create, manage, rotate, and revoke access tokens for the Control API and CLI",
    ),
    new RelatedLink(
      "Control API",
      "https://ably.com/docs/platform/account/control-api",
      "Control API authentication and usage reference",
    ),
    new RelatedLink(
      "Ably CLI",
      "https://ably.com/docs/platform/tools/cli",
      "Official CLI documentation including authentication setup",
    ),
  ],
);
