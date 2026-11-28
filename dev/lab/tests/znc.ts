// ZNC claims 1-7, 9-11 (claim 8 is tests/znc-ping.ts). Each claim writes
// results/znc-<claim>-znc.txt. Pick some with CLAIMS=caps,login,...
// ZNC user goose / labpass, network "ergo". The ergo side nick is zgoose.
import { run, client, nick, chan, sleep, Probe, type Transcript } from "./lib.ts";

const PASS = "goose/ergo:labpass";
const ALL = ["server-time", "batch", "cap-notify", "echo-message", "multi-prefix", "userhost-in-names",
  "znc.in/self-message", "away-notify", "account-notify", "extended-join", "chghost", "invite-notify",
  "account-tag", "message-tags", "labeled-response", "sasl", "setname"];

async function znc(t: Transcript, name: string, caps: string[] = [], o: { server?: string; opts?: object } = {}) {
  const p = await Probe.open(name, o.server ?? "znc", t, o.opts);
  const r = await p.register("zgoose", { caps, pass: PASS });
  if (r && / 001 /.test(r)) await p.waitFor(/ (376|422) /, 5000);
  return p;
}
/** Wait until no line came for `quietMs`. */
async function settle(p: Probe, quietMs = 1500, maxMs = 15000) {
  const end = performance.now() + maxMs;
  let n = -1;
  while (n !== p.received.length && performance.now() < end) {
    n = p.received.length;
    await sleep(quietMs);
  }
}
const want = new Set(process.env.CLAIMS?.split(",") ?? []);
const on = (c: string) => want.size === 0 || want.has(c);

if (on("caps")) await run("znc-caps", "znc", async (t) => {
  t.note("--- CAP LS 302 before PASS (ZNC does not know the user or network yet)");
  const a = await Probe.open("a", "znc", t);
  a.send("CAP LS 302");
  await a.waitFor(/ CAP /);
  a.send("CAP REQ :sasl");
  await a.waitFor(/ CAP /);
  a.send("CAP REQ :labeled-response");
  await a.waitFor(/ CAP /);
  a.send("CAP REQ :message-tags");
  await a.waitFor(/ CAP /);
  a.sendSecret(`PASS ${PASS}`, "PASS <hidden>");
  a.send("NICK zgoose");
  a.send("USER goose 0 * :probe");
  a.send("CAP REQ :server-time batch cap-notify");
  await a.waitFor(/ CAP /);
  a.send("CAP END");
  await a.waitFor(/ 376 /);
  await settle(a);
  t.note("--- CAP LS 302 and CAP LIST after registration (network bound)");
  a.send("CAP LS 302");
  await a.waitFor(/ CAP \S+ LS /);
  a.send("CAP LIST");
  await a.waitFor(/ CAP \S+ LIST /);
  a.destroy();

  t.note("--- PASS first, then CAP LS 302 (network known)");
  const b = await Probe.open("b", "znc", t);
  b.sendSecret(`PASS ${PASS}`, "PASS <hidden>");
  b.send("CAP LS 302");
  await b.waitFor(/ CAP /);
  b.send("CAP LS");
  await b.waitFor(/ CAP /);
  b.destroy();

  t.note("--- CAP LS 302 over TLS (port 16703)");
  const c = await Probe.open("c", "znc-tls", t);
  c.send("CAP LS 302");
  await c.waitFor(/ CAP /);
  c.destroy();
});

if (on("login")) await run("znc-login", "znc", async (t) => {
  t.note("--- 1. PASS goose/ergo:labpass");
  const a = await Probe.open("a", "znc", t);
  const r = await a.register("anynick", { pass: PASS });
  t.note(`register result: ${r}`);
  await a.waitFor(/ (376|422) /);
  await settle(a);
  a.destroy();

  t.note("--- 2. PASS labpass, USER goose/ergo");
  const b = await Probe.open("b", "znc", t);
  t.note(`register result: ${await b.register("zgoose", { pass: "labpass", user: "goose/ergo" })}`);
  await sleep(1000);
  b.destroy();

  t.note("--- 3. PASS goose:labpass (no network named; the user has one network)");
  const c = await Probe.open("c", "znc", t);
  t.note(`register result: ${await c.register("zgoose", { pass: "goose:labpass" })}`);
  await sleep(1500);
  c.destroy();

  t.note("--- 4. wrong password");
  const d = await Probe.open("d", "znc", t);
  t.note(`register result: ${await d.register("zgoose", { pass: "goose/ergo:wrong" })}`);
  await Promise.race([d.done, sleep(3000)]);
  d.destroy();

  t.note("--- 5. no PASS at all");
  const e = await Probe.open("e", "znc", t);
  e.send("NICK zgoose");
  e.send("USER goose 0 * :probe");
  await sleep(4000);
  t.note("--- 5b. PASS sent after the notice");
  e.send("PASS goose/ergo:labpass");
  await e.waitFor(/ 001 /, 5000);
  await sleep(1000);
  e.destroy();

  t.note("--- 6. SASL: AUTHENTICATE PLAIN without the cap (ZNC does not offer sasl)");
  const f = await Probe.open("f", "znc", t);
  f.send("CAP LS 302");
  await f.waitFor(/ CAP /);
  f.send("AUTHENTICATE PLAIN");
  await sleep(1500);
  f.send("NICK zgoose");
  f.send("USER goose 0 * :probe");
  await sleep(2000);
  f.destroy();

  t.note("--- 7. unknown network: PASS goose/nonet:labpass");
  const g = await Probe.open("g", "znc", t);
  t.note(`register result: ${await g.register("zgoose", { pass: "goose/nonet:labpass" })}`);
  await sleep(2000);
  g.destroy();
});

if (on("connect")) await run("znc-connect", "znc", async (t) => {
  for (const [name, caps] of [
    ["nocaps", []],
    ["st-batch", ["server-time", "batch"]],
    ["st-only", ["server-time"]],
    ["zncbatch-iso", ["znc.in/batch", "znc.in/server-time-iso"]],
  ] as Array<[string, string[]]>) {
    t.note(`--- connect with caps: ${caps.join(" ") || "(none)"}`);
    const p = await Probe.open(name, "znc", t);
    await p.register("zgoose", { caps, pass: PASS });
    await settle(p);
    p.destroy();
    await sleep(500);
  }
});

if (on("playback")) await run("znc-playback", "znc", async (t) => {
  const ch = "#honk";
  const e = await client(t, "e", "ergo", nick("ze"));
  e.send(`JOIN ${ch}`);
  await e.waitFor(/ 366 /);
  for (let i = 1; i <= 3; i++) {
    e.send(`PRIVMSG ${ch} :playback line ${i}`);
    await sleep(1100);
  }
  e.send(`PRIVMSG zgoose :private line for playback`);
  await sleep(1000);
  const caps = ["server-time", "batch", "znc.in/playback", "znc.in/self-message"];
  t.note("--- connect with znc.in/playback: the buffer should not be sent by itself");
  const a = await znc(t, "a", caps);
  await settle(a);
  t.note("--- LIST");
  a.send("PRIVMSG *playback :LIST");
  await settle(a);
  t.note("--- PLAY * 0");
  a.send("PRIVMSG *playback :PLAY * 0");
  await settle(a);
  // A timestamp between line 1 and line 2 (seconds, with a fraction).
  const l2 = a.received.find((l) => l.includes("playback line 2"));
  const ts = l2 && /time=([^; ]+)/.exec(l2)?.[1];
  if (ts) {
    const from = (Date.parse(ts) - 500) / 1000;
    t.note(`--- PLAY ${ch} ${from} (0.5 s before line 2, ${ts})`);
    a.send(`PRIVMSG *playback :PLAY ${ch} ${from}`);
    await settle(a);
    t.note(`--- PLAY ${ch} ${from} ${from + 1} (one second window)`);
    a.send(`PRIVMSG *playback :PLAY ${ch} ${from} ${from + 1}`);
    await settle(a);
    t.note(`--- PLAY ${ch} with an ISO timestamp (${ts}); the module uses ToDouble`);
    a.send(`PRIVMSG *playback :PLAY ${ch} ${ts}`);
    await settle(a);
  }
  t.note("--- PLAY of the query buffer only, by nick");
  a.send(`PRIVMSG *playback :PLAY ${e.received.length ? "*" : "*"} 0`.replace("PLAY * 0", `PLAY ${"ze*"} 0`));
  await settle(a);
  t.note("--- PLAY #nosuch 0 and a bad command");
  a.send("PRIVMSG *playback :PLAY #nosuch 0");
  await settle(a, 1000);
  a.send("PRIVMSG *playback :HELP");
  await settle(a, 1000);
  t.note("--- a live line from ergo while the playback client is attached (time tag added?)");
  e.send(`PRIVMSG ${ch} :live line`);
  await a.waitFor(/live line/);
  a.send("PING :x");
  await a.waitFor(/PONG/);
  a.destroy();
  e.close("bye");
});

if (on("away")) await run("znc-away", "znc", async (t) => {
  const ch = "#honk";
  const caps = ["server-time", "batch", "znc.in/self-message"];
  t.note("--- 1. a ZNC client connects and leaves; then an ergo client talks");
  const a = await znc(t, "a", caps);
  await settle(a);
  a.close("going away");
  await sleep(1000);
  const e = await client(t, "e", "ergo", nick("za"));
  e.send(`JOIN ${ch}`);
  await e.waitFor(/ 366 /);
  for (let i = 1; i <= 3; i++) {
    e.send(`PRIVMSG ${ch} :while you were away ${i}`);
    await sleep(700);
  }
  e.send(`NOTICE ${ch} :a notice while away`);
  e.send(`PRIVMSG ${ch} :\x01ACTION waves while away\x01`);
  e.send(`PRIVMSG zgoose :a private message while away`);
  e.send(`TOPIC ${ch} :topic set while away`);
  await sleep(1500);
  e.send(`PART ${ch} :leaving`);
  await sleep(1000);
  t.note("--- 2. reconnect with server-time and batch");
  const b = await znc(t, "b", caps);
  await settle(b);
  b.destroy();
  t.note("--- 3. reconnect with no caps (timestamps go into the text?)");
  const c = await znc(t, "c", []);
  await settle(c);
  c.destroy();
  e.close("bye");
});

if (on("echo")) await run("znc-echo", "znc", async (t) => {
  const ch = "#honk";
  const e = await client(t, "e", "ergo", nick("zx"), { caps: ["server-time", "message-tags"] });
  e.send(`JOIN ${ch}`);
  await e.waitFor(/ 366 /);
  const a = await znc(t, "a", ["server-time", "batch", "echo-message", "message-tags"]);
  const b = await znc(t, "b", ["server-time", "batch", "znc.in/self-message"]);
  const c = await znc(t, "c", ["server-time", "batch"]);
  const d = await znc(t, "d", ["server-time", "batch", "echo-message", "znc.in/self-message"]);
  await Promise.all([a, b, c, d].map((p) => settle(p)));
  for (const p of [a, b, c, d]) p.mark();
  t.note("a: echo-message; b: znc.in/self-message; c: neither; d: both");
  t.note("--- a sends to the channel");
  a.send(`PRIVMSG ${ch} :from a to channel`);
  await sleep(2000);
  t.note("--- a sends a private message to the ergo client");
  a.send(`PRIVMSG ${e.received.length ? (/ 001 (\S+)/.exec(e.received.find((l) => / 001 /.test(l))!)![1]) : "x"} :from a in private`);
  await sleep(2000);
  t.note("--- c (no caps) sends to the channel");
  c.send(`PRIVMSG ${ch} :from c to channel`);
  await sleep(2000);
  t.note("--- d sends a NOTICE and a TAGMSG");
  d.send(`NOTICE ${ch} :notice from d`);
  d.send(`@+typing=active TAGMSG ${ch}`);
  await sleep(2000);
  t.note("--- a sends a labeled PRIVMSG (labeled-response is not offered)");
  a.send(`@label=L1 PRIVMSG ${ch} :labeled from a`);
  await sleep(2000);
  for (const p of [a, b, c, d]) p.destroy();
  e.close("bye");
});

if (on("upstream")) await run("znc-upstream", "znc", async (t) => {
  const a = await znc(t, "a", ["server-time", "batch", "cap-notify", "multi-prefix"]);
  await settle(a);
  t.note("--- the server-dependent caps came by CAP NEW; request them now");
  a.send("CAP REQ :away-notify account-notify extended-join account-tag");
  await a.waitFor(/ CAP \S+ (ACK|NAK)/);
  a.send("CAP LIST");
  await a.waitFor(/ CAP \S+ LIST/);
  const t0 = performance.now();
  const back = async (what: string) => {
    const l = await a.waitFor(/ JOIN :?#znc/, 120000);
    t.note(`${what}: #znc rejoined ${l ? `after ${((performance.now() - t0) / 1000).toFixed(1)} s` : "NOT within 120 s"}`);
    await settle(a, 3000, 20000);
    a.send("CAP LIST");
    await a.waitFor(/ CAP \S+ LIST/);
  };
  t.note("--- PRIVMSG *status :jump");
  a.mark();
  a.send("PRIVMSG *status :jump");
  await back("jump");
  t.note("--- PRIVMSG *status :disconnect, then connect after 5 s");
  a.send("PRIVMSG *status :disconnect");
  await sleep(5000);
  a.send("CAP LIST");
  await a.waitFor(/ CAP \S+ LIST/);
  a.mark();
  const t1 = performance.now();
  a.send("PRIVMSG *status :connect");
  const l = await a.waitFor(/ JOIN :?#znc/, 120000);
  t.note(`connect: #znc rejoined ${l ? `after ${((performance.now() - t1) / 1000).toFixed(1)} s` : "NOT within 120 s"}`);
  await settle(a, 3000, 20000);
  a.send("CAP LIST");
  await a.waitFor(/ CAP \S+ LIST/);
  a.destroy();
});

if (on("flood")) await run("znc-flood", "znc", async (t) => {
  const ch = chan("zf");
  const a = await znc(t, "a", ["server-time"]);
  t.note("--- flood settings of network ergo (defaults, not set in znc.conf)");
  for (const v of ["FloodRate", "FloodBurst", "JoinDelay"]) {
    a.send(`PRIVMSG *controlpanel :GetNetwork ${v} goose ergo`);
    await a.waitFor(/controlpanel/);
  }
  a.send(`JOIN ${ch}`);
  await a.waitFor(/ 366 /);
  const e = await client(t, "e", "ergo", nick("zf"), { caps: ["server-time"] });
  e.send(`JOIN ${ch}`);
  await e.waitFor(/ 366 /);
  await sleep(500);
  t.note("--- a sends 50 PRIVMSG at once; e (on ergo) times each one");
  const t0 = performance.now();
  for (let i = 1; i <= 50; i++) a.send(`PRIVMSG ${ch} :flood ${i}`);
  const times: number[] = [];
  for (let i = 1; i <= 50; i++) {
    const l = await e.waitFor(new RegExp(`flood ${i}$`), 60000);
    if (!l) break;
    times.push((performance.now() - t0) / 1000);
  }
  t.note(`e got ${times.length} of 50. Arrival (s): ${times.map((x) => x.toFixed(2)).join(" ")}`);
  a.send("PING :afterflood");
  await a.waitFor(/PONG/);
  t.note(`a: ${a.closed ? "DISCONNECTED" : "still connected"}`);
  a.send(`PART ${ch}`);
  await sleep(1000);
  a.destroy();
  e.close("bye");
});

if (on("long")) await run("znc-long", "znc", async (t) => {
  const ch = chan("zl");
  let a = await znc(t, "a", ["server-time"]);
  await settle(a);
  a.mark();
  t.note("--- how long does a JOIN through ZNC take?");
  const j0 = performance.now();
  a.send(`JOIN ${ch}`);
  await a.waitFor(new RegExp(` 366 \\S+ ${ch} `), 30000);
  t.note(`JOIN ${ch} took ${((performance.now() - j0) / 1000).toFixed(2)} s`);
  const e = await client(t, "e", "ergo", nick("zl"), { caps: ["server-time"] });
  e.send(`JOIN ${ch}`);
  await e.waitFor(/ 366 /);
  await sleep(500);
  for (const n of [600, 1200, 2100, 9000]) {
    const text = "x".repeat(n - `PRIVMSG ${ch} :`.length - 2 - 4) + "END!";
    t.note(`--- a sends a PRIVMSG of ${n} bytes with CRLF`);
    a.send(`PRIVMSG ${ch} :${text}`);
    await sleep(2500);
    if (a.closed) break;
  }
  t.note(`e got lengths: ${e.received.filter((l) => / PRIVMSG /.test(l)).map((l) => Buffer.byteLength(l) + 2).join(", ")}`);
  if (a.closed) {
    t.note("--- a was closed; connect again for the JOIN test");
    a = await znc(t, "a2", ["server-time"]);
    await settle(a);
  }
  t.note("--- JOIN of 45 channels of 12 characters");
  const names = Array.from({ length: 45 }, (_, i) => `#zj${String(i).padStart(2, "0")}abcdefgh`);
  a.mark();
  a.send(`JOIN ${names.join(",")}`);
  await settle(a, 3000, 60000);
  const joined = new Set(a.received.filter((l) => / JOIN /.test(l)).map((l) => / JOIN :?(\S+)/.exec(l)![1]));
  t.note(`joined ${[...joined].filter((n) => names.includes(n!)).length} of 45; other JOINs: ${[...joined].filter((n) => !names.includes(n!)).join(" ")}`);
  t.note("--- PART them again, so the ZNC state stays clean");
  a.send(`PART ${names.slice(0, 20).join(",")}`);
  await sleep(1500);
  a.send(`PART ${names.slice(20).join(",")},${ch}`);
  await settle(a, 3000, 30000);
  a.destroy();
  e.close("bye");
});
