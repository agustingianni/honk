// Claim 3: PRIVMSG NickServ :identify before registration ends gets 451.
import { run, servers, Probe, sleep, nick } from "./lib.ts";
await Promise.all(servers().map((s) => run("03-identify-before-reg", s, async (t) => {
  t.note("--- variant 1: inside CAP negotiation (what irc-client-ts does)");
  const p = await Probe.open("a", s, t);
  const n = nick("idf");
  p.send("CAP LS 302");
  if (s === "soju") p.send("PASS labpass");
  p.send(`NICK ${n}`);
  p.send(`USER ${s === "soju" ? "goose/ergo" : n} 0 * :x`);
  p.send("PRIVMSG NickServ :identify someaccount somepassword");
  await sleep(2000);
  p.send("CAP END");
  await p.waitFor(/ (376|422) /, 10000);
  await sleep(1000);
  p.destroy();
  if (s === "soju") return;
  t.note("--- variant 2: no CAP, PRIVMSG right after NICK/USER, before 001 arrives");
  const q = await Probe.open("b", s, t);
  const m = nick("idg");
  q.send(`NICK ${m}`);
  q.send(`USER ${m} 0 * :x`);
  q.send("PRIVMSG NickServ :identify someaccount somepassword");
  await q.waitFor(/ (376|422) /, 10000);
  await sleep(1000);
  q.destroy();
})));
