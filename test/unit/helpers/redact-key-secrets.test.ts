import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  displayTestFailureDebugOutput,
  redactKeySecrets,
  redactTaskErrors,
  resetTestTracking,
  trackTestCommand,
  trackTestOutputFile,
} from "../../helpers/e2e-test-helper.js";

const SECRET = "fakeSecretValue_123-abcDEF456ghi";
const KEY = `appId1.keyId1:${SECRET}`;
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.c2lnbmF0dXJlLXZhbHVl";
const ABLY_TOKEN = "appId1.HUqOCgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

describe("redactKeySecrets", () => {
  it("masks a key secret in JSON output", () => {
    const line = `{"key":"${KEY}","keyName":"appId1.keyId1","created":"2026-12-22T11:59:11.336Z"}`;

    expect(redactKeySecrets(line)).toBe(
      '{"key":"appId1.keyId1:[REDACTED]","keyName":"appId1.keyId1","created":"2026-12-22T11:59:11.336Z"}',
    );
  });

  it("masks a key secret vitest cut short", () => {
    expect(
      redactKeySecrets(`expected '{"key":"appId1.keyId1:fakeSecretV…'`),
    ).toBe(`expected '{"key":"appId1.keyId1:[REDACTED]…'`);
  });

  it("masks token flag values in a command", () => {
    expect(
      redactKeySecrets("bin/run.js channels list --access-token abc.def"),
    ).toBe("bin/run.js channels list --access-token [REDACTED]");
    expect(redactKeySecrets("bin/run.js --api-key=xyz")).toBe(
      "bin/run.js --api-key=[REDACTED]",
    );
  });

  it("masks issued tokens", () => {
    expect(redactKeySecrets(`Token: ${JWT}`)).toBe("Token: [REDACTED]");
    expect(redactKeySecrets(`Token: ${ABLY_TOKEN}`)).toBe(
      "Token: appId1.[REDACTED]",
    );
    expect(
      redactKeySecrets('{"token":{"value":"opaque-token-value-0123456789"}}'),
    ).toBe('{"token":{"value":"[REDACTED]"}}');
  });

  it("leaves URLs, ports, file:line and timestamps readable", () => {
    const text =
      "GET https://control.ably.net:443/v1/apps at 2026-12-22T11:59:11.336Z from e2e-test-helper.ts:812 via localhost.test:8080";

    expect(redactKeySecrets(text)).toBe(text);
  });
});

describe("redactTaskErrors", () => {
  it("masks secrets in a failed test's message, stack and diff", () => {
    const errors = [
      { message: `expected '${KEY}'`, stack: `at ${KEY}`, diff: `+ ${KEY}` },
    ];
    redactTaskErrors(errors);

    expect(JSON.stringify(errors)).not.toContain(SECRET);
  });
});

describe("displayTestFailureDebugOutput", () => {
  afterEach(() => {
    resetTestTracking();
    vi.restoreAllMocks();
  });

  it("prints commands, output and files with secrets masked", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redact-"));
    const file = path.join(dir, "out.txt");
    fs.writeFileSync(file, `created ${KEY}\n`);
    trackTestOutputFile(file);
    trackTestCommand(`bin/run.js auth keys get --token ${JWT}`, file, {
      exitCode: 1,
      stdout: `{"key":"${KEY}"}`,
      stderr: `Error for ${KEY}`,
    });
    const printed: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      printed.push(args.map(String).join(" "));
    });

    await displayTestFailureDebugOutput("t");

    const all = printed.join("\n");
    expect(all).toContain("keyId1:[REDACTED]");
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain(JWT);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
