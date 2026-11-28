// Claim 8 (and batches 15): JOIN with 45 channels of 12 chars (589 bytes), and 15 short channels.
import { run, servers, client, nick, sleep } from "./lib.ts";
await Promise.all(servers().map((s) => run("08-join-many", s, async (t) => {
  for (const [count, len] of [[45, 12], [15, 8]] as const) {
    const p = await client(t, "a", s, nick("jm"));
    const tag = (Date.now() % 1000).toString().padStart(3, "0");
    const chans = Array.from({ length: count }, (_, i) => `#j${tag}${String(i).padStart(2, "0")}`.padEnd(len, "x"));
    t.note(`=== ${count} channels of ${len} chars; first ${chans[0]}, last ${chans.at(-1)}`);
    p.send(`JOIN ${chans.join(",")}`);
    await sleep(count * (process.env.ONLY === "soju" ? 2500 : 400) + 3000);
    const joined = p.received.filter((l) => / JOIN :?#j/.test(l)).map((l) => /JOIN :?(\S+)/.exec(l)![1]);
    const errs = p.received.filter((l) => / (405|417|403|476|479|471|473|474|475|263|FAIL) /.test(l));
    t.note(`joined ${joined.length}: ${joined.join(",")}`);
    t.note(`errors: ${errs.length}; first: ${errs[0] ?? "none"}`);
    const bad = joined.filter((c) => !chans.includes(c!));
    t.note(`joined names that were not asked for: ${bad.join(",") || "none"}`);
    p.destroy();
    await sleep(300);
  }
})));
