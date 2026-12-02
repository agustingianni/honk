// probe.ts: a raw IRC probe for the honk lab.
//
// It opens plain or TLS sockets with node:net and node:tls (the same APIs
// honk uses in src/irc/runtime.ts), sends scripted lines, and writes a
// timestamped transcript of every line in and out. With `bytes: true` it also
// logs each socket read: its size, and whether it ends inside a line or
// inside a UTF-8 character.
//
// Use it as a library (several clients at once):
//
//   import { Probe, Transcript } from "./probe.ts";
//   const t = new Transcript("demo");
//   const a = await Probe.open("a", "ergo", t);
//   await a.register("alice");
//   a.send("JOIN #lab");
//   await a.waitFor(/ 366 /);
//   t.save("results/demo.txt");
//
// Or as a CLI with a small script language (one command per line):
//
//   bun probe.ts script.txt [--out results/x.txt]
//   bun probe.ts - < script.txt
//
//   a: connect ergo [--bytes]   open client "a" to a server from SERVERS
//   a: send CAP LS 302          send one line (CRLF is added)
//   a: raw 50524956...0d0a      send raw bytes, given as hex
//   a: register alice           NICK + USER, wait for 001
//   a: expect <regex> [ms]      wait for a line matching the regex
//   a: close                    close the socket
//   sleep 500                   wait 500 ms
//   # comment
//
// Servers are on 127.0.0.1; see SERVERS and README.md.

import net from "node:net";
import tls from "node:tls";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Target = { host: string; port: number; tls: boolean };

export const SERVERS: Record<string, Target> = {
  ergo: { host: "127.0.0.1", port: 16667, tls: false },
  "ergo-tls": { host: "127.0.0.1", port: 16697, tls: true },
  "insp-a": { host: "127.0.0.1", port: 16668, tls: false },
  "insp-a-tls": { host: "127.0.0.1", port: 16698, tls: true },
  "insp-b": { host: "127.0.0.1", port: 16669, tls: false },
  unreal: { host: "127.0.0.1", port: 16670, tls: false },
  "unreal-tls": { host: "127.0.0.1", port: 16700, tls: true },
  solanum: { host: "127.0.0.1", port: 16671, tls: false },
  "solanum-tls": { host: "127.0.0.1", port: 16701, tls: true },
  soju: { host: "127.0.0.1", port: 16672, tls: false },
  "soju-tls": { host: "127.0.0.1", port: 16702, tls: true },
  znc: { host: "127.0.0.1", port: 16673, tls: false },
  "znc-tls": { host: "127.0.0.1", port: 16703, tls: true },
  ircnet: { host: "127.0.0.1", port: 16674, tls: false },
};

const CERT = new URL("./certs/cert.pem", import.meta.url).pathname;

/** Show a line as text. Control bytes become \xNN; UTF-8 stays as it is. */
export function show(line: string): string {
  return line.replace(/[\x00-\x1f\x7f]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"));
}

function hex(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join(" ");
}

/** How many bytes at the end of `b` belong to a UTF-8 character that is not complete. */
export function partialUtf8Tail(b: Uint8Array): number {
  // Look back over at most 3 continuation bytes for a lead byte.
  for (let i = 1; i <= Math.min(4, b.length); i++) {
    const x = b[b.length - i]!;
    if ((x & 0xc0) === 0x80) continue; // continuation byte
    const need = x >= 0xf0 ? 4 : x >= 0xe0 ? 3 : x >= 0xc0 ? 2 : 1;
    return need > i ? i : 0;
  }
  return 0;
}

/**
 * Hides passwords in a transcript line: PASS, OPER, NickServ IDENTIFY and SASL
 * payloads. Lines from sendSecret() are hidden before they get here; this
 * catches the rest, such as a test that sends PASS with send().
 */
export function hideSecrets(text: string): string {
  return text
    .replace(/^((?:@\S+ )?(?::\S+ )?(?:PASS|OPER \S+) :?).*/i, "$1<hidden>")
    .replace(/^((?:@\S+ )?AUTHENTICATE )(?!\+$|PLAIN$|EXTERNAL$|SCRAM-\S+$|\*$)\S+$/i, "$1<hidden>")
    // IDENTIFY <account> <password>: keep the account.
    .replace(/^((?:@\S+ )?(?::\S+ )?PRIVMSG NickServ :IDENTIFY \S+ ).*/i, "$1<hidden>")
    // REGISTER <password> [email]: the password comes first, so hide all of it.
    .replace(/^((?:@\S+ )?(?::\S+ )?PRIVMSG NickServ :REGISTER ).*/i, "$1<hidden>");
}

export class Transcript {
  readonly t0 = performance.now();
  readonly out: string[] = [];
  constructor(title: string) {
    this.out.push(`# ${title}`);
    this.out.push(`# started ${new Date().toISOString()}`);
  }
  note(text: string) {
    this.out.push(`# ${text}`);
  }
  log(who: string, dir: string, text: string) {
    const t = ((performance.now() - this.t0) / 1000).toFixed(3).padStart(8);
    const row = `+${t} ${who} ${dir} ${hideSecrets(text)}`;
    this.out.push(row);
    if (process.env.PROBE_ECHO) console.log(row);
  }
  save(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, this.out.join("\n") + "\n");
  }
  toString() {
    return this.out.join("\n");
  }
}

export type ProbeOptions = {
  /** Log every socket read with its size and where it ends. */
  bytes?: boolean;
  /** Answer PING with PONG (logged). Default true. */
  autoPong?: boolean;
  /** Longest line text to print; longer lines are cut in the transcript only. Default 2000. */
  maxShow?: number;
  /** Send this TLS server name (SNI). Default "localhost". */
  servername?: string;
  /** Client certificate and key (PEM text) for SASL EXTERNAL. */
  cert?: string;
  key?: string;
};

export class Probe {
  readonly received: string[] = [];
  private cursor = 0;
  private buf: Uint8Array = new Uint8Array(0);
  private reads = 0;
  private waiters: Array<() => void> = [];
  closed = false;
  closedAt = 0;
  readonly done: Promise<void>;
  private resolveDone!: () => void;
  private constructor(
    readonly name: string,
    readonly target: Target,
    readonly t: Transcript,
    readonly opts: ProbeOptions,
    private sock: net.Socket,
  ) {
    this.done = new Promise((r) => (this.resolveDone = r));
  }

  static open(name: string, server: string | Target, t: Transcript, opts: ProbeOptions = {}): Promise<Probe> {
    const target = typeof server === "string" ? SERVERS[server] : server;
    if (!target) throw new Error(`unknown server ${server}`);
    const label = typeof server === "string" ? server : `${target.host}:${target.port}`;
    t.note(`${name} = ${label} ${target.host}:${target.port} ${target.tls ? "tls" : "plain"}`);
    return new Promise((resolve, reject) => {
      const sock = target.tls
        ? tls.connect({
            host: target.host,
            port: target.port,
            servername: opts.servername ?? "localhost",
            ca: readFileSync(CERT, "utf8"),
            ...(opts.cert ? { cert: opts.cert, key: opts.key } : {}),
          })
        : net.connect(target.port, target.host);
      const p = new Probe(name, target, t, opts, sock);
      sock.once(target.tls ? "secureConnect" : "connect", () => {
        t.log(name, "**", "connected");
        resolve(p);
      });
      sock.on("data", (d: Buffer) => p.onData(new Uint8Array(d)));
      sock.on("error", (e) => {
        t.log(name, "**", `socket error: ${e.message}`);
        if (!p.closed) reject(e);
      });
      sock.on("close", () => {
        if (p.buf.length > 0) t.log(name, "**", `unterminated bytes at close: ${hex(p.buf.subarray(0, 64))}`);
        p.closed = true;
        p.closedAt = performance.now();
        t.log(name, "**", "connection closed");
        p.resolveDone();
        p.wake();
      });
    });
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }

  private onData(chunk: Uint8Array) {
    this.reads++;
    if (this.opts.bytes) {
      const endsLine = chunk[chunk.length - 1] === 0x0a;
      const tail = partialUtf8Tail(chunk);
      let msg = `read #${this.reads}: ${chunk.length} bytes`;
      msg += endsLine ? ", ends at a line end" : ", ends inside a line";
      if (tail) msg += `, ENDS INSIDE A UTF-8 CHAR (last ${tail} bytes: ${hex(chunk.subarray(chunk.length - tail))})`;
      this.t.log(this.name, "..", msg);
    }
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    merged.set(chunk, this.buf.length);
    let start = 0;
    for (let i = 0; i < merged.length; i++) {
      if (merged[i] !== 0x0a) continue;
      let end = i;
      if (end > start && merged[end - 1] === 0x0d) end--;
      const line = new TextDecoder().decode(merged.subarray(start, end));
      this.onLine(line, i + 1 - start);
      start = i + 1;
    }
    this.buf = merged.subarray(start);
  }

  private onLine(line: string, nbytes: number) {
    const max = this.opts.maxShow ?? 2000;
    const shown = line.length > max ? show(line.slice(0, max)) + ` [... ${nbytes} bytes in all]` : show(line);
    this.t.log(this.name, "<-", shown);
    this.received.push(line);
    const m = /^(?:@\S+ )?(?::\S+ )?PING(?: (.*))?$/.exec(line);
    if (m && this.opts.autoPong !== false) this.send(`PONG ${m[1] ?? ""}`.trimEnd());
    this.wake();
  }

  /** Send one line; CRLF is added. */
  send(line: string) {
    if (this.closed) {
      this.t.log(this.name, "**", `not sent, socket closed: ${show(line)}`);
      return;
    }
    const max = this.opts.maxShow ?? 2000;
    const bytes = Buffer.byteLength(line) + 2;
    this.t.log(this.name, "->", (line.length > max ? show(line.slice(0, max)) + " [...]" : show(line)) + (bytes > 512 ? `   [${bytes} bytes with CRLF]` : ""));
    this.sock.write(line + "\r\n");
  }

  /**
   * Send a line that carries a password. The transcript gets `shown`, never the
   * line itself, so a password can not reach a log.
   */
  sendSecret(line: string, shown: string) {
    this.t.log(this.name, this.closed ? "**" : "->", this.closed ? `not sent, socket closed: ${shown}` : shown);
    if (!this.closed) this.sock.write(line + "\r\n");
  }

  /** Send raw bytes with no CRLF added. */
  sendRaw(b: Uint8Array, note = "") {
    this.t.log(this.name, "=>", `${b.length} raw bytes ${note}`.trimEnd());
    this.sock.write(b);
  }

  /** Wait for a received line (after the last matched one) that matches. Returns null on timeout or close. */
  async waitFor(pred: RegExp | ((l: string) => boolean), timeoutMs = 5000): Promise<string | null> {
    const test = typeof pred === "function" ? pred : (l: string) => pred.test(l);
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      while (this.cursor < this.received.length) {
        const l = this.received[this.cursor++]!;
        if (test(l)) return l;
      }
      const left = deadline - performance.now();
      if (this.closed || left <= 0) {
        if (!this.closed) this.t.log(this.name, "**", `timeout after ${timeoutMs} ms waiting for ${pred}`);
        return null;
      }
      await new Promise<void>((r) => {
        const timer = setTimeout(r, left);
        this.waiters.push(() => {
          clearTimeout(timer);
          r();
        });
      });
    }
  }

  /** Skip all lines received so far for waitFor. */
  mark() {
    this.cursor = this.received.length;
  }

  /** NICK + USER (and optional CAP / SASL PLAIN), then wait for 001 or a failure. */
  async register(nick: string, o: { caps?: string[]; sasl?: { user: string; pass: string }; pass?: string; user?: string; timeoutMs?: number } = {}) {
    if (o.pass) this.sendSecret(`PASS ${o.pass}`, "PASS <hidden>");
    const wantCap = (o.caps && o.caps.length > 0) || o.sasl;
    if (wantCap) this.send("CAP LS 302");
    this.send(`NICK ${nick}`);
    this.send(`USER ${o.user ?? nick} 0 * :${nick} probe`);
    if (wantCap) {
      await this.waitFor(/ CAP \S+ LS (?!\*)/, 5000);
      // Ask only for caps the server offers: one unknown cap NAKs the whole request.
      const offered = new Set<string>();
      for (const l of this.received) {
        const m = / CAP \S+ LS (?:\* )?:?(.*)$/.exec(l);
        if (m) for (const c of m[1]!.split(" ")) offered.add(c.split("=")[0]!);
      }
      const caps = [...(o.caps ?? []), ...(o.sasl ? ["sasl"] : [])].filter((c) => offered.has(c));
      this.send(`CAP REQ :${caps.join(" ")}`);
      await this.waitFor(/ CAP \S+ (ACK|NAK) /, 5000);
      if (o.sasl) {
        this.send("AUTHENTICATE PLAIN");
        await this.waitFor(/^AUTHENTICATE \+|AUTHENTICATE \+$/, 5000);
        const raw = `${o.sasl.user}\0${o.sasl.user}\0${o.sasl.pass}`;
        this.sendSecret(`AUTHENTICATE ${Buffer.from(raw, "utf8").toString("base64")}`, "AUTHENTICATE <hidden>");
        await this.waitFor(/ (903|904|905|906|907|908) /, 5000);
      }
      this.send("CAP END");
    }
    return this.waitFor(/ (001|432|433|436|451|465|ERROR) |^ERROR /, o.timeoutMs ?? 15000);
  }

  close(quit?: string) {
    if (quit !== undefined && !this.closed) this.send(`QUIT :${quit}`);
    this.sock.end();
  }

  destroy() {
    this.sock.destroy();
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function runScript(text: string, out?: string) {
  const t = new Transcript(out ?? "probe script");
  const clients = new Map<string, Probe>();
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const sm = /^sleep (\d+)$/.exec(line);
    if (sm) {
      await sleep(Number(sm[1]));
      continue;
    }
    const m = /^(\w+): (\w+)(?: (.*))?$/.exec(line);
    if (!m) throw new Error(`bad script line: ${line}`);
    const [, who, cmd, arg = ""] = m as unknown as [string, string, string, string];
    if (cmd === "connect") {
      const [server, ...flags] = arg.split(" ");
      clients.set(who, await Probe.open(who, server!, t, { bytes: flags.includes("--bytes") }));
      continue;
    }
    const c = clients.get(who);
    if (!c) throw new Error(`no client ${who}`);
    if (cmd === "send") c.send(arg);
    else if (cmd === "raw") c.sendRaw(Uint8Array.from(Buffer.from(arg.replace(/\s/g, ""), "hex")));
    else if (cmd === "register") await c.register(arg);
    else if (cmd === "expect") {
      const em = /^(.*?)(?: (\d+))?$/.exec(arg)!;
      await c.waitFor(new RegExp(em[1]!), em[2] ? Number(em[2]) : 5000);
    } else if (cmd === "close") c.close();
    else throw new Error(`unknown command ${cmd}`);
  }
  await sleep(300);
  for (const c of clients.values()) c.destroy();
  if (out) t.save(out);
  else console.log(t.toString());
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const oi = args.indexOf("--out");
  const out = oi >= 0 ? args[oi + 1] : undefined;
  const file = args.find((a, i) => !a.startsWith("--") && (oi < 0 || i !== oi + 1));
  if (!file) {
    console.error("usage: bun probe.ts <script.txt | -> [--out results/file.txt]");
    process.exit(2);
  }
  const text = file === "-" ? await new Response(Bun.stdin.stream()).text() : readFileSync(file, "utf8");
  await runScript(text, out);
}
