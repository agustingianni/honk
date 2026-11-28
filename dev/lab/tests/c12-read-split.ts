// Claim 12: do socket reads split inside a UTF-8 character? 40 writers each send
// 5 lines of emoji and accents (under fakelag), then a reader fetches them with
// CHATHISTORY, on plain and on TLS, logging every read.
import { run, client, nick, chan, sleep, Probe } from "./lib.ts";
await run("12-read-split", "ergo", async (t) => {
  const ch = chan("emoji");
  const writers: Probe[] = [];
  for (let w = 0; w < 40; w++) {
    const p = await client(t, `w${w}`, "ergo", nick("w"));
    p.send(`JOIN ${ch}`);
    writers.push(p);
  }
  await sleep(1500);
  const text = "é😀日本語ü".repeat(20); // 20 * 16 bytes = 320 bytes
  for (let i = 0; i < 5; i++) for (const [w, p] of writers.entries()) p.send(`PRIVMSG ${ch} :${w}.${i} ${text}`);
  await sleep(4000);
  for (const p of writers.slice(1)) p.destroy(); // w0 stays so the channel and its history live
  for (const variant of ["ergo", "ergo-tls"]) {
    t.note(`--- reader on ${variant}`);
    const r = await Probe.open("r", variant, t, { bytes: true, maxShow: 120 });
    await r.register(nick("rd"), { caps: ["batch", "server-time", "message-tags", "draft/chathistory"] });
    await r.waitFor(/ 376 /);
    r.send(`JOIN ${ch}`);
    await r.waitFor(/ 366 /);
    r.send(`CHATHISTORY LATEST ${ch} * 1000`);
    await r.waitFor(/BATCH -/, 15000);
    await sleep(300);
    const broken = r.received.filter((l) => l.includes("�")).length;
    t.note(`${variant}: ${r.received.filter((l) => l.includes("PRIVMSG")).length} PRIVMSG lines; lines with U+FFFD after joining reads by line: ${broken}`);
    // honk's NodeSocketConn.read copies at most 4096 bytes per read; replay the same bytes that way.
    const stream = Buffer.from(r.received.map((l) => l + "\r\n").join(""), "utf8");
    let mid = 0, first = "";
    for (let off = 4096; off < stream.length; off += 4096) {
      if ((stream[off]! & 0xc0) === 0x80) { mid++; if (!first) first = `offset ${off}: bytes before ${stream.subarray(off - 3, off).toString("hex")} | after ${stream.subarray(off, off + 3).toString("hex")}`; }
    }
    t.note(`${variant}: the same ${stream.length} bytes cut in 4096-byte reads (like NodeSocketConn.read): ${mid} cuts fall inside a UTF-8 char; first ${first}`);
    r.destroy();
  }
  writers[0]!.destroy();
});
