// Checks a packed tarball before it is published. Anything not known to be safe
// fails (docs/decisions/0002-publish-only-a-checked-tarball.md).
//
// Usage: node scripts/check-package-contents.mjs <tarball> [package-directory]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { entries } from "tar";

const BUILT_FILE = /^dist\/.+\.(?:js|mjs|d\.ts|d\.mts|map)$/;
const GENERATED_FILES = new Set(["dist/package.json", "oclif.manifest.json"]);
// pnpm rewrites package.json when it packs, so its content never matches git.
const REWRITTEN_FILES = new Set(["package.json"]);
// pnpm copies the root licence into a workspace package that has none.
const INHERITED_FILES = new Set(["LICENSE"]);

const SECRETS = {
  "Ably API key": /(?<![\w.-])[\w-]{6}\.[\w-]{6}:[\w-]{20,}/,
  JWT: /eyJ[\w-]{8,}\.eyJ[\w-]{8,}\.[\w-]{10,}/,
  "AWS access key": /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  "GitHub token": /\b(?:gh[oprsu]_\w{30,}|github_pat_\w{30,})/,
  "npm token": /\bnpm_\w{36}\b/,
  "Slack token": /\bxox[abprs]-[\w-]{10,}/,
  "private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----\s+[\w+/]{20}/,
};

/** The id git gives a file with this content. */
export function gitBlobId(content) {
  return createHash("sha1")
    .update(`blob ${content.length}\0`)
    .update(content)
    .digest("hex");
}

/**
 * @param {{ name: string, content: Buffer, type?: string }[]} files paths relative to the package root
 * @param {Map<string, string>} committed path to git blob id
 * @returns {string[]} one line per problem, never including a secret's value
 */
export function findProblems(files, committed) {
  if (files.length === 0) return ["the tarball is empty"];

  const problems = [];
  for (const { name, content, type = "File" } of files) {
    if (type !== "File") {
      problems.push(`${name}: is a ${type}, only plain files are allowed`);
      continue;
    }

    if (name.split("/").some((part) => part.startsWith("."))) {
      problems.push(`${name}: hidden files are never published`);
    } else if (!BUILT_FILE.test(name) && !GENERATED_FILES.has(name)) {
      if (!committed.has(name)) {
        problems.push(`${name}: is not committed to git`);
      } else if (
        !REWRITTEN_FILES.has(name) &&
        committed.get(name) !== gitBlobId(content)
      ) {
        problems.push(`${name}: differs from the committed version`);
      }
    }

    const text = content.toString("utf8");
    for (const [kind, pattern] of Object.entries(SECRETS)) {
      if (pattern.test(text)) problems.push(`${name}: contains a ${kind}`);
    }
  }
  return problems;
}

export async function readTarball(file) {
  const files = [];
  for await (const entry of entries(await readFile(file))) {
    if (entry.type === "Directory") continue;
    files.push({
      name: entry.path.replace(/^package\//, ""),
      content: Buffer.from(await entry.bytes()),
      type: entry.type,
    });
  }
  return files;
}

function committedFiles(directory) {
  const tree = execFileSync("git", ["ls-tree", "-r", "-z", "HEAD"], {
    cwd: directory,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Map(
    tree
      .split("\0")
      .filter(Boolean)
      .map((line) => {
        const [meta, name] = line.split("\t");
        return [name, meta.split(" ")[2]];
      }),
  );
}

async function main([tarball, directory = "."]) {
  if (!tarball) throw new Error("Pass the tarball to check");

  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: directory,
    encoding: "utf8",
  }).trim();
  const committed = committedFiles(directory);
  if (path.resolve(directory) !== root) {
    const fromRoot = committedFiles(root);
    for (const name of INHERITED_FILES) {
      if (!committed.has(name) && fromRoot.has(name))
        committed.set(name, fromRoot.get(name));
    }
  }

  const files = await readTarball(tarball);
  const problems = findProblems(files, committed);
  if (problems.length > 0) {
    console.error(`Do not publish ${path.basename(tarball)}:`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
    return;
  }
  console.log(`${path.basename(tarball)}: ${files.length} files checked, safe`);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main(process.argv.slice(2));
}
