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
* A local proxy (`test/helpers/e2e-control-proxy.ts`) sits in front of the CLI through `ABLY_CONTROL_HOST`. With `E2E_MODE=record` it forwards to the real API and writes one cassette per test file to `test/e2e/cassettes/`, with key secrets, tokens and emails removed. Otherwise it answers from the cassette and fails any test that makes a request it has no recording for.
* Data plane tests (channels, rooms, spaces, connections) stay live. Recording realtime traffic would mean recording message timing.
* The `E2E Live` workflow runs everything against the real APIs by hand and every Monday. It compares the shape (keys and types, not values) of each new response with the committed cassette and opens a PR when a shape moves.

### Consequences

* Good: PR CI makes no Control API calls, so it can't hit the rate limit, and the replayed files run in parallel in about a minute.
* Good: the replayed tests still run the real CLI binary end to end, only the network is stubbed.
* Bad: a change in how the API behaves without a change in shape is caught only by the weekly or manual live run. For example, the Control API once began expanding `"*"` into separate operations, which kept the shape and changed the values.
* Bad: a test that makes a new Control API call needs a re-record (`pnpm test:e2e:record`, or a manual `E2E Live` run with "update cassettes").
