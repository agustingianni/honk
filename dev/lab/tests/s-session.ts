// Claims from docs/research/protocol-notes/session.md section 5 (SASL, CAP, nicks).
import { run, client, nick, sleep, Probe, type Transcript } from "./lib.ts";

async function capls(p: Probe, n: string, user = n) {
  p.send("CAP LS 302");
  p.send(`NICK ${n}`);
  p.send(`USER ${user} 0 * :x`);
  await p.waitFor(/ CAP \S+ LS (?!\*)/);
}
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

// s04 (CAP ACK split) lives in s04-ack.ts
await run("s03-cap-req-sts", "insp-a", async (t) => {
  const p = await Probe.open("a", "insp-a", t);
  await capls(p, nick("sts"));
  p.send("CAP REQ :sts");
  await p.waitFor(/ (ACK|NAK) /);
  p.destroy();
});

await run("s08-sasl-unknown-mech", "ergo", async (t) => {
  const p = await Probe.open("a", "ergo", t);
  await capls(p, nick("mech"));
  p.send("CAP REQ :sasl");
  await p.waitFor(/ ACK /);
  p.send("AUTHENTICATE FOO");
  await p.waitFor(/ 90[0-9] /);
  await sleep(500);
  p.destroy();
});

// account for SASL tests on ergo
const acct = nick("sacc");
await run("s09-s12-sasl-cap-end-early", "ergo", async (t) => {
  const r = await client(t, "reg", "ergo", acct);
  r.send("PRIVMSG NickServ :REGISTER labpass");
  await r.waitFor(/Account created|registered/);
  r.close("done");
  await r.done;
  t.note("--- 9: CAP END sent right after the AUTHENTICATE payload, before 903");
  const p = await Probe.open("a", "ergo", t);
  await capls(p, nick("ce"));
  p.send("CAP REQ :sasl");
  await p.waitFor(/ ACK /);
  p.send("AUTHENTICATE PLAIN");
  await p.waitFor(/AUTHENTICATE \+/);
  p.send(`AUTHENTICATE ${b64(`${acct}\0${acct}\0labpass`)}`);
  p.send("CAP END");
  await p.waitFor(/ 001 /);
  await sleep(500);
  p.destroy();
  t.note("--- 12: a PLAIN payload whose base64 is exactly 400 bytes, then AUTHENTICATE +");
  const q = await Probe.open("b", "ergo", t);
  await capls(q, nick("p4"));
  q.send("CAP REQ :sasl");
  await q.waitFor(/ ACK /);
  q.send("AUTHENTICATE PLAIN");
  await q.waitFor(/AUTHENTICATE \+/);
  const raw = `${acct}\0${acct}\0labpass`;
  const padded = raw + "x".repeat(300 - Buffer.byteLength(raw)); // 300 raw bytes -> 400 base64 bytes; wrong password on purpose
  const enc = b64(padded);
  t.note(`payload base64 length: ${enc.length}`);
  q.send(`AUTHENTICATE ${enc}`);
  q.send("AUTHENTICATE +");
  await q.waitFor(/ 90[0-9] /);
  await sleep(500);
  q.destroy();
});

await run("s09-s12-sasl-cap-end-early", "soju", async (t) => {
  t.note("--- 9: CAP END sent right after the AUTHENTICATE payload, before 903");
  const p = await Probe.open("a", "soju", t);
  await capls(p, "goose", "goose/ergo");
  p.send("CAP REQ :sasl");
  await p.waitFor(/ ACK /);
  p.send("AUTHENTICATE PLAIN");
  await p.waitFor(/AUTHENTICATE \+/);
  p.send(`AUTHENTICATE ${b64("goose\0goose\0labpass")}`);
  p.send("CAP END");
  await p.waitFor(/ 001 |ERROR/, 5000);
  await sleep(1000);
  p.destroy();
  t.note("--- 12: base64 payload of exactly 400 bytes, then AUTHENTICATE + (wrong password on purpose)");
  const q = await Probe.open("b", "soju", t);
  await capls(q, "goose", "goose/ergo");
  q.send("CAP REQ :sasl");
  await q.waitFor(/ ACK /);
  q.send("AUTHENTICATE PLAIN");
  await q.waitFor(/AUTHENTICATE \+/);
  const raw = "goose\0goose\0labpass";
  const enc = b64(raw + "x".repeat(300 - raw.length));
  t.note(`payload base64 length: ${enc.length}`);
  q.send(`AUTHENTICATE ${enc}`);
  q.send("AUTHENTICATE +");
  await q.waitFor(/ 90[0-9] /);
  await sleep(500);
  q.destroy();
});

await run("s14-s15-nick-in-use-timing", "ergo", async (t) => {
  const n = nick("dup");
  const a = await client(t, "a", "ergo", n);
  const b = await Probe.open("b", "ergo", t);
  await capls(b, n);
  t.note("b: NICK in use, CAP END not sent yet; waiting 2 s");
  await sleep(2000);
  b.send("CAP END");
  await b.waitFor(/ 433 | 001 /);
  b.send(`NICK ${"q".repeat(40)}`);
  await b.waitFor(/ 432 | 001 /);
  await sleep(500);
  a.destroy(); b.destroy();
});

await run("s16-nick-overrule", "insp-a", async (t) => {
  const n = nick("ovr");
  const a = await Probe.open("a", "insp-a", t);
  await capls(a, n);
  t.note("a stays in CAP negotiation with the nick; b registers the same nick");
  const b = await client(t, "b", "insp-a", n);
  await sleep(1500);
  a.send("CAP END");
  await sleep(1500);
  a.destroy(); b.destroy();
});
