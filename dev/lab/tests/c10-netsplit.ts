// Claim 10 (and batches 17): netsplit / netjoin between insp-a and insp-b.
import { run, client, nick, chan, sleep, oper } from "./lib.ts";
await run("10-netsplit", "insp-a", async (t) => {
  const ch = chan("split");
  const caps = ["batch", "server-time", "message-tags", "multi-prefix", "away-notify", "extended-join", "account-notify"];
  const a = await client(t, "a", "insp-a", nick("sa"), { caps });
  a.send(`JOIN ${ch}`);
  await a.waitFor(/ 366 /);
  const bs = [];
  for (let i = 0; i < 3; i++) {
    const b = await client(t, `b${i}`, "insp-b", nick("sb"), { caps });
    b.send(`JOIN ${ch}`);
    await b.waitFor(/ 366 /);
    bs.push(b);
  }
  await sleep(500);
  const o = await client(t, "op", "insp-a", nick("so"));
  await oper(o);
  t.note("--- op sends SQUIT; autoconnect brings the link back within about 5 s");
  o.send("SQUIT irc.b.lab :lab netsplit test");
  await sleep(15000);
  a.send(`NAMES ${ch}`);
  await a.waitFor(/ 366 /);
  for (const b of bs) b.destroy();
  a.destroy(); o.destroy();
});
