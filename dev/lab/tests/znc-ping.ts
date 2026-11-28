// ZNC claim 8: does ZNC PING an idle client, how often, and what happens when
// the client never answers. Runs for MINUTES (default 11).
import { run, sleep, Probe } from "./lib.ts";
const MIN = Number(process.env.MINUTES ?? 11);
const pass = "goose/ergo:labpass";
await run("znc-ping", "znc", async (t) => {
  const a = await Probe.open("a", "znc", t);
  await a.register("zgoose", { pass });
  const b = await Probe.open("b", "znc", t, { autoPong: false });
  await b.register("zgoose", { pass });
  t.note(`idle for ${MIN} minutes. a answers PING with PONG; b never answers anything.`);
  const start = performance.now();
  await Promise.race([Promise.all([a.done, b.done]), sleep(MIN * 60000)]);
  for (const p of [a, b]) {
    const pings = p.received.filter((l) => /^(@\S+ )?(:\S+ )?PING /.test(l)).length;
    t.note(`${p.name}: PINGs from ZNC: ${pings}; ${p.closed ? `closed after ${((p.closedAt - start) / 1000).toFixed(1)} s` : "still open"}`);
  }
  a.destroy();
  b.destroy();
});
