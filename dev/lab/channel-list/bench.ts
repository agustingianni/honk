// What a channel list costs inside honk: parse, memory, search per key, cache.
// Reads the raw 322 lines that probe.ts saved. See README.md.
//
//   bun bench.ts <dir with *.list0.txt>
//
// It measures every list in the directory together ("all"), the largest one
// alone, and synthetic lists of 100,000 and 500,000 channels made by renaming
// copies of the real ones.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LineFramer, decodeLine } from "../../../src/irc/protocol/framer.ts";
import { parseMessage } from "../../../src/irc/protocol/message.ts";
import { fuzzyMatch, rankMatches } from "../../../src/ui/fuzzy.ts";

const dir = process.argv[2];
if (!dir) {
  console.error("usage: bun bench.ts <dir with *.list0.txt>");
  process.exit(2);
}

interface Entry {
  name: string;
  users: number;
  topic: string;
  /** The topic in lowercase, made once, for the substring search. */
  lowerTopic: string;
}

const real = new Map<string, string[]>();
for (const file of readdirSync(dir).filter((f) => f.endsWith(".list0.txt"))) {
  const lines = readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean);
  if (lines.length > 100) real.set(file.replace(".list0.txt", ""), lines);
}
if (real.size === 0) {
  console.error(`no *.list0.txt with more than 100 lines in ${dir}`);
  process.exit(1);
}
const all = [...real.values()].flat();
const largest = [...real.entries()].sort((a, b) => b[1].length - a[1].length)[0]!;

/** n lines: the real ones, then copies with "-1", "-2"... added to the channel name. */
function synthetic(n: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const line = all[i % all.length]!;
    const copy = Math.floor(i / all.length);
    out.push(copy ? line.replace(/ 322 (\S+) (\S+)/, ` 322 $1 $2-${copy}`) : line);
  }
  return out;
}

/** The lines as a socket would deliver them, through honk's framer and parser. */
function parse(lines: string[]): Entry[] {
  const bytes = new TextEncoder().encode(lines.join("\r\n") + "\r\n");
  const framer = new LineFramer();
  const out: Entry[] = [];
  for (let at = 0; at < bytes.length; at += 16384) {
    for (const ev of framer.push(bytes.subarray(at, at + 16384))) {
      if (ev.kind !== "line") continue;
      const m = parseMessage(decodeLine(ev.bytes).text);
      if (m?.command !== "322") continue;
      const topic = m.params[3] ?? "";
      out.push({ name: m.params[1] ?? "", users: Number(m.params[2]), topic, lowerTopic: topic.toLowerCase() });
    }
  }
  return out;
}

/**
 * The search #270 proposes: fzf-style ranking on the name, then a substring match
 * on the topic (2 or more characters). Name matches first, more users first on ties.
 */
function hybrid(query: string, entries: Entry[], limit = 200): Entry[] {
  const q = query.toLowerCase();
  const byName: { entry: Entry; score: number }[] = [];
  const byTopic: Entry[] = [];
  for (const entry of entries) {
    const m = fuzzyMatch(query, entry.name);
    if (m) byName.push({ entry, score: m.score });
    else if (q.length >= 2 && entry.lowerTopic.includes(q)) byTopic.push(entry);
  }
  byName.sort((a, b) => b.score - a.score || b.entry.users - a.entry.users);
  byTopic.sort((a, b) => b.users - a.users);
  return [...byName.map((x) => x.entry), ...byTopic].slice(0, limit);
}

const time = (f: () => void) => {
  const t = performance.now();
  f();
  return performance.now() - t;
};
const fmt = (x: number) => (x < 10 ? x.toFixed(1) : x.toFixed(0));
const QUERIES = ["r", "ru", "rus", "rust", "linux", "py", "zzqx"];
const cacheFile = join(tmpdir(), "honk-channel-list-bench.json");

const sets: [string, string[]][] = [
  [`${largest[0]} (real)`, largest[1]],
  [`all ${real.size} lists (real)`, all],
  ["synthetic 100k", synthetic(100_000)],
  ["synthetic 500k", synthetic(500_000)],
];

for (const [label, lines] of sets) {
  const wire = lines.reduce((sum, l) => sum + Buffer.byteLength(l) + 2, 0);
  let entries: Entry[] = [];
  const parseMs = time(() => (entries = parse(lines)));

  Bun.gc(true);
  const before = process.memoryUsage().heapUsed;
  let kept: Entry[] | null = parse(lines);
  Bun.gc(true);
  const perEntry = (process.memoryUsage().heapUsed - before) / kept.length;
  kept = null;

  const sortMs = time(() => [...entries].sort((a, b) => b.users - a.users));
  // The cache holds what LIST sent, not the lowercase copy.
  const json = JSON.stringify(entries.map(({ name, users, topic }) => ({ name, users, topic })));
  const gz = Bun.gzipSync(new TextEncoder().encode(json));
  const writeMs = time(() => writeFileSync(cacheFile, json));
  const readMs = time(() => JSON.parse(readFileSync(cacheFile, "utf8")));

  console.log(`\n== ${label}: ${entries.length} channels, ${(wire / 1e6).toFixed(2)} MB on the wire`);
  console.log(`parse: ${fmt(parseMs)} ms; memory: ${fmt(perEntry)} bytes per channel, ${fmt((perEntry * entries.length) / 1e6)} MB; sort by users: ${fmt(sortMs)} ms`);
  console.log(`cache: JSON ${(json.length / 1e6).toFixed(2)} MB, gzip ${(gz.length / 1e6).toFixed(2)} MB; write ${fmt(writeMs)} ms, read and parse ${fmt(readMs)} ms`);
  console.log("ms per key   | omnibox ranking, name + topic | omnibox ranking, name only | hybrid (#270)");
  for (const q of QUERIES) {
    const both = time(() => rankMatches(q, entries, (e) => [e.name, e.topic]));
    const nameOnly = time(() => rankMatches(q, entries, (e) => [e.name]));
    const mixed = time(() => hybrid(q, entries));
    console.log(`${q.padEnd(12)} | ${fmt(both).padStart(29)} | ${fmt(nameOnly).padStart(26)} | ${fmt(mixed).padStart(13)}`);
  }
}

const top = hybrid("rust", parse(all), 8).map((e) => `${e.name}(${e.users})`);
console.log(`\nhybrid, top 8 for "rust": ${top.join(" ")}`);
