import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, it, expect } from "vitest";
import {
  findProblems,
  gitBlobId,
  readTarball,
} from "../../../scripts/check-package-contents.mjs";

const file = (name: string, text = "content") => ({
  name,
  content: Buffer.from(text),
});
const committed = (...files: { name: string; content: Buffer }[]) =>
  new Map(files.map((f) => [f.name, gitBlobId(f.content)]));

// Joined at runtime so secret scanners don't flag this file.
const ABLY_KEY = ["aaaaaa.bbbbbb", "c".repeat(43)].join(":");
const JWT = ["eyJ" + "a".repeat(20), "eyJ" + "b".repeat(20), "c".repeat(43)];

describe("check-package-contents", () => {
  it("passes committed files and build output", () => {
    const readme = file("README.md");
    expect(
      findProblems(
        [readme, file("dist/src/index.js"), file("oclif.manifest.json")],
        committed(readme),
      ),
    ).toEqual([]);
  });

  it("matches the blob id git computes", () => {
    expect(gitBlobId(Buffer.from("hello\n"))).toBe(
      "ce013625030ba8dba906f756967f9e9ca394464a",
    );
  });

  it.each([".env", "examples/web-cli/.env", "dist/.env", ".aws/credentials"])(
    "rejects %s even when it is committed",
    (name) => {
      const hidden = file(name);
      expect(findProblems([hidden], committed(hidden))).toEqual([
        `${name}: hidden files are never published`,
      ]);
    },
  );

  it("rejects a file that git doesn't know about", () => {
    expect(findProblems([file("bin/local.json")], new Map())).toEqual([
      "bin/local.json: is not committed to git",
    ]);
  });

  it("rejects a committed file that was changed locally", () => {
    expect(
      findProblems(
        [file("bin/run.js", "edited")],
        committed(file("bin/run.js", "original")),
      ),
    ).toEqual(["bin/run.js: differs from the committed version"]);
  });

  it("rejects unexpected file types in dist", () => {
    expect(findProblems([file("dist/config.json")], new Map())).toHaveLength(1);
  });

  it("rejects links", () => {
    expect(
      findProblems([{ ...file("dist/a.js"), type: "SymbolicLink" }], new Map()),
    ).toHaveLength(1);
  });

  it.each([
    ["Ably API key", ABLY_KEY],
    ["JWT", JWT.join(".")],
  ])("rejects a %s in build output without printing it", (kind, secret) => {
    const problems = findProblems(
      [file("dist/src/index.js", `const x = "${secret}";`)],
      new Map(),
    );
    expect(problems).toEqual([`dist/src/index.js: contains a ${kind}`]);
    expect(problems.join("\n")).not.toContain(secret);
  });

  it("rejects an empty tarball", () => {
    expect(findProblems([], new Map())).toHaveLength(1);
  });

  it("finds a .env in a real tarball", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "check-package-"));
    try {
      await mkdir(path.join(dir, "package/examples"), { recursive: true });
      await writeFile(path.join(dir, "package/examples/.env"), "A=1\n");
      const tarball = path.join(dir, "package.tgz");
      execFileSync("tar", ["-czf", tarball, "-C", dir, "package"]);

      // macOS tar adds "._" files of its own, so other problems can be listed.
      expect(findProblems(await readTarball(tarball), new Map())).toContain(
        "examples/.env: hidden files are never published",
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
