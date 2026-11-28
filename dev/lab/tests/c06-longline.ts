// Claim 6 (and batches 6, 7): lines longer than 512 bytes from the client.
import { run, servers, pair, chan, sleep } from "./lib.ts";
await Promise.all(servers().map((s) => run("06-long-line", s, async (t) => {
  const ch = chan("ll");
  const { a, b } = await pair(t, s, ch);
  const head = `PRIVMSG ${ch} :`;
  for (const total of [505, 512, 513, 600, 1000, 3000]) {
    // total = bytes with CRLF; fill with digits so the cut point is visible
    const n = total - 2 - Buffer.byteLength(head);
    let body = "";
    for (let i = 0; body.length < n; i++) body += String(i % 10);
    t.note(`a sends a PRIVMSG of ${total} bytes with CRLF; body ${n} bytes, ends in ...${body.slice(-10)}`);
    a.send(head + body.slice(0, n));
    await sleep(1500);
  }
  a.send("PING :stillalive");
  await a.waitFor(/PONG.*stillalive/, 40000);
  await sleep(2000);
  t.note(`b received: ${b.received.filter((l) => / PRIVMSG /.test(l)).map((l) => Buffer.byteLength(l) + 2 + " bytes").join(", ")}`);
  a.destroy(); b.destroy();
})));
