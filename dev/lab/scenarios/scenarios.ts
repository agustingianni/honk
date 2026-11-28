/**
 * The live scenarios. Each runs on one server and returns PASS, FAIL or N/A with a
 * reason. bans.ts has the K-line part of h, because it needs a container.
 */

import {
  DEFAULT_CAPS,
  fetchHistory,
  nickOf,
  parseCtcp,
  tcpTransport,
  type Line,
  type ProtocolEvent,
  type SessionOptions,
  type Transport,
} from "../../../src/irc/protocol/index.ts";
import { byteLength } from "../../../src/irc/protocol/splitter.ts";
import {
  chan,
  check,
  client,
  collect,
  docker,
  fail,
  isBouncer,
  LAB_SERVERS,
  na,
  nick,
  Raw,
  sleep,
  stateText,
  type Client,
  type Outcome,
  type ServerName,
  type Transcript,
} from "./lib.ts";

export type Scenario = (t: Transcript, s: ServerName) => Promise<Outcome>;

/** RPL_ENDOFNAMES for this channel. soju sends a 366 for every replayed channel too. */
const endOfNames = (ch: string) => (l: Line) => l.msg.command === "366" && l.msg.params[1] === ch;
const isMotdEnd = (l: Line) => l.msg.command === "376" || l.msg.command === "422";
const TOKENS = ["NETWORK", "CASEMAPPING", "CHATHISTORY", "TARGMAX"];
const tokens = (c: Client) => TOKENS.map((k) => `${k}=${c.s.isupport.get(k) ?? "-"}`).join(" ");
const mine = (c: Client) => (l: Line) => l.msg.command === "JOIN" && nickOf(l.msg) === c.s.nick;

/** a. Register on plain and on TLS; caps and ISUPPORT read. */
export const a: Scenario = async (t, s) => {
  const out: string[] = [];
  let ok = true;
  for (const useTls of [false, true]) {
    if (useTls && LAB_SERVERS[s].tls === undefined) continue;
    const c = await client(t, useTls ? "tls" : "plain", { server: s, useTls });
    const st = c.s.state;
    const connects = c.states.flatMap((x) => (x.kind === "connecting" ? [`${x.port}${x.tls ? "/tls" : ""}`] : []));
    t.note(`${c.who}: ${stateText(st)}; connects: ${connects.join(" -> ")}`);
    t.note(`${c.who}: caps on: ${[...c.s.caps.enabled].join(" ")}`);
    t.note(`${c.who}: ${tokens(c)}`);
    const ready = c.events.some((e) => e.kind === "ready");
    ok &&= st.kind === "registered" && ready && c.s.isupport.has("NETWORK") && c.s.isupport.has("CASEMAPPING");
    out.push(`${useTls ? "tls" : "plain"}: ${connects.join("->")} ${st.kind}${ready ? ", ready" : ", no ready"}`);
    if (!useTls) out.push(tokens(c), `${c.s.caps.enabled.size} caps`);
    c.stop();
  }
  return check(ok, out.join("; "));
};

/** Waits and counts connects, to see a reconnect loop. */
async function stoppedFor(c: Client, ms: number): Promise<{ code: string | undefined; text: string; connects: number }> {
  const st = await c.state((x) => x.kind === "stopped" || x.kind === "registered", 20_000);
  await sleep(ms);
  const connects = c.states.filter((x) => x.kind === "connecting").length;
  return { code: st?.kind === "stopped" ? st.fatal?.code : undefined, text: stateText(st), connects };
}

/**
 * b. SASL PLAIN with a UTF-8 password where the server has sasl; the NickServ method
 * on Solanum + Atheme; a password where the server has no sasl stops at once.
 */
export const b: Scenario = async (t, s) => {
  if (s === "ergo") {
    const account = nick("sx");
    const password = "pässwörd-日本";
    const reg = await client(t, "reg", { server: s, nick: account });
    reg.s.send("PRIVMSG", ["NickServ", `REGISTER ${password}`]);
    const r = await reg.line((l) => nickOf(l.msg) === "NickServ" && /regist/i.test(l.msg.params[1] ?? ""), 10_000);
    t.note(`NickServ: ${r?.msg.params[1]}`);
    reg.stop();
    await sleep(500);
    const c = await client(t, "sasl", { server: s, nick: account, password });
    const ok = c.s.state.kind === "registered" && c.lines.some((l) => l.msg.command === "903");
    const st = stateText(c.s.state);
    c.stop();
    return check(ok, `SASL PLAIN, account ${account}, password "${password}": ${st}, 903 ${ok ? "seen" : "missing"}`);
  }
  if (s === "soju") {
    const c = await client(t, "sasl", { server: s, serverPassword: undefined, password: "labpass" });
    const ok = c.s.state.kind === "registered" && c.lines.some((l) => l.msg.command === "903");
    const st = stateText(c.s.state);
    c.stop();
    return check(ok, `SASL PLAIN goose/ergo: ${st}, 903 ${ok ? "seen" : "missing"}`);
  }
  if (s === "solanum") {
    // Atheme accounts from the lab setup: umlaut / pässwörd-日本, goose / labpass.
    const out: string[] = [];
    const c = await client(t, "sasl", { server: s, nick: nick("um"), username: "umlaut", password: "pässwörd-日本" });
    const ready = c.events.find((e) => e.kind === "ready");
    const saslOk = c.s.state.kind === "registered" && ready?.kind === "ready" && ready.account === "umlaut";
    out.push(`SASL PLAIN umlaut, UTF-8 password: ${stateText(c.s.state)}, account ${ready?.kind === "ready" ? ready.account : "-"}`);
    c.stop();

    const n = await client(t, "ns", { server: s, nick: nick("ns"), username: "goose", password: "labpass", authMethod: "NickServ" });
    const at001 = n.lines.findIndex((l) => l.msg.command === "001");
    const identifyAfter001 = n.sent.findIndex((l) => l.startsWith("PRIVMSG NickServ :IDENTIFY"));
    const r = n.events.findIndex((e) => e.kind === "ready");
    const e900 = n.events.findIndex((e) => e.kind === "message" && e.line.msg.command === "900");
    const nsReady = n.events[r];
    const account = nsReady?.kind === "ready" ? nsReady.account : undefined;
    // #honk-reg is +r: only logged-in users may join. A JOIN before 900 got 477 in the lab.
    n.s.join([{ name: "#honk-reg" }]);
    const joined = await n.line((l) => endOfNames("#honk-reg")(l) || l.msg.command === "477", 10_000);
    const nsOk = at001 >= 0 && identifyAfter001 >= 0 && e900 >= 0 && r > e900 && account === "goose" && joined?.msg.command === "366";
    out.push(
      `NickServ: IDENTIFY sent after 001: ${identifyAfter001 >= 0}; ready after 900: ${r > e900 && e900 >= 0}; account ${account ?? "-"}; JOIN #honk-reg (+r) after ready: ${joined?.msg.command ?? "no answer"}`,
    );
    n.s.send("PART", ["#honk-reg"]);
    await sleep(300);
    n.stop();
    return check(saslOk && nsOk, out.join("; "));
  }
  // InspIRCd, UnrealIRCd and ZNC offer no sasl cap in the lab.
  const c = await client(t, "sasl", { server: s, ready: false, password: "pässwörd" });
  const r = await stoppedFor(c, 10_000);
  const offered = c.s.caps.offered.has("sasl") ? "offers sasl" : "no sasl cap";
  c.stop();
  return check(r.code === "sasl-unavailable" && r.connects === 1, `password, ${offered}: ${r.text}; ${r.connects} connect(s) in 10 s`);
};

/**
 * s. Solanum's services hung, then down (Atheme paused, then stopped, for about a
 * minute each). The attempt must end with a reason and retry, not stop, and log in
 * once the services are back.
 */
export const services: Scenario = async (t, s) => {
  if (s !== "solanum") return na("only Solanum has separate services (Atheme) in the lab");
  const atheme = "honklab-atheme-1";
  const out: string[] = [];
  let ok = true;

  t.note(`--- docker pause ${atheme}`);
  docker("pause", atheme);
  let c: Client | undefined;
  try {
    c = await client(t, "hung", { server: s, useTls: false, nick: nick("hg"), username: "goose", password: "labpass", ready: false });
    const start = performance.now();
    const w = await c.state((x) => x.kind === "waiting" || x.kind === "stopped", 40_000);
    const secs = ((performance.now() - start) / 1000).toFixed(1);
    out.push(`hung: ${stateText(w)} after ${secs} s`);
    ok &&= w?.kind === "waiting" && /did not answer in 20 s/.test(w.why);
  } finally {
    t.note(`--- docker unpause ${atheme}`);
    docker("unpause", atheme);
  }
  const back = await c.state((x) => x.kind === "registered" || x.kind === "stopped", 90_000);
  out.push(`after unpause: ${stateText(back)}, ${c.states.filter((x) => x.kind === "connecting").length} connects`);
  ok &&= back?.kind === "registered";
  c.stop();
  await sleep(1000);

  t.note(`--- docker stop ${atheme}`);
  docker("stop", atheme);
  let d: Client | undefined;
  try {
    await sleep(2000);
    d = await client(t, "down", { server: s, useTls: false, nick: nick("dn"), username: "goose", password: "labpass", ready: false });
    const w = await d.state((x) => x.kind === "waiting" || x.kind === "stopped", 30_000);
    out.push(`down: ${stateText(w)}`);
    ok &&= w?.kind === "waiting" && /906/.test(w.why);
  } finally {
    t.note(`--- docker start ${atheme}`);
    docker("start", atheme);
  }
  const back2 = await d.state((x) => x.kind === "registered" || x.kind === "stopped", 120_000);
  const stops = d.states.filter((x) => x.kind === "stopped").length;
  out.push(`after start: ${stateText(back2)}, ${d.states.filter((x) => x.kind === "connecting").length} connects, ${stops} stops`);
  ok &&= back2?.kind === "registered";
  d.stop();
  return check(ok, out.join("; "));
};

/**
 * A transport that adds one cap the server doesn't offer to the first CAP REQ, so the
 * server refuses the whole REQ. Only the lab needs this seam.
 */
function bogusCapTransport(): Transport {
  let done = false;
  return {
    async open(target, signal) {
      const link = await tcpTransport.open(target, signal);
      return {
        ...link,
        write: (line) => {
          if (!done && line.startsWith("CAP REQ :")) {
            done = true;
            return link.write(line + " honk.test/bogus");
          }
          link.write(line);
        },
      };
    },
  };
}

/** c. One bogus cap in the REQ: the retry per cap still gets the real caps. */
export const c: Scenario = async (t, s) => {
  const cl = await client(t, "nak", { server: s, transport: bogusCapTransport() });
  const reqs = cl.sent.filter((l) => l.startsWith("CAP REQ"));
  const naks = cl.lines.filter((l) => l.msg.command === "CAP" && l.msg.params[1] === "NAK").length;
  const real = ["batch", "server-time", "message-tags"].filter((x) => cl.s.caps.offered.has(x));
  const st = stateText(cl.s.state);
  const ok = cl.s.state.kind === "registered" && real.every((x) => cl.s.caps.has(x)) && !cl.s.caps.has("honk.test/bogus") && naks >= 2;
  cl.stop();
  return check(ok, `${reqs.length} REQ lines (1, then one per name), ${naks} NAKs, ${cl.s.caps.enabled.size} caps on, ${st}`);
};

/** d. Join 45 channels of 12 characters; join() holds back what CHANLIMIT refuses. */
export const d: Scenario = async (t, s) => {
  const cl = await client(t, "j", { server: s });
  const base = `#d${(Date.now() % 1_000_000).toString(36)}`;
  const names = Array.from({ length: 45 }, (_, i) => (base + i.toString().padStart(3, "0")).padEnd(12, "x"));
  const r = cl.s.join(names.map((name) => ({ name })));
  t.note(`JOIN lines: ${r.lines.map(byteLength).join(", ")} bytes; refused by join(): ${r.refused.length}`);
  if (r.refused[0]) t.note(`refused reason: ${r.refused[0].reason}`);
  const limit = cl.s.isupport.chanlimit("#")?.limit ?? Infinity;
  const expectJoined = Math.min(45, limit);
  const got = await collect(
    cl,
    (l) => mine(cl)(l) || l.msg.command === "405",
    (g) => g.filter((l) => mine(cl)(l) && names.includes(l.msg.params[0] ?? "")).length >= expectJoined,
    isBouncer(s) ? 240_000 : 30_000,
  );
  await sleep(1000);
  const joined = got.filter(mine(cl)).map((l) => l.msg.params[0] ?? "").filter((n) => n.startsWith(base));
  const e405 = cl.lines.filter((l) => l.msg.command === "405").length;
  const unknown = joined.filter((n) => !names.includes(n));
  // A Bouncer keeps channels: leave them, 15 per line to stay under 512 bytes.
  if (isBouncer(s)) for (let n = 0; n < names.length; n += 15) cl.s.send("PART", [names.slice(n, n + 15).join(",")]);
  await sleep(1000);
  cl.stop();
  const ok = joined.length === expectJoined && r.refused.length === 45 - expectJoined && e405 === 0 && unknown.length === 0;
  return check(
    ok,
    `${r.lines.length} JOIN lines (${r.lines.map(byteLength).join("+")} bytes); CHANLIMIT ${limit}; ${joined.length} joined, ${r.refused.length} held back by join(), ${e405} refused with 405, ${unknown.length} cut or unknown names`,
  );
};

/** Two clients in one channel. Through a Bouncer the sender is a direct ergo client. */
async function pair(t: Transcript, s: ServerName, o: Partial<SessionOptions> = {}, receiver: ServerName = s, sender: ServerName = isBouncer(s) ? "ergo" : s) {
  const ch = chan("e");
  const A = await client(t, "A", { server: sender, ...o });
  A.s.join([{ name: ch }]);
  await A.line(endOfNames(ch));
  const B = await client(t, "B", { server: receiver });
  B.s.join([{ name: ch }]);
  await B.line(endOfNames(ch));
  await sleep(500);
  return { A, B, ch };
}

/** e. Long text, /me and Latin-1 seen by a second client. */
export const e: Scenario = async (t, s) => {
  // On InspIRCd the receiver is on insp-b, so every line crosses the server link.
  const { A, B, ch } = await pair(t, s, {}, s === "insp-a" ? "insp-b" : s);
  const out: string[] = [];
  let ok = true;
  const fromA = (l: Line) => l.msg.command === "PRIVMSG" && nickOf(l.msg) === A.s.nick && l.msg.params[0] === ch;

  let text = "";
  for (let i = 0; byteLength(text) < 1500; i++) text += ["hello", "😀👍🏽", "กินข้าวแล้วหรือยัง", "👨‍👩‍👧‍👦", "naïve"][i % 5] + " ";
  text = text.trimEnd();
  const parts = A.s.say(ch, text);
  const got = await collect(B, fromA, (g) => g.length >= parts.length, 20_000);
  const exact = got.map((l) => l.msg.params[1]).join("") === text;
  ok &&= exact && got.length === parts.length;
  out.push(`text ${byteLength(text)} bytes: ${parts.length} parts (${parts.map(byteLength).join("/")}), B got ${got.length}, joins back exactly: ${exact}`);

  const me = "waves ".repeat(167).slice(0, 1000);
  const meParts = A.s.say(ch, me, { action: true });
  const meGot = await collect(B, (l) => fromA(l) && !got.includes(l), (g) => g.length >= meParts.length, 20_000);
  const allActions = meGot.every((l) => parseCtcp(l.msg.params[1] ?? "")?.command === "ACTION");
  const meJoined = meGot.map((l) => parseCtcp(l.msg.params[1] ?? "")?.text ?? "").join("");
  ok &&= allActions && meJoined === me && meGot.length === meParts.length;
  out.push(`/me 1000 chars: ${meParts.length} parts, all ACTION: ${allActions}, exact: ${meJoined === me}`);

  const p = await Raw.open("P", isBouncer(s) ? "ergo" : s, t);
  await p.register(nick("lp"));
  p.send(`JOIN ${ch}`);
  await p.waitFor(/ 366 /, 5000);
  const raw = Buffer.concat([Buffer.from(`PRIVMSG ${ch} :caf`), Buffer.from([0xe9, 0x20, 0x80, 0x20]), Buffer.from("na"), Buffer.from([0xef]), Buffer.from("ve\r\n")]);
  p.sendBytes(new Uint8Array(raw), "PRIVMSG with Latin-1 bytes caf\\xe9 \\x80 na\\xefve");
  const lat = await B.line((l) => l.msg.command === "PRIVMSG" && (l.msg.params[1] ?? "").startsWith("caf"), 8000);
  await sleep(1000);
  if (lat) {
    ok &&= lat.msg.params[1] === "café € naïve" && lat.encoding === "windows-1252";
    out.push(`Latin-1: B got ${JSON.stringify(lat.msg.params[1])} as ${lat.encoding}`);
  } else {
    const refusal = p.lines.find((l) => /FAIL|INVALID_UTF8| 4\d\d /.test(l));
    out.push(`Latin-1: not relayed (${refusal ?? "no reply"})`);
  }
  p.close();
  if (isBouncer(s)) B.s.send("PART", [ch]);
  await sleep(300);
  A.stop();
  B.stop();
  return check(ok, (s === "insp-a" ? "B on insp-b; " : "") + out.join("; "));
};

/** f. A paste of 50 lines of about 400 bytes, with the default pacing. */
export const f: Scenario = async (t, s) => {
  // On ZNC the paste goes through ZNC to a direct ergo client.
  const { A, B, ch } = s === "znc" ? await pair(t, s, {}, "ergo", "znc") : await pair(t, s);
  const line = (i: number) => `paste line ${String(i).padStart(2, "0")} ` + "lorem ipsum dolor sit amet ".repeat(13);
  const start = performance.now();
  for (let i = 0; i < 50; i++) A.s.say(ch, line(i));
  const got = await collect(B, (l) => l.msg.command === "PRIVMSG" && nickOf(l.msg) === A.s.nick, (g) => g.length >= 50 || A.s.state.kind !== "registered", 300_000);
  const secs = ((performance.now() - start) / 1000).toFixed(1);
  const killed = A.s.state.kind !== "registered";
  const sentEvents = A.events.filter((e) => e.kind === "sent").length;
  if (isBouncer(s)) B.s.send("PART", [ch]);
  await sleep(300);
  A.stop();
  B.stop();
  return check(!killed && got.length === 50, `${got.length}/50 in ${secs} s${killed ? `, KILLED: ${stateText(A.s.state)}` : ""}; ${sentEvents} sent events`);
};

/** g. CHATHISTORY with request(); History lines get the typed view, CTCP included. */
export const g: Scenario = async (t, s) => {
  if (s === "insp-a" || s === "solanum") return na("no draft/chathistory cap");
  if (s === "znc") return na("no draft/chathistory; ZNC's History is znc.in/playback (scenario z)");
  const cl = await client(t, "h", { server: s, caps: [...DEFAULT_CAPS, "draft/multiline"] });
  if (!cl.s.caps.has("draft/chathistory")) {
    cl.stop();
    return fail(`draft/chathistory not on (offered: ${cl.s.caps.offered.has("draft/chathistory")})`);
  }
  const ch = chan("g");
  cl.s.join([{ name: ch }]);
  await cl.line(endOfNames(ch));
  if (s === "unreal") {
    cl.s.send("MODE", [ch, "+H", "100:1d"]); // UnrealIRCd keeps History only with +H
    await cl.line((l) => l.msg.command === "MODE");
  }
  const out: string[] = [];
  if (s === "ergo") {
    cl.s.send("BATCH", ["+ml1", "draft/multiline", ch]);
    cl.s.send("PRIVMSG", [ch, "multiline part one"], { tags: { batch: "ml1" } });
    cl.s.send("PRIVMSG", [ch, "multiline part two"], { tags: { batch: "ml1" } });
    cl.s.send("BATCH", ["-ml1"]);
    await cl.line((l) => l.msg.command === "BATCH" && (l.msg.params[0] ?? "").startsWith("-"), 10_000);
  }
  for (let i = 0; i < 10; i++) cl.s.say(ch, `history line ${i}`);
  cl.s.say(ch, "waves at history", { action: true });
  const echoes = await collect(
    cl,
    (l) => l.msg.command === "PRIVMSG" && (l.msg.params[1] ?? "").startsWith("history line") && l.batch === undefined,
    (x) => x.length >= 10,
    30_000,
  );
  // Through soju the echoes come at its upstream pace (10 lines, then 1 per 2 s).
  await cl.line((l) => l.batch === undefined && parseCtcp(l.msg.params[1] ?? "")?.text === "waves at history", 30_000);
  await sleep(1500);
  const latest = await fetchHistory(cl.s, "LATEST", ch, "*", 20);
  const lbl = cl.sent.filter((l) => l.includes("CHATHISTORY LATEST")).at(-1) ?? "";
  out.push(`LATEST 20: ${latest.messages.length} messages (labeled: ${lbl.startsWith("@label=")}, reply batch: ${latest.batch.parent ? latest.batch.parent.type + " > " : ""}${latest.batch.type})`);
  const action = latest.messages.find((m) => m.view?.type === "privmsg" && m.view.ctcp?.command === "ACTION");
  const actionText = action?.view?.type === "privmsg" ? action.view.ctcp?.text : undefined;
  out.push(`/me in History: view ${action ? `privmsg with ctcp ACTION "${actionText}"` : "missing"}`);
  const ref = echoes[7]?.msg.tags.get("msgid");
  const at = ref && s !== "soju" ? `msgid=${ref}` : `timestamp=${echoes[7]?.msg.tags.get("time")}`;
  const before = await fetchHistory(cl.s, "BEFORE", ch, at, 3);
  const texts = before.messages.map((m) => (m.view?.type === "privmsg" ? m.view.text : "?"));
  out.push(`BEFORE ${at.split("=")[0]} of line 7, 3: ${texts.map((x) => x.replace("history line ", "#")).join(",")}`);
  let ok = latest.messages.length >= 10 && before.messages.length === 3 && texts.at(-1) === "history line 6" && actionText === "waves at history";
  if (s === "ergo" || s === "soju") ok &&= lbl.startsWith("@label=");
  if (s === "ergo") {
    const ml = latest.messages.find((m) => m.view?.type === "privmsg" && m.view.text.includes("multiline part one"));
    const mlText = ml?.view?.type === "privmsg" ? ml.view.text : undefined;
    ok &&= mlText === "multiline part one\nmultiline part two" && ml?.lines.length === 2;
    out.push(`multiline in History: ${JSON.stringify(mlText)} from ${ml?.lines.length} lines`);
  }
  const big = await fetchHistory(cl.s, "LATEST", ch, "*", 2000).then(
    (r) => `limit sent ${r.limit}, ${r.messages.length} messages`,
    (err: unknown) => `rejected: ${err instanceof Error ? err.message : String(err)}`,
  );
  out.push(`LATEST 2000 (CHATHISTORY=${cl.s.chathistoryLimit}): ${big}`);
  ok &&= !big.startsWith("rejected");
  if (s === "soju") cl.s.send("PART", [ch]);
  await sleep(500);
  cl.stop();
  return check(ok, out.join("; "));
};

/** h432. A 432 at login stops honk. */
export const h432: Scenario = async (t, s) => {
  if (isBouncer(s)) {
    const cl = await client(t, "bad", { server: s, nick: "john.smith" });
    const st = stateText(cl.s.state);
    cl.stop();
    return na(`${s} does not check the client's nick: NICK john.smith gives ${st}`);
  }
  const cl = await client(t, "bad", { server: s, ready: false, nick: "john.smith" });
  const r = await stoppedFor(cl, 5000);
  cl.stop();
  return check(r.code === "nick-refused" && r.connects === 1, `NICK john.smith: ${r.text}; ${r.connects} connect(s)`);
};

/**
 * j. A Bouncer's replayed JOINs on a fresh start (#51): the PING fence marks them,
 * `ready` lists them, and a JOIN after the fence is a real one.
 */
export const j: Scenario = async (t, s) => {
  if (!isBouncer(s)) return na("not a Bouncer: nothing is replayed");
  const ch = chan("jk");
  const first = await client(t, "first", { server: s });
  first.s.join([{ name: ch }]);
  await first.line(endOfNames(ch), 30_000);
  first.stop();
  await sleep(1500);
  const cl = await client(t, "second", { server: s });
  const replay = cl.events.find((e) => e.kind === "message" && e.line.msg.command === "JOIN" && e.line.msg.params[0] === ch);
  const ready = cl.events.find((e) => e.kind === "ready");
  const restored = ready?.kind === "ready" ? ready.restored : [];
  const fence = cl.sent.find((l) => l.startsWith("PING :honk-replay-"));
  const lines = cl.lines;
  const pongAt = lines.findIndex((l) => l.msg.command === "PONG" && (l.msg.params.at(-1) ?? "").startsWith("honk-replay-"));
  const lastJoin = lines.map((l, i) => (mine(cl)(l) ? i : -1)).reduce((x, y) => Math.max(x, y), -1);
  const ownJoins = lines.filter(mine(cl));
  const allMarked = cl.events.filter((e) => e.kind === "message" && mine(cl)(e.line)).every((e) => e.kind === "message" && e.replayed);
  const sentJoin = cl.sent.some((l) => l.startsWith("JOIN"));
  // A real JOIN after the fence keeps its line.
  const fresh = chan("jn");
  cl.s.join([{ name: fresh }]);
  const freshEv = await cl.event((e) => e.kind === "message" && e.line.msg.command === "JOIN" && e.line.msg.params[0] === fresh, 60_000);
  const freshReplayed = freshEv?.kind === "message" ? freshEv.replayed : undefined;
  cl.s.send("PART", [ch]);
  cl.s.send("PART", [fresh]);
  await sleep(1000);
  cl.stop();
  const ok =
    replay?.kind === "message" &&
    replay.replayed &&
    restored.includes(ch) &&
    allMarked &&
    fence !== undefined &&
    pongAt > lastJoin &&
    !sentJoin &&
    freshReplayed === false;
  return check(
    ok,
    `fence ${fence ?? "not sent"}; ${ownJoins.length} replayed JOINs, all before the PONG: ${pongAt > lastJoin}, all marked: ${allMarked}; ready.restored has ${ch}: ${restored.includes(ch)} (${restored.length} in all); client sent JOIN before ready: ${sentJoin}; a JOIN after the fence: replayed=${freshReplayed}`,
  );
};

/** i. A dead link (docker pause): PING, waiting, unpause, reconnect, rejoin with the key. */
export const i: Scenario = async (t, s) => {
  const lab = LAB_SERVERS[s];
  const ch = chan("i");
  const key = "sekrit";
  let op: Raw | undefined;
  if (!isBouncer(s)) {
    // A raw op keeps the channel open with +k while the client is away.
    op = await Raw.open("op", s, t);
    await op.register(nick("op"));
    op.send(`JOIN ${ch}`);
    await op.waitFor(/ 366 /, 5000);
    op.send(`MODE ${ch} +k ${key}`);
    await op.waitFor(/ MODE /, 5000);
  }
  const cl = await client(t, "v", { server: s });
  cl.s.join([{ name: ch, ...(!isBouncer(s) ? { key } : {}) }]);
  await cl.line(endOfNames(ch), 30_000);
  await sleep(1000);
  const joinsBefore = cl.sent.filter((l) => l.startsWith("JOIN")).length;
  t.note(`--- docker pause ${lab.container}`);
  const paused = performance.now();
  docker("pause", lab.container);
  let detect = "";
  try {
    const w = await cl.state((x) => x.kind === "waiting", 150_000);
    detect = w ? `${((performance.now() - paused) / 1000).toFixed(1)} s` : "not detected in 150 s";
    t.note(`detected: ${detect} (${stateText(w)})`);
    await sleep(5000);
  } finally {
    t.note(`--- docker unpause ${lab.container}`);
    docker("unpause", lab.container);
  }
  const unpaused = performance.now();
  const mark = cl.lines.length;
  const back = await cl.state((x) => x.kind === "registered", 150_000);
  const backAfter = (performance.now() - unpaused) / 1000;
  const echoes = await collect(cl, (l) => mine(cl)(l) && l.msg.params[0] === ch, () => cl.lines.slice(mark).some((l) => mine(cl)(l) && l.msg.params[0] === ch), 60_000);
  const rejoin = echoes.find((l) => cl.lines.indexOf(l) >= mark);
  await sleep(2000);
  const joinsAfter = cl.sent.filter((l) => l.startsWith("JOIN")).slice(joinsBefore);
  const reconnect = back ? `${backAfter.toFixed(0)} s after unpause` : "no";
  const r475 = cl.lines.some((l) => l.msg.command === "475");
  let detail = `detected after ${detect}; registered again: ${reconnect}; JOIN lines sent after reconnect: ${JSON.stringify(joinsAfter)}; JOIN echo: ${rejoin ? "yes" : "no"}`;
  let ok: boolean;
  if (isBouncer(s)) ok = detect.endsWith(" s") && !!back && joinsAfter.length === 0 && !!rejoin;
  else {
    ok = detect.endsWith(" s") && !!back && joinsAfter.includes(`JOIN ${ch} ${key}`) && !!rejoin && !r475;
    detail += `; 475: ${r475}; op ${op?.closed ? "was disconnected" : "still there"}`;
    op?.close();
  }
  if (isBouncer(s)) cl.s.send("PART", [ch]);
  await sleep(500);
  cl.stop();
  return check(ok, detail);
};

/** k. A subscriber that throws does not stop the others or the read loop. */
export const k: Scenario = async (t, s) => {
  let thrown = 0;
  let seen = 0;
  const cl = await client(t, "k", { server: s, ready: false });
  cl.s.subscribe(() => {
    thrown++;
    throw new Error("subscriber bug on purpose");
  });
  cl.s.subscribe(() => void seen++);
  await cl.event((e) => e.kind === "ready", 45_000);
  cl.s.send("PING", ["k-check"]);
  const pong = await cl.line((l) => l.msg.command === "PONG" && l.msg.params.at(-1) === "k-check", 10_000);
  cl.stop();
  return check(
    pong !== undefined && seen === thrown && cl.bugs.length === thrown && seen > 5,
    `${seen} events to the good subscriber, ${thrown} throws reported, PONG ${pong ? "came" : "missing"}`,
  );
};

/** z. ZNC: the buffer is a znc.in/playback batch, taken as History; its ref is reused. */
export const z: Scenario = async (t, s) => {
  if (s !== "znc") return na("ZNC only");
  const ch = chan("zh");
  const first = await client(t, "first", { server: s });
  first.s.join([{ name: ch }]);
  await first.line(endOfNames(ch), 30_000);
  first.stop();
  const x = await client(t, "x", { server: "ergo" });
  x.s.join([{ name: ch }]);
  await x.line(endOfNames(ch));
  x.s.say(ch, "while you were away 1");
  x.s.say(ch, "while you were away 2");
  await sleep(2000);
  const out: string[] = [];
  let ok = true;
  const refs: string[] = [];
  for (const round of [1, 2]) {
    const c = await client(t, `back${round}`, { server: s, ready: false });
    const end = await c.event((e) => e.kind === "batch-end" && e.batch.type === "znc.in/playback" && e.batch.params[0] === ch, 20_000);
    await sleep(500);
    c.stop();
    let historyLines = 0;
    let liveCopies = 0;
    let batchEnds = 0;
    for (const e of c.events) {
      if (e.kind === "batch-end" && e.batch.type === "znc.in/playback" && e.batch.params[0] === ch) batchEnds++;
      if (e.kind === "message" && e.line.msg.command === "PRIVMSG" && (e.line.msg.params[1] ?? "").includes("while you were away")) {
        if (e.history) historyLines++;
        else liveCopies++;
      }
    }
    const b = end?.kind === "batch-end" ? end.batch : undefined;
    if (b) refs.push(b.ref);
    out.push(`connect ${round}: playback batch ${b ? `ref ${b.ref.slice(0, 8)}... with ${b.items.length} lines, closed by the server: ${!b.incomplete}` : "missing"}; ${batchEnds} batch-end, ${historyLines} lines marked history, ${liveCopies} not marked`);
    ok &&= !!b && !b.incomplete && batchEnds === 1 && historyLines >= 2 && liveCopies === 0;
    if (round === 1) {
      x.s.say(ch, "while you were away 3");
      await sleep(2000);
    }
  }
  const md5 = new Bun.CryptoHasher("md5").update(ch).digest("hex");
  out.push(`refs equal: ${refs[0] === refs[1]}, ref is md5("${ch}"): ${refs[0] === md5}`);
  ok &&= refs.length === 2 && refs[0] === refs[1];
  const cleanup = await client(t, "cleanup", { server: s });
  cleanup.s.send("PART", [ch]);
  await sleep(1000);
  cleanup.stop();
  x.stop();
  return check(ok, out.join("; "));
};

/** zj. ZNC "*status jump": a second 001 on the same link. */
export const zj: Scenario = async (t, s) => {
  if (s !== "znc") return na("ZNC only");
  const ch = chan("zj");
  const c = await client(t, "c", { server: s });
  c.s.join([{ name: ch }]);
  await c.line(endOfNames(ch), 30_000);
  await sleep(1000);
  const capsBefore = [...c.s.caps.enabled].sort().join(" ");
  const sentBefore = c.sent.length;
  const eventsBefore = c.events.length;
  // A subscriber sees the state just as it is when the second 001 is handled.
  let isupportRightAfter = true;
  const off = c.s.subscribe((e) => {
    if (e.kind === "message" && e.line.msg.command === "001") isupportRightAfter = c.s.isupport.has("CHANMODES");
  });
  c.s.send("PRIVMSG", ["*status", "jump"]);
  const later = (e: ProtocolEvent) => c.events.indexOf(e) >= eventsBefore;
  const second = await c.event((e) => e.kind === "message" && e.line.msg.command === "001" && later(e), 60_000);
  off();
  const ready = await c.event((e) => e.kind === "ready" && later(e), 60_000);
  const rejoin = await c.event((e) => e.kind === "message" && e.line.msg.command === "JOIN" && e.line.msg.params[0] === ch && later(e), 20_000);
  await sleep(3000);
  const after = c.sent.slice(sentBefore);
  const reqs = after.filter((l) => l.startsWith("CAP REQ"));
  const joins = after.filter((l) => l.startsWith("JOIN"));
  const capsAfter = [...c.s.caps.enabled].sort().join(" ");
  const replayed = rejoin?.kind === "message" && rejoin.replayed;
  const out = [
    `second 001: ${second ? "yes" : "no"}; ISUPPORT empty right after it: ${!isupportRightAfter}; ready again: ${!!ready}, NETWORK back: ${c.s.isupport.has("NETWORK")}`,
    `CAP REQ after CAP NEW: ${JSON.stringify(reqs)}; caps the same as before: ${capsAfter === capsBefore}`,
    `JOIN ${ch} came back: ${!!rejoin}, marked replayed: ${replayed}; client sent JOIN: ${joins.length}; link reconnects: ${c.states.filter((x) => x.kind === "connecting").length - 1}`,
  ];
  c.s.send("PART", [ch]);
  await sleep(1000);
  c.stop();
  return check(!!second && !isupportRightAfter && !!ready && c.s.isupport.has("NETWORK") && capsAfter === capsBefore && replayed && joins.length === 0, out.join("; "));
};

export const SCENARIOS: Record<string, Scenario> = { a, b, s: services, c, d, e, f, g, h432, i, j, k, z, zj };
