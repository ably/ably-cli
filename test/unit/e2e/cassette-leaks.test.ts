import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

// Committed cassettes are public, so a re-record must never add personal data,
// whichever proxy wrote it.
const ROOTS = ["../../e2e/cassettes", "../../e2e/web-cli/cassettes"].map((r) =>
  path.resolve(import.meta.dirname, r),
);
const EMAIL = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
const IPV4 = /(?<![\d.])(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g;
const SAFE_EMAIL = "user@example.com";

function isPublicIp(ip: string): boolean {
  const [a, b] = ip.split(".").map(Number);
  if (a === 10 || a === 127 || a === 0) return false;
  if (a === 192 && b === 168) return false;
  if (a === 172 && b! >= 16 && b! <= 31) return false;
  return true;
}

function cassetteFiles(): string[] {
  return ROOTS.flatMap((root) =>
    fs
      .readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".json"))
      .map((file) => path.join(root, file)),
  );
}

export function findLeaks(text: string): string[] {
  const emails = (text.match(EMAIL) ?? []).filter((e) => e !== SAFE_EMAIL);
  const ips = (text.match(IPV4) ?? []).filter((ip) => isPublicIp(ip));
  return [...new Set([...emails, ...ips])];
}

describe("committed cassettes", () => {
  it("are found", () => {
    expect(cassetteFiles().length).toBeGreaterThan(0);
  });

  it("hold no email addresses or public IPs", () => {
    const leaks = cassetteFiles().flatMap((file) =>
      findLeaks(fs.readFileSync(file, "utf8")).map(
        (leak) => `${path.relative(process.cwd(), file)}: ${leak}`,
      ),
    );
    expect(leaks).toEqual([]);
  });

  it("would catch an email or a public IP", () => {
    expect(
      findLeaks(
        '{"name":"token for a.b@corp.io","ip":"203.0.113.9","v":"1.2.3"}',
      ),
    ).toEqual(["a.b@corp.io", "203.0.113.9"]);
    expect(findLeaks(`${SAFE_EMAIL} 127.0.0.1 10.1.2.3`)).toEqual([]);
  });
});
