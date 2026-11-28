// Claim 16: numerics and commands the servers sent in our transcripts that
// irc-client-ts (node_modules/irc-client-ts/dist/core/protocol.js) does not list.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
const ROOT = new URL("..", import.meta.url).pathname;
const src = readFileSync(ROOT + "../../node_modules/irc-client-ts/dist/core/protocol.js", "utf8");
const known = new Set([...src.matchAll(/"([0-9]{3}|[A-Z]+)":/g)].map((m) => m[1]!));
const servers: Record<string, string> = { ergo: "ergo", "insp-a": "insp", unreal: "unreal", solanum: "solanum", soju: "soju" };
const seen: Record<string, Map<string, string>> = {};
for (const f of readdirSync(ROOT + "results")) {
  const m = /-(ergo|insp-a|unreal|solanum|soju)\.txt$/.exec(f);
  if (!m || f.includes("victim")) continue;
  const s = m[1]!;
  seen[s] ??= new Map();
  for (const line of readFileSync(ROOT + "results/" + f, "utf8").split("\n")) {
    const lm = /^\+\s*[\d.]+ \S+ <- (?:@\S+ )?(?::\S+ )?(\S+)/.exec(line);
    if (!lm) continue;
    const cmd = lm[1]!;
    if (!known.has(cmd) && !seen[s]!.has(cmd)) seen[s]!.set(cmd, `${f}: ${line.replace(/^\+\s*[\d.]+ \S+ <- /, "").slice(0, 160)}`);
  }
}
const out: string[] = ["# claim 16: replies seen in results/*.txt that protocol.js does not list", `# protocol.js lists ${known.size} names`];
for (const s of Object.keys(servers)) {
  out.push(`## ${s}: ${[...(seen[s]?.keys() ?? [])].sort().join(" ")}`);
  for (const [k, v] of [...(seen[s] ?? new Map()).entries()].sort()) out.push(`  ${k}  e.g. ${v}`);
}
writeFileSync(ROOT + "results/16-unknown-numerics-all.txt", out.join("\n") + "\n");
console.log(out.filter((l) => l.startsWith("#")).join("\n"));
