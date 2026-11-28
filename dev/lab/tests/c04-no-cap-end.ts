// Claim 4: CAP LS 302 + NICK + USER and never CAP END. Who closes, when, how?
// PINGs from the server are answered (autoPong), as a real client would.
import { run, servers, Probe, nick } from "./lib.ts";
await Promise.all(servers().map((s) => run("04-no-cap-end", s, async (t) => {
  const p = await Probe.open("a", s, t);
  const n = nick("nce");
  p.send("CAP LS 302");
  if (s === "soju") p.send("PASS labpass");
  p.send(`NICK ${n}`);
  p.send(`USER ${s === "soju" ? "goose/ergo" : n} 0 * :x`);
  const start = performance.now();
  await Promise.race([p.done, new Promise((r) => setTimeout(r, 200_000))]);
  t.note(p.closed ? `server closed after ${((p.closedAt - start) / 1000).toFixed(1)} s` : "still open after 200 s");
  p.destroy();
})));
