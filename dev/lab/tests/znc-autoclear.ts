// ZNC claim 5b: ZNC's default AutoClearChanBuffer=true (the lab config sets
// false). Set it to true at run time, check what a reconnect replays, then
// set it back.
import { run, client, nick, sleep, Probe } from "./lib.ts";
const PASS = "goose/ergo:labpass";
const caps = ["server-time", "batch"];
async function znc(t: any, name: string) {
  const p = await Probe.open(name, "znc", t);
  await p.register("zgoose", { caps, pass: PASS });
  await sleep(2000);
  return p;
}
await run("znc-autoclear", "znc", async (t) => {
  const a = await znc(t, "a");
  a.send("PRIVMSG *controlpanel :Set AutoClearChanBuffer goose true");
  a.send("PRIVMSG *controlpanel :Set AutoClearQueryBuffer goose true");
  await sleep(1000);
  a.close("bye");
  await sleep(500);
  t.note("--- b connects: the old buffer, then it is cleared");
  const b = await znc(t, "b");
  b.close("bye");
  await sleep(500);
  t.note("--- an ergo client talks while no ZNC client is attached");
  const e = await client(t, "e", "ergo", nick("zc"));
  e.send("JOIN #znc");
  await e.waitFor(/ 366 /);
  e.send("PRIVMSG #znc :said while detached");
  e.send("PRIVMSG zgoose :private while detached");
  await sleep(1000);
  t.note("--- c connects: only the new lines?");
  const c = await znc(t, "c");
  t.note("--- while c is attached, e talks again; then c leaves and d connects");
  e.send("PRIVMSG #znc :said while c was attached");
  await sleep(1000);
  c.close("bye");
  await sleep(500);
  const d = await znc(t, "d");
  t.note("--- set the lab values back (false)");
  d.send("PRIVMSG *controlpanel :Set AutoClearChanBuffer goose false");
  d.send("PRIVMSG *controlpanel :Set AutoClearQueryBuffer goose false");
  await sleep(1000);
  d.destroy();
  e.close("bye");
});
