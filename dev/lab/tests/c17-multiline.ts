// Claim 17 (and batches 14): draft/multiline send, receive, echo, fallback, limits.
import { run, client, nick, chan, sleep, type Server } from "./lib.ts";
const ML = ["batch", "draft/multiline", "echo-message", "message-tags", "server-time", "labeled-response"];
const only = process.env.ONLY?.split(",");
await Promise.all((["ergo", "unreal"] as Server[]).filter((s) => !only || only.includes(s)).map((s) => run("17-multiline", s, async (t) => {
  const ch = chan("ml");
  const a = await client(t, "a", s, nick("ma"), { caps: ML });
  const b = await client(t, "b", s, nick("mb"), { caps: ["batch", "draft/multiline", "message-tags", "server-time"] });
  const c = await client(t, "c", s, nick("mc"), { caps: ["server-time"] });
  for (const p of [a, b, c]) { p.send(`JOIN ${ch}`); await p.waitFor(/ 366 /); }
  await sleep(500);
  t.note("--- a sends a 3-line multiline batch; line 2 is concatenated to line 1");
  a.send(`@label=ml1 BATCH +m1 draft/multiline ${ch}`);
  a.send(`@batch=m1 PRIVMSG ${ch} :first line, `);
  a.send(`@batch=m1;draft/multiline-concat PRIVMSG ${ch} :same line`);
  a.send(`@batch=m1 PRIVMSG ${ch} :second line`);
  a.send(`@batch=m1 PRIVMSG ${ch} :`);
  a.send("BATCH -m1");
  await sleep(3000);
  const max = s === "ergo" ? 100 : 7;
  t.note(`--- a sends a batch of ${max + 1} lines (server max-lines=${max})`);
  a.send(`BATCH +m2 draft/multiline ${ch}`);
  for (let i = 0; i <= max; i++) a.send(`@batch=m2 PRIVMSG ${ch} :line ${i}`);
  a.send("BATCH -m2");
  await sleep(s === "ergo" ? 8000 : 15000);
  t.note("--- a sends a batch over max-bytes (5 lines of 1000 bytes)");
  a.send(`BATCH +m3 draft/multiline ${ch}`);
  for (let i = 0; i < 5; i++) a.send(`@batch=m3 PRIVMSG ${ch} :${String(i).repeat(400)}`);
  a.send("BATCH -m3");
  await sleep(s === "ergo" ? 8000 : 20000);
  for (const p of [a, b, c]) p.destroy();
})));
