// SASL and NickServ against Solanum + Atheme (the shape of Libera.Chat).
// Needs the accounts from tests/atheme-setup.ts. Writes results/atheme-<claim>.txt.
//   bun tests/atheme.ts                    all claims
//   CLAIMS=caps,plain bun tests/atheme.ts  some claims
// Claim "down" stops the atheme container for about 30 s.
import { readFileSync } from "node:fs";
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto";
import { Probe, Transcript, ROOT, nick, sleep } from "./lib.ts";

const CERT = readFileSync(`${ROOT}certs/client/cert.pem`, "utf8");
const KEY = readFileSync(`${ROOT}certs/client/key.pem`, "utf8");
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const plainPayload = (user: string, pass: string) => b64(`${user}\0${user}\0${pass}`);
const UMLAUT_PASS = "pässwörd-日本";
const END = / (903|904|905|906|907|908|902) /;

/** CAP LS 302, NICK, USER, CAP REQ :sasl, wait for the ACK. */
async function start(t: Transcript, who: string, server = "solanum", opts: { cert?: string; key?: string } = {}, n = nick("ath")) {
  const p = await Probe.open(who, server, t, opts);
  p.send("CAP LS 302");
  p.send(`NICK ${n}`);
  p.send(`USER ${n} 0 * :atheme probe`);
  await p.waitFor(/ CAP \S+ LS (?!\*)/);
  p.send("CAP REQ :sasl");
  await p.waitFor(/ CAP \S+ (ACK|NAK) /);
  return p;
}

/** Index of the first received line matching re, or -1. */
const at = (p: Probe, re: RegExp) => p.received.findIndex((l) => re.test(l));
const order = (p: Probe) =>
  [["900", / 900 /], ["903", / 903 /], ["001", / 001 /]]
    .map(([n, re]) => [n as string, at(p, re as RegExp)] as const)
    .filter(([, i]) => i >= 0)
    .sort((a, b) => a[1] - b[1])
    .map(([n]) => n)
    .join(" < ");

async function save(claim: string, fn: (t: Transcript) => Promise<void>) {
  const t = new Transcript(`atheme claim ${claim} on solanum + atheme`);
  try {
    await fn(t);
  } catch (e) {
    t.note(`TEST ERROR: ${(e as Error).stack ?? e}`);
  }
  t.save(`${ROOT}results/atheme-${claim}.txt`);
  console.log(`wrote results/atheme-${claim}.txt`);
}

/** A whole PLAIN login with CAP END only after the result. */
async function plainLogin(t: Transcript, who: string, user: string, pass: string) {
  const p = await start(t, who);
  p.send("AUTHENTICATE PLAIN");
  await p.waitFor(/AUTHENTICATE \+$/);
  p.send(`AUTHENTICATE ${plainPayload(user, pass)}`);
  const r = await p.waitFor(END, 10000);
  p.send("CAP END");
  await p.waitFor(/ (001|ERROR) |^ERROR /, 10000);
  await p.waitFor(/ (376|422) /, 5000);
  return { p, result: r };
}

const claims: Record<string, (t: Transcript) => Promise<void>> = {
  // 1. The sasl value in CAP LS, plain and TLS.
  async caps(t) {
    for (const server of ["solanum", "solanum-tls"]) {
      const p = await Probe.open(server, server, t);
      p.send("CAP LS 302");
      const ls = await p.waitFor(/ CAP \S+ LS (?!\*)/);
      const m = /\bsasl(=\S*)?/.exec(ls ?? "");
      t.note(`${server}: sasl token = ${m ? m[0] : "(none)"}`);
      p.destroy();
    }
  },

  // 2. PLAIN for goose: order of 900, 903, 001.
  async plain(t) {
    const { p, result } = await plainLogin(t, "a", "goose", "labpass");
    t.note(`result: ${result}`);
    t.note(`order: ${order(p)}`);
    p.close("bye");
  },

  // 3. PLAIN with a UTF-8 password.
  async utf8(t) {
    const { p, result } = await plainLogin(t, "a", "umlaut", UMLAUT_PASS);
    t.note(`password bytes: ${Buffer.byteLength(UMLAUT_PASS)} (${UMLAUT_PASS.length} chars)`);
    t.note(`result: ${result}`);
    t.note(`order: ${order(p)}`);
    p.close("bye");
  },

  // 4. CAP END right after the payload, before 903. 20 runs.
  async "capend-race"(t) {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 20; i++) {
      t.note(`---- run ${i + 1}`);
      const p = await start(t, `r${i + 1}`);
      p.send("AUTHENTICATE PLAIN");
      await p.waitFor(/AUTHENTICATE \+$/);
      p.send(`AUTHENTICATE ${plainPayload("goose", "labpass")}`);
      p.send("CAP END");
      await p.waitFor(/ (001|ERROR) |^ERROR /, 10000);
      await p.waitFor(/ (376|422) /, 5000);
      await sleep(300);
      // Is the session logged in? WHOIS self: 330 is "is logged in as".
      const me = p.received.find((l) => / 001 /.test(l))?.split(" ")[2];
      p.send(`WHOIS ${me}`);
      await p.waitFor(/ 318 /, 5000);
      const logged = at(p, / 330 /) >= 0;
      const key = `${order(p) || "none"}; 903 ${at(p, / 903 /) >= 0 ? "yes" : "no"}; whois 330 ${logged ? "yes" : "no"}`;
      counts[key] = (counts[key] ?? 0) + 1;
      t.note(`run ${i + 1}: ${key}`);
      p.close("bye");
      await p.done;
    }
    for (const [k, v] of Object.entries(counts)) t.note(`COUNT ${v} x ${k}`);
  },

  // 5. CAP END before AUTHENTICATE PLAIN.
  async "capend-first"(t) {
    const p = await start(t, "a");
    p.send("CAP END");
    await p.waitFor(/ (001|ERROR) |^ERROR /, 10000);
    await p.waitFor(/ (376|422) /, 5000);
    p.send("AUTHENTICATE PLAIN");
    const r = await p.waitFor(/AUTHENTICATE \+$| 90\d | 4\d\d /, 5000);
    if (r && /AUTHENTICATE \+$/.test(r)) {
      p.send(`AUTHENTICATE ${plainPayload("goose", "labpass")}`);
      await p.waitFor(END, 5000);
    }
    await sleep(1000);
    p.close("bye");
  },

  // 6. Wrong password: how many tries, then what. Then CAP END: registered without login?
  async "wrong-pass"(t) {
    const p = await start(t, "a");
    const t0 = performance.now();
    let fails = 0;
    // Retry after each 904, and wait out a 263 (rate limit), until the server
    // closes us or 70 s pass.
    while (!p.closed && performance.now() - t0 < 70000) {
      p.send("AUTHENTICATE PLAIN");
      const r1 = await p.waitFor(/AUTHENTICATE \+$| 90[2-8] | 263 |^ERROR /, 10000);
      if (r1 && / 263 /.test(r1)) {
        await sleep(2000);
        continue;
      }
      if (!r1 || !/AUTHENTICATE \+$/.test(r1)) {
        t.note(`no AUTHENTICATE +, got ${r1}`);
        break;
      }
      p.send(`AUTHENTICATE ${plainPayload("goose", "wrong")}`);
      const r = await p.waitFor(/ 90[2-8] |^ERROR /, 10000);
      fails++;
      t.note(`failure ${fails} at ${((performance.now() - t0) / 1000).toFixed(1)} s: ${r}`);
      if (!r || !/ 904 /.test(r)) break;
    }
    t.note(`failures: ${fails}; closed by server: ${p.closed}`);
    if (!p.closed) {
      p.send("CAP END");
      const reg = await p.waitFor(/ (001|ERROR) |^ERROR /, 10000);
      t.note(`after CAP END: ${reg}`);
      await p.waitFor(/ (376|422) /, 5000);
      p.close("bye");
    }
    // A second connection: two failures, then CAP END at once.
    const q = await start(t, "b");
    for (let i = 0; i < 2; i++) {
      q.send("AUTHENTICATE PLAIN");
      await q.waitFor(/AUTHENTICATE \+$/, 10000);
      q.send(`AUTHENTICATE ${plainPayload("goose", "wrong")}`);
      await q.waitFor(/ 90[2-8] /, 10000);
    }
    q.send("CAP END");
    const reg2 = await q.waitFor(/ (001|ERROR) |^ERROR /, 10000);
    t.note(`b after 2 failures and CAP END: ${reg2}`);
    await q.waitFor(/ (376|422) /, 5000);
    q.close("bye");
  },

  // 7. Unknown mechanism.
  async "unknown-mech"(t) {
    const p = await start(t, "a");
    p.send("AUTHENTICATE FOO");
    await p.waitFor(/ 904 /, 5000);
    await sleep(500);
    p.destroy();
  },

  // 8. EXTERNAL with the client cert, and without a cert.
  async external(t) {
    for (const withCert of [true, false]) {
      const who = withCert ? "cert" : "nocert";
      const p = await start(t, who, "solanum-tls", withCert ? { cert: CERT, key: KEY } : {});
      p.send("AUTHENTICATE EXTERNAL");
      const r1 = await p.waitFor(/AUTHENTICATE \+$| 90[2-8] /, 5000);
      if (r1 && /AUTHENTICATE \+$/.test(r1)) {
        p.send("AUTHENTICATE +");
        await p.waitFor(END, 10000);
      }
      p.send("CAP END");
      await p.waitFor(/ (001|ERROR) |^ERROR /, 10000);
      await p.waitFor(/ (376|422) /, 5000);
      t.note(`${who}: order: ${order(p)}`);
      p.close("bye");
      await p.done;
    }
  },

  // 9. SCRAM-SHA-512 (what this lab and Libera offer), and SCRAM-SHA-256 (the prototype's code).
  async scram(t) {
    for (const [mech, alg, len] of [["SCRAM-SHA-512", "sha512", 64], ["SCRAM-SHA-256", "sha256", 32]] as const) {
      for (const [user, pass] of [["goose", "labpass"], ["umlaut", UMLAUT_PASS]]) {
        t.note(`---- ${mech} as ${user}`);
        const p = await start(t, `${user}-${alg}`);
        const c = scramClient(alg, len, user!, pass!);
        p.send(`AUTHENTICATE ${mech}`);
        const r1 = await p.waitFor(/AUTHENTICATE \+$| 90[2-8] /, 5000);
        if (r1 && /AUTHENTICATE \+$/.test(r1)) {
          p.send(`AUTHENTICATE ${b64(c.first())}`);
          const sf = await p.waitFor(/AUTHENTICATE \S+$| 90[2-8] /, 10000);
          if (sf && /^AUTHENTICATE /.test(sf)) {
            const serverFirst = Buffer.from(sf.split(" ")[1]!, "base64").toString();
            t.note(`server-first: ${serverFirst}`);
            p.send(`AUTHENTICATE ${b64(c.final(serverFirst))}`);
            const sfin = await p.waitFor(/AUTHENTICATE \S+$| 90[2-8] /, 10000);
            if (sfin && /^AUTHENTICATE /.test(sfin)) {
              const serverFinal = Buffer.from(sfin.split(" ")[1]!, "base64").toString();
              t.note(`server-final: ${serverFinal}; server signature verified: ${c.verify(serverFinal)}`);
              p.send("AUTHENTICATE +");
            }
            await p.waitFor(END, 10000);
          }
        }
        t.note(`${mech} ${user}: ${p.received.find((l) => END.test(l)) ?? "(no result)"}`);
        p.destroy();
        await p.done;
      }
    }
  },

  // 10. NickServ IDENTIFY after 001, and JOIN of a +r channel before and after 900.
  async nickserv(t) {
    // Make sure #honk-reg exists with +r: a logged-in client joins it, then
    // ChanServ joins (GUARD) and stays after the client leaves.
    const { p: h } = await plainLogin(t, "holder", "goose", "labpass");
    await sleep(2100); // Solanum delays commands for 2 s after 001 (post_registration_delay)
    h.send("JOIN #honk-reg");
    await h.waitFor(/ MODE #honk-reg \+r/, 5000);
    h.close("bye");
    await h.done;
    const p = await Probe.open("a", "solanum", t);
    const n = nick("ns");
    p.send(`NICK ${n}`);
    p.send(`USER ${n} 0 * :atheme probe`);
    await p.waitFor(/ (376|422) /, 10000);
    const t0 = performance.now();
    p.send("PRIVMSG NickServ :IDENTIFY goose labpass");
    p.send("JOIN #honk-reg");
    const j1 = await p.waitFor(/ (366|47\d) /, 5000);
    t.note(`JOIN right after IDENTIFY: ${j1}`);
    p.mark();
    const r = await p.waitFor(/ 900 /, 15000);
    t.note(`900 after ${(performance.now() - t0).toFixed(0)} ms: ${r}`);
    p.send("PART #honk-reg");
    p.send("JOIN #honk-reg");
    const j2 = await p.waitFor(/ (366|47\d) /, 5000);
    t.note(`JOIN after 900: ${j2}`);
    await sleep(1000);
    // A wrong password, from a second client.
    const q = await Probe.open("b", "solanum", t);
    const m = nick("ns");
    q.send(`NICK ${m}`);
    q.send(`USER ${m} 0 * :atheme probe`);
    await q.waitFor(/ (376|422) /, 10000);
    await sleep(500);
    q.mark();
    q.send("PRIVMSG NickServ :IDENTIFY goose wrong");
    await q.waitFor(/NickServ!\S+ NOTICE .*(Invalid|incorrect)/i, 10000);
    await sleep(1500);
    p.close("bye");
    q.close("bye");
    await Promise.all([p.done, q.done]);
  },

  // 11. Services down. A watcher (oper, server notices on) sees when Solanum
  // drops the link. Every 8 s a new client tries CAP LS + AUTHENTICATE PLAIN.
  async down(t) {
    const w = await Probe.open("watch", "solanum", t);
    w.send("CAP LS 302");
    w.send("CAP REQ :cap-notify");
    const wn = nick("w");
    w.send(`NICK ${wn}`);
    w.send(`USER ${wn} 0 * :watcher`);
    await w.waitFor(/ CAP \S+ ACK /);
    w.send("CAP END");
    await w.waitFor(/ (376|422) /, 10000);
    await sleep(2100);
    w.send("OPER admin labpass");
    await w.waitFor(/ 381 /, 5000);
    w.send("MODE " + wn + " +s +Zbfkrsuyx");
    const t0 = performance.now();
    t.note("docker stop honklab-atheme-1");
    Bun.spawnSync(["docker", "stop", "honklab-atheme-1"]);
    t.note(`stopped after ${((performance.now() - t0) / 1000).toFixed(1)} s`);
    let splitSeen = false;
    let afterSplit = 0;
    for (let i = 1; i <= 30 && afterSplit < 2; i++) {
      const p = await Probe.open(`d${i}`, "solanum", t);
      p.send("CAP LS 302");
      const n = nick("dn");
      p.send(`NICK ${n}`);
      p.send(`USER ${n} 0 * :atheme probe`);
      const ls = await p.waitFor(/ CAP \S+ LS (?!\*)/);
      p.send("CAP REQ :sasl");
      await p.waitFor(/ CAP \S+ (ACK|NAK) /);
      p.send("AUTHENTICATE PLAIN");
      const r1 = await p.waitFor(/AUTHENTICATE \+$| 90[2-8] /, 6000);
      let r2: string | null = null;
      if (r1 && /AUTHENTICATE \+$/.test(r1)) {
        p.send(`AUTHENTICATE ${plainPayload("goose", "labpass")}`);
        r2 = await p.waitFor(END, 6000);
      }
      const at = ((performance.now() - t0) / 1000).toFixed(1);
      t.note(`try ${i} at ${at} s: sasl token ${/\bsasl(=\S*)?/.exec(ls ?? "")?.[0] ?? "(none)"}; AUTHENTICATE PLAIN -> ${r1 ?? "no reply in 6 s"}${r2 ? `; payload -> ${r2}` : ""}`);
      p.destroy();
      await p.done;
      splitSeen ||= w.received.some((l) => /services\.lab/.test(l) && /(split|SQUIT|closed|Ping timeout|exiting)/i.test(l));
      if (splitSeen) afterSplit++;
      await sleep(2000);
    }
    t.note(`split seen by the watcher: ${splitSeen}`);
    t.note("docker start honklab-atheme-1");
    Bun.spawnSync(["docker", "start", "honklab-atheme-1"]);
    await w.waitFor(/services\.lab.*(burst|Netjoin|introduced|link)/i, 60000);
    const nw = w.received.find((l) => / CAP \S+ (NEW|DEL) /.test(l));
    t.note(`CAP NEW or DEL to the watcher during all this: ${nw ?? "none"}`);
    await sleep(1000);
    const q = await Probe.open("after", "solanum", t);
    q.send("CAP LS 302");
    const ls2 = await q.waitFor(/ CAP \S+ LS (?!\*)/);
    t.note(`sasl token after the restart: ${/\bsasl(=\S*)?/.exec(ls2 ?? "")?.[0] ?? "(none)"}`);
    q.destroy();
    w.close("bye");
  },

  // 11b. Services hung (docker pause): the link stays up, but nothing answers.
  async hung(t) {
    t.note("docker pause honklab-atheme-1");
    Bun.spawnSync(["docker", "pause", "honklab-atheme-1"]);
    const t0 = performance.now();
    try {
      const p = await start(t, "a");
      p.send("AUTHENTICATE PLAIN");
      const r1 = await p.waitFor(/AUTHENTICATE \+$| 90[2-8] |^ERROR /, 60000);
      t.note(`AUTHENTICATE PLAIN -> ${r1 ?? "nothing"} after ${((performance.now() - t0) / 1000).toFixed(1)} s; closed: ${p.closed}`);
      if (!p.closed) {
        p.send("CAP END");
        const r = await p.waitFor(/ (001|90[2-8]) |^ERROR /, 10000);
        t.note(`then CAP END -> ${r}`);
        await sleep(1000);
        p.destroy();
      }
    } finally {
      Bun.spawnSync(["docker", "unpause", "honklab-atheme-1"]);
      t.note("docker unpause honklab-atheme-1");
    }
  },
};

/** A SCRAM client (RFC 5802) with the hash as a parameter. */
function scramClient(alg: "sha256" | "sha512", len: number, user: string, password: string, nonce = randomBytes(18).toString("base64")) {
  const hmac = (k: Buffer, s: string) => createHmac(alg, k).update(s).digest();
  const h = (b: Buffer) => createHash(alg).update(b).digest();
  const esc = (s: string) => s.replace(/=/g, "=3D").replace(/,/g, "=2C");
  const bare = `n=${esc(user)},r=${nonce}`;
  let serverSig: Buffer | undefined;
  return {
    first: () => `n,,${bare}`,
    final(serverFirst: string): string {
      const a = Object.fromEntries(serverFirst.split(",").map((p) => [p[0], p.slice(2)]));
      if (!a.r?.startsWith(nonce)) throw new Error("server nonce does not start with ours");
      const iter = Number(a.i);
      if (!(iter >= 4096)) throw new Error(`iteration count too low: ${a.i}`);
      const salted = pbkdf2Sync(Buffer.from(password, "utf8"), Buffer.from(a.s!, "base64"), iter, len, alg);
      const clientKey = hmac(salted, "Client Key");
      const noProof = `c=biws,r=${a.r}`;
      const authMsg = `${bare},${serverFirst},${noProof}`;
      const sig = hmac(h(clientKey), authMsg);
      const proof = Buffer.from(clientKey.map((b, i) => b ^ sig[i]!));
      serverSig = hmac(hmac(salted, "Server Key"), authMsg);
      return `${noProof},p=${proof.toString("base64")}`;
    },
    verify(serverFinal: string): boolean {
      const v = Buffer.from(serverFinal.replace(/^v=/, ""), "base64");
      return !!serverSig && v.length === serverSig.length && timingSafeEqual(v, serverSig);
    },
  };
}

const only = process.env.CLAIMS?.split(",");
for (const [name, fn] of Object.entries(claims)) if (!only || only.includes(name)) await save(name, fn);
process.exit(0);
