// Extra claims: nick errors, USER with empty realname, tags with a trailing
// backslash, AUTHENTICATE without the sasl cap, leading spaces and empty
// trailing params, labeled PRIVMSG echo.
import { run, servers, client, pair, nick, chan, sleep, Probe } from "./lib.ts";
await Promise.all(servers().filter((s) => s !== "soju").map((s) => run("19-extras", s, async (t) => {
  t.note("--- 19a: NICK john.smith, and a 40-char nick");
  const p = await Probe.open("n", s, t);
  p.send("NICK john.smith");
  p.send("USER john 0 * :x");
  await p.waitFor(/ 43[0-9] /, 5000);
  p.send(`NICK ${"n".repeat(40)}`);
  await p.waitFor(/ 001 | 43[0-9] /, 5000);
  await sleep(500);
  p.destroy();

  t.note("--- 19b: USER with 3 params, then USER with an empty trailing realname");
  const u = await Probe.open("u", s, t);
  u.send(`NICK ${nick("us")}`);
  u.send("USER goose 0 *");
  await sleep(1500);
  u.send("USER goose 0 * :");
  await u.waitFor(/ 001 | 461 /, 5000);
  await sleep(500);
  u.destroy();

  t.note("--- 19c: AUTHENTICATE PLAIN without CAP REQ sasl");
  const a = await Probe.open("s", s, t);
  a.send("CAP LS 302");
  a.send(`NICK ${nick("au")}`);
  a.send("USER au 0 * :x");
  await a.waitFor(/ CAP \S+ LS (?!\*)/);
  a.send("AUTHENTICATE PLAIN");
  await sleep(2000);
  a.destroy();

  t.note("--- 19d-f: tags with a trailing backslash, a leading space, an empty TOPIC, a labeled PRIVMSG with echo");
  const ch = chan("ex");
  const caps = ["message-tags", "server-time", "echo-message", "labeled-response", "batch"];
  const { a: x, b: y } = await pair(t, s, ch, { capsA: caps, capsB: caps });
  x.send(`@+draft/reply=abc\\ PRIVMSG ${ch} :tag value ends in a backslash`);
  await sleep(1200);
  x.send(`@+draft/reply=a\\sb\\:c\\\\d PRIVMSG ${ch} :escaped tag value`);
  await sleep(1200);
  x.send(`PRIVMSG ${ch} :  two leading spaces`);
  await sleep(1200);
  x.send(`TOPIC ${ch} :a topic`);
  await sleep(1200);
  x.send(`TOPIC ${ch} :`);
  await sleep(1200);
  x.send(`@label=lp1 PRIVMSG ${ch} :labeled one`);
  await sleep(1500);
  x.destroy(); y.destroy();
})));
