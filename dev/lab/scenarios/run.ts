/**
 * Runs live scenarios against the lab (dev/lab, all on 127.0.0.1). Servers run in
 * parallel, scenarios one after the other.
 *
 *   bun dev/lab/scenarios/run.ts                 a, b, s, c, d, e, f, g, h432, i, j, k, z, zj on all servers
 *   bun dev/lab/scenarios/run.ts a,c ergo,soju   some scenarios on some servers
 *   bun dev/lab/scenarios/bans.ts                h: a K-line on a client in a container
 *
 * Results: RESULTS/<scenario>-<server>.txt and RESULTS/matrix.json (see lib.ts).
 */
import { MAIN, scenario, type ServerName } from "./lib.ts";
import { SCENARIOS } from "./scenarios.ts";

// d (45 JOINs and their PARTs) fills a Bouncer's one queue to ergo for minutes,
// so it runs last: the scenarios after it would wait behind that queue.
const ALL = [...Object.keys(SCENARIOS).filter((id) => id !== "d"), "d"];
const [which = ALL.join(","), where = MAIN.join(",")] = process.argv.slice(2);
const servers = where.split(",").filter((s): s is ServerName => (MAIN as readonly string[]).includes(s) || s === "insp-b");
for (const id of which.split(",")) {
  const fn = SCENARIOS[id];
  if (!fn) throw new Error(`no scenario ${id}`);
  await Promise.all(servers.map((s) => scenario(id, s, (t) => fn(t, s))));
}
process.exit(0);
