// Compares the response *shapes* (keys and types, not values) of two cassette
// directories: the committed one and a fresh recording. Exits 1 when any
// shape moved, so the weekly live run knows to open a PR.
// See docs/decisions/0001-record-and-replay-control-api-e2e.md.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function shapeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    const items = [...new Set(value.map((v) => JSON.stringify(shapeOf(v))))]
      .toSorted()
      .map((s) => JSON.parse(s));
    return { array: items };
  }
  if (typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .toSorted()
        .map((k) => [k, shapeOf(value[k])]),
    );
  }
  return typeof value;
}

function listCassettes(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory, { recursive: true })
    .filter((f) => f.endsWith(".json"))
    .toSorted();
}

function shapesFor(file) {
  const { interactions } = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = new Map();
  for (const it of interactions) {
    const key = `${it.test} :: ${it.method} ${it.path.split("?")[0]}`;
    const shape = JSON.stringify({
      status: it.status,
      body: shapeOf(it.response),
    });
    out.set(key, [...(out.get(key) ?? []), shape]);
  }
  return out;
}

/** Returns one line per difference, empty when the shapes match. */
export function compareCassetteDirectories(committedDirectory, freshDirectory) {
  const changes = [];
  const files = new Set([
    ...listCassettes(committedDirectory),
    ...listCassettes(freshDirectory),
  ]);
  for (const file of [...files].toSorted()) {
    const a = path.join(committedDirectory, file);
    const b = path.join(freshDirectory, file);
    if (!fs.existsSync(a)) {
      changes.push(`${file}: new cassette`);
      continue;
    }
    if (!fs.existsSync(b)) {
      changes.push(`${file}: no longer recorded`);
      continue;
    }
    const before = shapesFor(a);
    const after = shapesFor(b);
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const x = JSON.stringify(before.get(key) ?? []);
      const y = JSON.stringify(after.get(key) ?? []);
      if (x !== y) changes.push(`${file}: ${key}`);
    }
  }
  return changes;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [committedDirectory, freshDirectory] = process.argv.slice(2);
  if (!committedDirectory || !freshDirectory) {
    console.error(
      "usage: compare-cassette-shapes.mjs <committed-dir> <fresh-dir>",
    );
    process.exit(2);
  }
  const changes = compareCassetteDirectories(
    committedDirectory,
    freshDirectory,
  );
  if (changes.length === 0) {
    console.log("Cassette shapes unchanged.");
    process.exit(0);
  }
  console.log(`Cassette shapes changed (${changes.length}):`);
  for (const c of changes) console.log(`- ${c}`);
  process.exit(1);
}
