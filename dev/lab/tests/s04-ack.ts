// Claims from docs/research/protocol-notes/session.md section 5 (SASL, CAP, nicks).
import { run, client, nick, sleep, Probe, type Transcript } from "./lib.ts";

async function capls(p: Probe, n: string, user = n) {
  p.send("CAP LS 302");
  p.send(`NICK ${n}`);
  p.send(`USER ${user} 0 * :x`);
  await p.waitFor(/ CAP \S+ LS (?!\*)/);
}
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

await run("s04-s06-cap-ack-split", "ergo", async (t) => {
  const p = await Probe.open("a", "ergo", t);
  await capls(p, nick("ack"));
  const caps = new Set<string>();
  for (const l of p.received) { const m = / CAP \S+ LS (?:\* )?:(.*)$/.exec(l); if (m) for (const c of m[1]!.split(" ")) caps.add(c.split("=")[0]!); }
  caps.delete("sts");
  caps.delete("ergo.chat/nope"); // requesting it gets ERROR and a disconnect, see s04b-req-ergo-nope-ergo.txt
  // Keep the REQ line under 512 bytes; the ACK repeats it with a longer prefix.
  let req = "";
  for (const c of caps) if (`CAP REQ :${req} ${c}`.length <= 508) req = req ? `${req} ${c}` : c;
  t.note(`REQ of ${req.length} bytes of caps`);
  p.send(`CAP REQ :${req}`);
  await sleep(1500);
  p.send("CAP REQ :sts");
  await sleep(1000);
  p.destroy();
});

