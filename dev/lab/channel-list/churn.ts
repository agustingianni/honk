// How much a channel list changed between two snapshots from probe.ts.
//
//   bun churn.ts <older .listN.txt> <newer .listN.txt>
//
// Prints the minutes between the files (from their modification times), the
// channels added and removed, and how many kept channels changed their user
// count or topic.
import { readFileSync, statSync } from "node:fs";

const [olderPath, newerPath] = process.argv.slice(2);
if (!olderPath || !newerPath) {
  console.error("usage: bun churn.ts <older .listN.txt> <newer .listN.txt>");
  process.exit(2);
}

function load(path: string): Map<string, { users: number; topic: string }> {
  const out = new Map<string, { users: number; topic: string }>();
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = /^\S+ 322 \S+ (\S+) (\d+) :?(.*)$/.exec(line);
    if (m) out.set(m[1]!.toLowerCase(), { users: Number(m[2]), topic: m[3]! });
  }
  return out;
}

const older = load(olderPath);
const newer = load(newerPath);
const minutes = (statSync(newerPath).mtimeMs - statSync(olderPath).mtimeMs) / 60_000;
const added = [...newer.keys()].filter((k) => !older.has(k));
const removed = [...older.keys()].filter((k) => !newer.has(k));
const kept = [...older.keys()].filter((k) => newer.has(k));
const usersChanged = kept.filter((k) => older.get(k)!.users !== newer.get(k)!.users).length;
const topicChanged = kept.filter((k) => older.get(k)!.topic !== newer.get(k)!.topic).length;
const big = [...added.map((k) => newer.get(k)!), ...removed.map((k) => older.get(k)!)].filter((c) => c.users >= 10).length;

console.log(
  `${minutes.toFixed(1)} min apart: ${older.size} -> ${newer.size} channels; ` +
    `added ${added.length}, removed ${removed.length} (with 10 or more users: ${big}); ` +
    `user count changed ${usersChanged} (${((100 * usersChanged) / kept.length).toFixed(0)}%), topic changed ${topicChanged}`,
);
