// Claim 7 (and batches 1-5): bursts of PRIVMSG. Who disconnects, who lags?
import { run, servers, pair, chan, sleep, type Transcript, type Server } from "./lib.ts";

async function burst(t: Transcript, s: Server, label: string, lines: (ch: string, i: number) => string, count: number, waitMs = 60000) {
  t.note(`=== variant: ${label}`);
  const ch = chan("fl");
  const { a, b } = await pair(t, s, ch);
  b.mark();
  const t0 = performance.now();
  for (let i = 0; i < count; i++) a.send(lines(ch, i));
  a.send("PING :burstdone");
  const pong = await a.waitFor(/PONG.*burstdone/, waitMs);
  const pongAt = (performance.now() - t0) / 1000;
  await sleep(1500);
  const want = Array.from({ length: count }, (_, i) => lines(ch, i)).filter((l) => l.startsWith("PRIVMSG")).length;
  const cnt = () => b.received.filter((l) => / PRIVMSG /.test(l)).length;
  if (!a.closed) await b.waitFor(() => cnt() >= want, 120000);
  const last = b.received.filter((l) => / PRIVMSG /.test(l)).at(-1);
  t.note(`${label}: b had ${cnt()} of ${want} PRIVMSG after ${((performance.now() - t0) / 1000).toFixed(2)} s; last: ${last?.slice(0, 120)}`);
  const got = b.received.filter((l) => / PRIVMSG /.test(l)).length;
  t.note(`${label}: a ${a.closed ? "WAS DISCONNECTED" : "still connected"}; PONG for the burst ${pong ? `after ${pongAt.toFixed(2)} s` : "never came"}; b got ${got} PRIVMSG`);
  const err = a.received.find((l) => /^ERROR|ERROR :/.test(l));
  if (err) t.note(`${label}: a got: ${err}`);
  a.destroy(); b.destroy();
  await sleep(500);
}

const short = (ch: string, i: number) => `PRIVMSG ${ch} :flood line ${i}`;
const long = (ch: string, i: number) => { const h = `PRIVMSG ${ch} :${i} `; return h + "x".repeat(510 - h.length); };

await Promise.all(servers().map((s) => run("07-flood", s, async (t) => {
  await burst(t, s, "50 short PRIVMSG at once", short, 50);
  if (s === "ergo") {
    await burst(t, s, "200 short PRIVMSG at once", short, 200, 150000);
    await burst(t, s, "5 PRIVMSG then 5 PING then 5 PRIVMSG at once", (ch, i) => (i >= 5 && i < 10 ? `PING :p${i}` : short(ch, i)), 15);
    await burst(t, s, "15 PRIVMSG at once (compare with the PING line above)", short, 15);
  }
  if (s === "insp-a") {
    await burst(t, s, "15 PRIVMSG of 510 bytes at once", long, 15);
    await burst(t, s, "30 PRIVMSG of 510 bytes at once", long, 30);
    await burst(t, s, "20 PONG at once, then 1 PRIVMSG", (ch, i) => (i < 20 ? `PONG :x${i}` : short(ch, i)), 21);
    await burst(t, s, "20 PING at once, then 1 PRIVMSG", (ch, i) => (i < 20 ? `PING :x${i}` : short(ch, i)), 21);
  }
})));
