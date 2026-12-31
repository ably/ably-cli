![Ably CLI](images/cli-github.png)

---

# Ably CLI

[![npm version](https://badge.fury.io/js/@ably%2Fcli.svg)](https://badge.fury.io/js/@ably%2Fcli)
[![Node](https://img.shields.io/node/v/%40ably%2Fcli)](https://nodejs.org)
[![License](https://img.shields.io/npm/l/%40ably%2Fcli)](https://github.com/ably/ably-cli/blob/main/LICENSE)

The Ably CLI brings the full power of Ably to your terminal. You can use it to manage your Ably account and its resources, and to explore Ably's APIs and features.

The Ably CLI interacts with:

* The [Control API](https://ably.com/docs/platform/account/control-api) to manage your Ably account and applications.
* [Pub/Sub](https://ably.com/docs/basics) to publish and subscribe to messages in realtime.
* [Chat](https://ably.com/docs/chat) to send messages, display typing indicators and react to what's happening in a chat room.
* [Spaces](https://ably.com/docs/spaces) to enter spaces and register member locations.

## Installation

The Ably CLI is available as an NPM package. Install it using:

```shell
npm install -g @ably/cli
```

## Usage

For a list of all available commands, run:

```shell
ably help
```

Visit [the official Ably documentation](https://ably.com/docs/platform/tools/cli) for CLI login, features, and usage.

## What the CLI sends

Every request the CLI makes carries an `Ably-Agent` header with the CLI's version, for example `ably-cli/2.0.1`. It also adds two fields so Ably can tell setups done by coding agents from ones typed by hand:

* `agent/<name>` when the CLI runs under a coding agent such as Claude Code (`claude`), Cursor (`cursor`, `cursor-cli`), Codex (`codex`) or Gemini CLI (`gemini`). Detection uses [`@vercel/detect-agent`](https://www.npmjs.com/package/@vercel/detect-agent); an agent it doesn't recognise is sent as `other`.
* `interactive/true` or `interactive/false`: whether the CLI is running in a terminal. It's `false` when stdin or stdout isn't a terminal, or when `ABLY_CLI_NON_INTERACTIVE=true`.

For example: `ably-cli/2.0.1 agent/claude interactive/false`. Commands that use an Ably SDK also send the SDK and Node.js versions, as they did before. The two fields never include prompts, file contents, paths, project names or other environment variable values.

To stop sending the two fields, set `ABLY_TELEMETRY=false` or `DO_NOT_TRACK=1`. Any value of `ABLY_TELEMETRY` other than `true`, `1` or `log` also stops them. The rest of the header is sent as before. To see what would be added without sending it, set `ABLY_TELEMETRY=log`.

## Contributing

Please see [`CONTRIBUTING.md`](CONTRIBUTING.md) for the development workflow, testing requirements, and release process.

For development standards and coding conventions, see [`AGENTS.md`](AGENTS.md).
