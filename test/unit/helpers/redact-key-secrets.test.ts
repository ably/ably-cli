import { describe, it, expect } from "vitest";
import { redactKeySecrets } from "../../helpers/e2e-test-helper.js";

describe("redactKeySecrets", () => {
  it("masks a key secret in JSON output", () => {
    const line =
      '{"key":"appId1.keyId1:fakeSecretValue_123-abc","keyName":"appId1.keyId1","created":"2026-12-22T11:59:11.336Z"}';

    expect(redactKeySecrets(line)).toBe(
      '{"key":"appId1.keyId1:[REDACTED]","keyName":"appId1.keyId1","created":"2026-12-22T11:59:11.336Z"}',
    );
  });

  it("masks token flag values in a command", () => {
    expect(
      redactKeySecrets("bin/run.js channels list --access-token abc.def"),
    ).toBe("bin/run.js channels list --access-token [REDACTED]");
    expect(redactKeySecrets("bin/run.js --api-key=xyz")).toBe(
      "bin/run.js --api-key=[REDACTED]",
    );
  });

  it("leaves URLs and timestamps readable", () => {
    const text =
      "GET https://control.ably.net/v1/apps at 2026-12-22T11:59:11.336Z";

    expect(redactKeySecrets(text)).toBe(text);
  });
});
