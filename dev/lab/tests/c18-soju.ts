// Claim 18 (and batches 10, 11; session 7, 17): soju bouncer behaviour.
import { run, client, nick, chan, sleep, Probe } from "./lib.ts";
const CAPS = ["soju.im/bouncer-networks", "soju.im/bouncer-networks-notify", "batch", "server-time", "labeled-response", "message-tags", "echo-message", "draft/chathistory"];
await run("18-soju", "soju", async (t) => {
  t.note("--- control connection (USER goose, no network), SASL PLAIN login");
  const c = await Probe.open("ctl", "soju", t);
  await c.register("goose", { caps: CAPS, sasl: { user: "goose", pass: "labpass" } });
  await c.waitFor(/ 422 | 376 /);
  c.send("BOUNCER LISTNETWORKS");
  await c.waitFor(/BATCH -/);
  c.send("@label=ln1 BOUNCER LISTNETWORKS");
  await c.waitFor(/BATCH -/);
  c.send("CHATHISTORY TARGETS timestamp=2020-01-01T00:00:00.000Z timestamp=2030-01-01T00:00:00.000Z 10");
  await sleep(2000);
  c.destroy();

  t.note("--- bound connection (USER goose/ergo, NICK somethingelse): replayed JOINs and BOUNCER_NETID");
  const ch1 = chan("sa"), ch2 = chan("sb");
  const b = await Probe.open("b", "soju", t);
  await b.register("notgoose", { caps: CAPS, pass: "labpass", user: "goose/ergo" });
  await b.waitFor(/ 422 | 376 /);
  await sleep(1000);
  t.note("--- labeled JOIN of two channels (batches 11)");
  b.send(`@label=j1 JOIN ${ch1},${ch2}`);
  await sleep(4000);
  t.note("--- labeled PRIVMSG to one target, then to two targets (batches 10)");
  b.send(`@label=p1 PRIVMSG ${ch1} :one target`);
  await sleep(4000);
  b.send(`@label=p2 PRIVMSG ${ch1},${ch2} :two targets`);
  await sleep(6000);
  b.send(`@label=t1 CHATHISTORY TARGETS timestamp=2020-01-01T00:00:00.000Z timestamp=2030-01-01T00:00:00.000Z 5`);
  await sleep(2000);
  b.send(`@label=pt1 PART ${ch1}`);
  await sleep(3000);
  b.destroy();
});
