// One quiet, polite session on Libera.Chat to check what the lab can't copy:
// Solanum + Atheme services, real caps, real ISUPPORT, a real cloak.
// One connection, about 25 lines sent, all to the server, to services, or to
// a new empty channel of our own. No flood test, no messages to other people.
import tls from "node:tls";
import { mkdirSync, writeFileSync } from "node:fs";

const rand = Math.random().toString(36).slice(2, 7);
const NICK = `honkprobe${rand.slice(0, 3)}`;
const CHAN = `##honk-probe-${rand}`;
const out: string[] = [];
const t0 = Date.now();
const log = (dir: string, s: string) => {
  const line = `${((Date.now() - t0) / 1000).toFixed(3).padStart(8)} ${dir} ${s.replace(/[\x00-\x1f\x7f]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"))}`;
  out.push(line);
  console.log(line);
};

const sock = tls.connect({ host: "irc.libera.chat", port: 6697, servername: "irc.libera.chat" });
let buf = Buffer.alloc(0);
const waiters: { re: RegExp; res: (l: string) => void }[] = [];
const lines: string[] = [];
sock.on("data", (chunk: Buffer) => {
  buf = Buffer.concat([buf, chunk]);
  let i: number;
  while ((i = buf.indexOf(10)) >= 0) {
    const l = buf.subarray(0, i).toString("utf8").replace(/\r$/, "");
    buf = buf.subarray(i + 1);
    log("<-", l);
    lines.push(l);
    const m = l.match(/^(?:@\S+ )?PING (.*)$/);
    if (m) { log("->", `PONG ${m[1]}`); sock.write(`PONG ${m[1]}\r\n`); } // not send(): a PONG must not move the mark
    for (const w of [...waiters]) if (w.re.test(l)) { waiters.splice(waiters.indexOf(w), 1); w.res(l); }
  }
});
sock.on("close", () => { log("--", "closed"); finish(); });
sock.on("error", (e) => log("--", `error ${e.message}`));

// expect() looks only at lines that arrive after the last send, so an old reply
// to an earlier step can not satisfy a later step.
let mark = 0;
function send(l: string) { log("->", l); mark = lines.length; sock.write(l + "\r\n"); }
function expect(re: RegExp, ms = 15000): Promise<string> {
  const hit = lines.slice(mark).find((l) => re.test(l));
  if (hit) return Promise.resolve(hit);
  return new Promise((res, rej) => {
    waiters.push({ re, res });
    setTimeout(() => rej(new Error(`timeout waiting for ${re}`)), ms);
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let done = false;
function finish() {
  if (done) return; done = true;
  // results/ is not committed: the transcript holds the client's public IP address.
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`./results/libera-${new Date().toISOString().slice(0, 10)}.txt`, import.meta.url), out.join("\n") + "\n");
  process.exit(0);
}

async function main() {
  await new Promise((r) => sock.once("secureConnect", r));
  log("--", `TLS ${sock.getProtocol()} cert CN=${sock.getPeerCertificate().subject?.CN}`);
  // 1. CAP LS 302, NICK, USER at once.
  send("CAP LS 302");
  send(`NICK ${NICK}`);
  send("USER honk 0 * :honk test client");
  await expect(/ CAP \S+ LS :/);
  await sleep(1500);
  const ls = lines.filter((l) => / CAP \S+ LS /.test(l)).map((l) => l.replace(/^.* LS (\* )?:/, "")).join(" ").split(" ");
  // 2. NickServ before registration ends: expect 451 (or nothing).
  send("PRIVMSG NickServ :HELP");
  await sleep(1500);
  // 3. A REQ with one bogus cap: expect NAK of the whole set.
  send("CAP REQ :server-time bogus.example/nope");
  await expect(/ CAP \S+ (NAK|ACK) /);
  // 4. REQ the real caps a modern client wants, one REQ.
  const want = ["server-time", "message-tags", "batch", "labeled-response", "echo-message", "account-notify", "away-notify", "chghost", "extended-join", "multi-prefix", "userhost-in-names", "cap-notify", "invite-notify", "account-tag", "setname", "sasl", "draft/chathistory", "chathistory", "standard-replies"];
  const req = want.filter((c) => ls.some((x) => x === c || x.startsWith(c + "=")));
  send(`CAP REQ :${req.join(" ")}`);
  await expect(/ CAP \S+ ACK :.*server-time/);
  // 5. SASL with a mechanism that does not exist: expect 908 (list) and 904.
  send("AUTHENTICATE FOO");
  await expect(/ (904|908) /);
  await sleep(1500);
  // 6. SASL PLAIN for an account that does not exist: expect 904.
  send("AUTHENTICATE PLAIN");
  await expect(/(^| )AUTHENTICATE \+/);
  const nobody = `honknobody${rand}`;
  send(`AUTHENTICATE ${Buffer.from(`${nobody}\0${nobody}\0not-a-real-password`).toString("base64")}`);
  await expect(/ (90[2-8]) /);
  await sleep(1000);
  send("CAP END");
  await expect(/ 001 /, 30000);
  await expect(/ 376 | 422 /, 30000);
  await sleep(1500);
  // 7. Own channel. Learn our own prefix from the JOIN echo.
  send(`JOIN ${CHAN}`);
  const join = await expect(new RegExp(`JOIN :?${CHAN.replace(/[.*+?^${}()|[\]\\#-]/g, "\\$&")}`));
  log("--", `own prefix: ${join.replace(/^@\S+ /, "").split(" ")[0]}`);
  await expect(/ 366 /);
  // 8. A labeled PRIVMSG: does the echo carry the label?
  send(`@label=m1 PRIVMSG ${CHAN} :hello from a honk protocol test, nobody else is here`);
  await expect(/label=m1/);
  // 9. A labeled PING: ACK, or PONG with the label?
  send("@label=p1 PING :honk");
  await expect(/label=p1/);
  // 10. A line over 512 bytes: 417, or cut?
  send(`PRIVMSG ${CHAN} :${"long-line-test ".repeat(40)}END`);
  await sleep(2000);
  // 11. A gentle rate check: 8 short lines, 1 second apart, to our own channel.
  for (let i = 1; i <= 8; i++) { send(`PRIVMSG ${CHAN} :rate check ${i}/8 at 1 line per second`); await sleep(1000); }
  await sleep(2000);
  // 12. CHATHISTORY, if offered.
  if (ls.some((x) => /chathistory/.test(x))) { send(`@label=h1 CHATHISTORY LATEST ${CHAN} * 10`); await sleep(3000); }
  // 13. Leave politely.
  send(`PART ${CHAN} :done, thanks`);
  await sleep(1000);
  send("QUIT :honk protocol test done");
  await sleep(3000);
  finish();
}
main().catch((e) => { log("--", `script error: ${e.message}`); send("QUIT :honk protocol test done"); setTimeout(finish, 2000); });
setTimeout(() => { log("--", "overall timeout"); send("QUIT :honk protocol test done"); setTimeout(finish, 2000); }, 120000);
