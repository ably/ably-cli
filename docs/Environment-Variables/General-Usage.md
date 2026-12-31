# Environment Variables — General Usage

These environment variables are most commonly used during development as well as by end users in CI/CD pipelines, scripts, and production use.

> **Note:** The CLI does not automatically load `.env` files. Set environment variables in your shell, CI/CD configuration, or inline with your commands.

---

## Quick Reference

| Variable | Category | Purpose | Default |
| --- | --- | --- | --- |
| `ABLY_API_KEY` | Authentication | API key for data plane commands | None |
| `ABLY_TOKEN` | Authentication | Token/JWT for data plane commands | None |
| `ABLY_ACCESS_TOKEN` | Authentication | Access token for Control API commands | None |
| `ABLY_APP_ID` | App Selection | Default app for `--app` flag | None |
| `ABLY_CLIENT_ID` | Configuration | Client ID the CLI acts as | Generated once per install |
| `ABLY_CLI_CONFIG_DIR` | Configuration | Custom config directory | `~/.ably` |
| `ABLY_HISTORY_FILE` | Configuration | Custom history file location | `~/.ably/history` |
| `ABLY_CLI_DEFAULT_DURATION` | Behavior | Auto-exit long-running commands (seconds) | None (forever) |
| `ABLY_CLI_NON_INTERACTIVE` | Behavior | Auto-confirm "Did you mean?" prompts | Not set |
| `ABLY_TELEMETRY` | Behavior | `false`, or any value other than `true`, `1` or `log`, stops the agent fields in `Ably-Agent` (so does `DO_NOT_TRACK=1`); `log` prints them instead | Not set (fields are sent) |
| `ABLY_URL` | Host Override | Route Realtime/REST API calls to a URL | SDK default |
| `ABLY_ENDPOINT` | Host Override | Override Realtime/REST API endpoint (host only) | SDK default |

> For development, testing, debugging, and internal variables, see [Development Stage Usage](Development-Usage.md).
>
> For how `ABLY_CLIENT_ID`, `--client-id` and tokens decide which client ID the CLI acts as, and why the CLI always connects as a server for MAU billing, see [Client Identity](../Client-Identity.md).
