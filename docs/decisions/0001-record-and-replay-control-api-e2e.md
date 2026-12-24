---
status: accepted
date: 2026-12-23
decision-makers: Luke Oliff
---

# Record and replay Control API traffic in E2E tests

## Context and Problem Statement

Every PR ran the whole E2E suite against one shared Ably account. Test files ran one after another to stay under the Control API rate limit, so the `e2e-cli` job took about 18 minutes. When several PRs ran at once, the account still hit `429 Too Many Requests` and every run failed. Forks and Dependabot PRs could not run E2E at all, because they don't get the secrets.

The Control API rarely changes shape. The tests that call it spend most of their time waiting on the network, not checking the CLI.

## Considered Options

* Record Control API traffic once and replay it in PR CI.
* Queue every E2E job on the shared account (PR #495).
* Split E2E into parallel jobs and keep every call live.

## Decision Outcome

Chosen option: record and replay, because it removes the rate limit from PR CI and needs no secrets there.

* Files that only call the Control API are listed in `CONTROL_E2E_FILES` in `vitest.config.ts` and run in the `e2e-control` project.
* A local proxy (`test/helpers/e2e-control-proxy.ts`) sits in front of the CLI through `ABLY_CONTROL_HOST`. With `E2E_MODE=record` it forwards to the real API and writes one cassette per test file to `test/e2e/cassettes/`, with key secrets, tokens and email addresses (in any field) removed. Otherwise it answers from the cassette and fails any test that makes a request it has no recording for.
* Data plane tests (channels, rooms, spaces, connections, push, tokens) are replayed too. A second proxy (`test/helpers/e2e-data-proxy.ts`) sits behind `ABLY_URL`, which routes REST and realtime to one port, and the test's own SDK clients use the same address. It records one ordered timeline per file in `test/e2e/cassettes/data/`: HTTP requests and responses, WebSocket opens, client frames, server frames and closes, decoded from msgpack. Key and token query params are never stored.
* Replay can't use the clock, because a message published over REST by one process arrives as a frame on another's socket. Instead it releases each recorded response or server frame once every input recorded before it has arrived. Inputs match loosely: connections by order and query, frames by connection and action, requests by path. Names this run generated (channels, client IDs) replace the recorded ones everywhere. A recorded input that never arrives is skipped after 2 seconds once a later input has arrived, or after 10 seconds otherwise, so replay can't deadlock. A live input with no recording fails the test, except the server's usual reply goes back for a repeat of a frame the connection already sent (a timer firing more often) and for extra frames from a process the recording shows was killed (it got further before the kill).
* Web CLI: the Playwright tests replay terminal server traffic the same way. Global setup starts a WebSocket proxy (`test/e2e/web-cli/terminal-replay-proxy.ts`) and hands the app its URL as `serverUrl`; a test fixture tags each socket with a cookie naming the test. With `E2E_MODE=record` it forwards to the real terminal server and writes one timeline per test to `test/e2e/web-cli/cassettes/`, with the signed config, signature, key secret and tokens removed. Otherwise it sends each recorded server frame once the client frames recorded before it have arrived (moving on after a stall timeout), and fails a test whose client sends frames it has no recording for. The rate limit test stays live only. `test/e2e/web-cli/compare-terminal-cassettes.mjs` compares the protocol shape of two recordings.
* The `E2E Live` workflow runs everything against the real APIs by hand and every Monday. It compares the shape (keys and types, not values) of each new response with the committed cassette and opens a PR when a shape moves.

### Consequences

* Good: PR CI makes no Control API or data plane calls, so it can't hit the rate limit, and the replayed files run in parallel.
* Good: the replayed tests still run the real CLI binary end to end, only the network is stubbed.
* Bad: a change in how the API behaves without a change in shape is caught only by the weekly or manual live run. For example, the Control API once began expanding `"*"` into separate operations, which kept the shape and changed the values.
* Bad: replay releases recorded frames as soon as their inputs arrive, so it shows nothing about timing, and recorded timestamps are from the recording day.
* Bad: a test that makes a new Control API or data plane call needs a re-record (`pnpm test:e2e:record`, or a manual `E2E Live` run with "update cassettes").
