// Compares the shape of two Web CLI cassette directories: the committed one
// and a fresh recording. Shape is the order of control message types, client
// frame kinds and close codes, with PTY output runs collapsed (chunking
// varies). Exits 1 when a shape moved.
// See docs/decisions/0001-record-and-replay-control-api-e2e.md, "Web CLI".
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CONTROL_PREFIX = "\u0000\u0000ABLY_CTRL:";

function describeServerFrame(event) {
  const text =
    event.encoding === "base64"
      ? Buffer.from(event.data, "base64").toString("utf8")
      : event.data;
  if (!text.startsWith(CONTROL_PREFIX)) return "server output";
  try {
    const message = JSON.parse(text.slice(CONTROL_PREFIX.length));
    const detail = message.payload ? `:${message.payload}` : "";
    return `server ${message.type}${detail}`;
  } catch {
    return "server control (unparsed)";
  }
}

/** One line per step of one connection, e.g. "#0 client auth". */
export function timelineShape(events) {
  const steps = [];
  for (const event of events) {
    let step;
    switch (event.type) {
      case "open": {
        step = "open";
        break;
      }
      case "client": {
        step = `client ${event.kind}`;
        break;
      }
      case "server": {
        step = describeServerFrame(event);
        break;
      }
      default: {
        step = `close by ${event.by} ${event.code}`;
      }
    }
    const line = `#${event.connection} ${step}`;
    if (steps.at(-1) !== line) steps.push(line);
  }
  return steps;
}

function listCassettes(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs
    .readdirSync(directory)
    .filter((file) => file.endsWith(".json"))
    .toSorted();
}

/** Returns one line per difference, empty when the shapes match. */
export function compareTerminalCassettes(committedDirectory, freshDirectory) {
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
    const before = JSON.parse(fs.readFileSync(a, "utf8")).tests;
    const after = JSON.parse(fs.readFileSync(b, "utf8")).tests;
    for (const title of new Set([
      ...Object.keys(before),
      ...Object.keys(after),
    ])) {
      const x = JSON.stringify(timelineShape(before[title] ?? []));
      const y = JSON.stringify(timelineShape(after[title] ?? []));
      if (x !== y) changes.push(`${file}: ${title}`);
    }
  }
  return changes;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [committedDirectory, freshDirectory] = process.argv.slice(2);
  if (!committedDirectory || !freshDirectory) {
    console.error(
      "usage: compare-terminal-cassettes.mjs <committed-dir> <fresh-dir>",
    );
    process.exit(2);
  }
  const changes = compareTerminalCassettes(committedDirectory, freshDirectory);
  if (changes.length === 0) {
    console.log("Web CLI cassette shapes unchanged.");
    process.exit(0);
  }
  console.log(`Web CLI cassette shapes changed (${changes.length}):`);
  for (const change of changes) console.log(`- ${change}`);
  process.exit(1);
}
