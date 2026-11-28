// Claims 2, 13, 14 and the session for 16: CAP LS 302 on plain and TLS,
// full ISUPPORT, then a normal session with common commands.
import { run, servers, nick, Probe, sleep } from "./lib.ts";

const WANT = ["multi-prefix", "server-time", "message-tags", "batch", "echo-message", "labeled-response", "away-notify", "account-notify", "extended-join", "chghost", "invite-notify", "cap-notify", "setname", "userhost-in-names", "account-tag", "draft/chathistory", "draft/multiline", "draft/event-playback", "soju.im/bouncer-networks", "standard-replies"];

function offered(lines: string[]) {
  const caps = new Set<string>();
  for (const l of lines) {
    const m = / CAP \S+ LS (?:\* )?:(.*)$/.exec(l);
    if (m) for (const c of m[1]!.split(" ")) caps.add(c.split("=")[0]!);
  }
  return caps;
}

await Promise.all(servers().map((s) => run("02-14-caps", s, async (t) => {
  for (const variant of [s, `${s}-tls`]) {
    if (variant === "insp-b-tls") continue;
    t.note(`--- CAP LS 302 on ${variant}`);
    const p = await Probe.open("a", variant, t);
    p.send("CAP LS 302");
    await p.waitFor(/ CAP \S+ LS (?!\*)/, 5000);
    p.send("CAP LS");
    await p.waitFor(/ CAP \S+ LS (?!\*)/, 5000);
    p.destroy();
    await sleep(200);
  }
})));

await Promise.all(servers().map((s) => run("13-16-session", s, async (t) => {
  const p = await Probe.open("a", s, t);
  const soju = s === "soju";
  p.send("CAP LS 302");
  if (soju) p.send("PASS labpass");
  const n = nick("sess");
  p.send(`NICK ${n}`);
  p.send(`USER ${soju ? "goose/ergo" : n} 0 * :session probe`);
  await p.waitFor(/ CAP \S+ LS (?!\*)/, 5000);
  const have = offered(p.received);
  const req = WANT.filter((c) => have.has(c));
  p.send(`CAP REQ :${req.join(" ")}`);
  await p.waitFor(/ CAP \S+ (ACK|NAK) /);
  p.send("CAP END");
  await p.waitFor(/ (376|422) /, 15000);
  const me = soju ? "goose" : n;
  const ch = "#sess" + (Date.now() % 10000);
  for (const cmd of [`JOIN ${ch}`, `MODE ${ch}`, `TOPIC ${ch} :hello topic`, `TOPIC ${ch}`, `NAMES ${ch}`, `WHO ${ch}`, `WHOIS ${me}`, `WHOWAS nosuchnick`, `MODE ${me}`, `MODE ${ch} +b`, `AWAY :gone`, `AWAY`, "MONITOR + nosuchnick", "LUSERS", "VERSION", "TIME", "ADMIN", "INFO", "LIST", "STATS u", "USERHOST " + me, "ISON " + me, "PRIVMSG nosuchnick :hi", `KICK ${ch} nosuchnick`, `INVITE nosuchnick ${ch}`, "BOGUSCMD", `PART ${ch}`]) {
    p.send(cmd);
    await sleep(soju ? 400 : 700);
  }
  await sleep(1500);
  p.close("bye");
  await p.done;
})));
