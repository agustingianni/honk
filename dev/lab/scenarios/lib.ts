/**
 * Helpers for the live scenarios: the lab servers, transcripts, a client around
 * Session, a raw socket for lines honk would never send, and the results matrix.
 *
 * Environment:
 *   HONK_LAB_CA       the lab's TLS CA (default dev/lab/certs/cert.pem)
 *   HONK_LAB_RESULTS  where transcripts and matrix.json go (default dev/lab/scenarios/results)
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import tls from "node:tls";
import {
  describeState,
  fileStsStore,
  Session,
  type Line,
  type ProtocolEvent,
  type SessionOptions,
  type SessionState,
  type Trace,
} from "../../../src/irc/protocol/index.ts";

export const ROOT = resolve(import.meta.dir, "../../..");
export const RESULTS = resolve(process.env.HONK_LAB_RESULTS ?? join(ROOT, "dev/lab/scenarios/results"));
export const CA_PATH = resolve(process.env.HONK_LAB_CA ?? join(ROOT, "dev/lab/certs/cert.pem"));
if (!existsSync(CA_PATH)) throw new Error(`no lab CA at ${CA_PATH}; set HONK_LAB_CA`);
export const CA = readFileSync(CA_PATH, "utf8");
mkdirSync(RESULTS, { recursive: true });

export type ServerName = "ergo" | "insp-a" | "insp-b" | "unreal" | "solanum" | "soju" | "znc";
export const MAIN: readonly ServerName[] = ["ergo", "insp-a", "unreal", "solanum", "soju", "znc"];
/** The Bouncers, both in front of ergo. A second client for them is a direct ergo client. */
export const isBouncer = (s: ServerName): boolean => s === "soju" || s === "znc";

export interface LabServer {
  readonly plain: number;
  readonly tls: number | undefined;
  readonly container: string;
  /** Host name and port inside the compose network. */
  readonly inside: { readonly host: string; readonly port: number };
}

export const LAB_SERVERS: Record<ServerName, LabServer> = {
  ergo: { plain: 16667, tls: 16697, container: "honklab-ergo-1", inside: { host: "ergo", port: 6667 } },
  "insp-a": { plain: 16668, tls: 16698, container: "honklab-insp-a-1", inside: { host: "insp-a", port: 6667 } },
  "insp-b": { plain: 16669, tls: undefined, container: "honklab-insp-b-1", inside: { host: "insp-b", port: 6667 } },
  unreal: { plain: 16670, tls: 16700, container: "honklab-unrealircd-1", inside: { host: "unrealircd", port: 6667 } },
  solanum: { plain: 16671, tls: 16701, container: "honklab-solanum-1", inside: { host: "solanum", port: 6667 } },
  soju: { plain: 16672, tls: 16702, container: "honklab-soju-1", inside: { host: "soju", port: 6667 } },
  znc: { plain: 16673, tls: 16703, container: "honklab-znc-1", inside: { host: "znc", port: 6667 } },
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let seq = 0;
const suffix = () => `${(Date.now() % 1_000_000).toString(36)}${(seq++).toString(36)}`;
/** A short unique nick (Solanum allows 16 characters). */
export const nick = (base: string) => `${base}${suffix()}`;
export const chan = (base: string) => `#${base}${suffix()}`;

const show = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, "0")}`);

export class Transcript {
  private readonly start = performance.now();
  private readonly out: string[] = [];
  constructor(readonly title: string) {
    this.out.push(`# ${title}`, `# started ${new Date().toISOString()}`);
  }
  get seconds(): number {
    return (performance.now() - this.start) / 1000;
  }
  log(who: string, dir: string, text: string): void {
    const max = 600;
    const t = text.length > max ? show(text.slice(0, max)) + ` [... ${Buffer.byteLength(text)} bytes]` : show(text);
    this.out.push(`+${this.seconds.toFixed(3).padStart(8)} ${who} ${dir} ${t}`);
  }
  note(text: string): void {
    this.out.push(`# ${text}`);
  }
  save(file: string): void {
    writeFileSync(join(RESULTS, file), this.out.join("\n") + "\n");
  }
}

export interface ClientOptions extends Partial<SessionOptions> {
  readonly server: ServerName;
  /** Default: TLS when the server has it. */
  readonly useTls?: boolean;
  /** Wait for `ready` (default true). */
  readonly ready?: boolean;
}

/** A Session on a lab server, with every line in the transcript and every event kept. */
export interface Client {
  readonly s: Session;
  readonly who: string;
  readonly bugs: unknown[];
  readonly events: ProtocolEvent[];
  readonly lines: Line[];
  readonly states: SessionState[];
  /** Lines written, as the trace shows them (passwords hidden). */
  readonly sent: string[];
  /** The first line that matches, also one that already came. */
  line(pred: (l: Line) => boolean, ms?: number): Promise<Line | undefined>;
  /** The first event that matches, also one that already came. */
  event(pred: (e: ProtocolEvent) => boolean, ms?: number): Promise<ProtocolEvent | undefined>;
  state(pred: (s: SessionState) => boolean, ms?: number): Promise<SessionState | undefined>;
  stop(): void;
}

export function stsFile(): string {
  return join(mkdtempSync(join(tmpdir(), "honk-sts-")), "sts.json");
}

export async function client(t: Transcript, who: string, o: ClientOptions): Promise<Client> {
  const lab = LAB_SERVERS[o.server];
  const useTls = o.useTls ?? lab.tls !== undefined;
  const port = useTls ? lab.tls : lab.plain;
  if (port === undefined) throw new Error(`${o.server} has no TLS port`);
  const bugs: unknown[] = [];
  const events: ProtocolEvent[] = [];
  const sent: string[] = [];
  const login: Partial<SessionOptions> & { nick: string } =
    o.server === "soju"
      ? { nick: "goose", username: "goose/ergo", serverPassword: "labpass" }
      : o.server === "znc"
        ? { nick: "zgoose", serverPassword: "goose/ergo:labpass" }
        : { nick: nick(who) };
  const s = new Session({
    host: "localhost",
    port,
    tls: useTls,
    ca: CA,
    sts: fileStsStore(stsFile()),
    ...login,
    onBug: (e, where) => {
      bugs.push(e);
      t.log(who, "!!", `bug in ${where}: ${e instanceof Error ? e.message : String(e)}`);
    },
    trace: (tr: Trace) => {
      if (tr.kind === "in") t.log(who, "<-", tr.text + (tr.encoding === "utf-8" ? "" : `   [decoded as ${tr.encoding}]`));
      else if (tr.kind === "out") {
        sent.push(tr.text);
        t.log(who, "->", tr.text);
      } else t.log(who, "**", tr.text);
    },
    ...o,
    nick: o.nick ?? login.nick,
  });
  s.subscribe((e) => {
    events.push(e);
    if (e.kind === "ready") t.log(who, "**", `event ready: account ${e.account ?? "-"}, restored [${e.restored.join(" ")}]`);
    if (e.kind === "message" && e.replayed) t.log(who, "**", `event: JOIN ${e.line.msg.params[0]} marked replayed`);
  });
  const until = <T>(find: () => T | undefined, ms: number): Promise<T | undefined> =>
    new Promise((done) => {
      const found = find();
      if (found !== undefined) return done(found);
      const off = s.subscribe(() => {
        const f = find();
        if (f !== undefined) finish(f);
      });
      const timer = setTimeout(() => finish(undefined), ms);
      const finish = (v: T | undefined) => {
        off();
        clearTimeout(timer);
        done(v);
      };
    });
  const lines = (): Line[] => events.flatMap((e) => (e.kind === "message" ? [e.line] : []));
  const states = (): SessionState[] => events.flatMap((e) => (e.kind === "state" ? [e.state] : []));
  const c: Client = {
    s,
    who,
    bugs,
    events,
    get lines() {
      return lines();
    },
    get states() {
      return states();
    },
    sent,
    line: (pred, ms = 10_000) => until(() => lines().find(pred), ms),
    event: (pred, ms = 10_000) => until(() => events.find(pred), ms),
    state: (pred, ms = 30_000) => until(() => (pred(s.state) ? s.state : undefined), ms),
    stop: () => s.stop("done"),
  };
  t.note(`${who} = ${o.server} ${useTls ? "tls" : "plain"}`);
  s.connect();
  if (o.ready !== false) {
    const st = await c.state((x) => x.kind === "registered" || x.kind === "stopped", 30_000);
    if (st?.kind === "registered") await c.event((e) => e.kind === "ready", 45_000);
  }
  return c;
}

/** Waits until `until(lines)` is true, or `ms` passed. Returns the matching lines. */
export async function collect(c: Client, pred: (l: Line) => boolean, until: (got: Line[]) => boolean, ms = 30_000): Promise<Line[]> {
  const end = Date.now() + ms;
  for (;;) {
    const got = c.lines.filter(pred);
    if (until(got) || Date.now() > end) return got;
    await sleep(100);
  }
}

export const stateText = (s: SessionState | undefined) => (s ? describeState(s) : "(none)");

/**
 * A raw IRC socket, for what honk would never send (a Latin-1 line) and for an op that
 * holds a channel. Every line goes into the transcript.
 */
export class Raw {
  readonly lines: string[] = [];
  closed = false;
  private buf = "";
  private waiters: (() => void)[] = [];

  private constructor(
    private readonly sock: net.Socket,
    private readonly who: string,
    private readonly t: Transcript,
  ) {
    sock.on("data", (d: Buffer) => {
      this.buf += d.toString("latin1");
      let nl: number;
      while ((nl = this.buf.indexOf("\n")) !== -1) {
        const line = Buffer.from(this.buf.slice(0, nl).replace(/\r$/, ""), "latin1").toString("utf8");
        this.buf = this.buf.slice(nl + 1);
        this.lines.push(line);
        t.log(who, "<-", line);
        if (line.startsWith("PING ")) this.send("PONG " + line.slice(5));
      }
      for (const w of this.waiters.splice(0)) w();
    });
    sock.on("close", () => {
      this.closed = true;
      for (const w of this.waiters.splice(0)) w();
    });
    sock.on("error", () => {});
  }

  static open(who: string, server: ServerName, t: Transcript): Promise<Raw> {
    const lab = LAB_SERVERS[server];
    return new Promise((done, fail) => {
      const sock = lab.tls
        ? tls.connect({ host: "127.0.0.1", port: lab.tls, ca: CA })
        : net.connect({ host: "127.0.0.1", port: lab.plain });
      sock.once("error", fail);
      sock.once(lab.tls ? "secureConnect" : "connect", () => done(new Raw(sock, who, t)));
    });
  }

  send(line: string): void {
    this.t.log(this.who, "->", line);
    this.sock.write(line + "\r\n");
  }

  sendBytes(bytes: Uint8Array, note: string): void {
    this.t.log(this.who, "=>", note);
    this.sock.write(bytes);
  }

  async waitFor(re: RegExp, ms = 5000): Promise<string | undefined> {
    const end = Date.now() + ms;
    let from = 0;
    for (;;) {
      const hit = this.lines.slice(from).find((l) => re.test(l));
      if (hit !== undefined) return hit;
      from = this.lines.length;
      if (this.closed || Date.now() >= end) return undefined;
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, Math.max(0, end - Date.now()));
      });
    }
  }

  /** NICK and USER, then waits for the end of the MOTD. */
  async register(n: string): Promise<void> {
    this.send(`NICK ${n}`);
    this.send(`USER ${n} 0 * :${n}`);
    await this.waitFor(/ (376|422) /, 10_000);
  }

  close(): void {
    this.sock.destroy();
  }
}

// ---- the results matrix ----

export type Status = "PASS" | "FAIL" | "N/A";
export interface Result {
  readonly status: Status;
  readonly detail: string;
  readonly file?: string;
}

const MATRIX = join(RESULTS, "matrix.json");

export function record(scenario: string, server: string, r: Result): void {
  let m: Record<string, Record<string, Result>> = {};
  try {
    m = JSON.parse(readFileSync(MATRIX, "utf8")) as Record<string, Record<string, Result>>;
  } catch {
    // no matrix yet
  }
  (m[scenario] ??= {})[server] = r;
  writeFileSync(MATRIX, JSON.stringify(m, null, 2) + "\n");
  console.log(`${scenario.padEnd(4)} ${server.padEnd(8)} ${r.status.padEnd(4)} ${r.detail}`);
}

/** Runs one scenario on one server, with its own transcript file. */
export async function scenario(id: string, server: string, fn: (t: Transcript) => Promise<Omit<Result, "file">>): Promise<void> {
  const file = `${id}-${server}.txt`;
  const t = new Transcript(`scenario ${id} on ${server}`);
  let r: Omit<Result, "file">;
  try {
    r = await fn(t);
  } catch (e) {
    r = { status: "FAIL", detail: `error: ${e instanceof Error ? e.message : String(e)}` };
    t.note(`ERROR ${e instanceof Error ? e.stack : String(e)}`);
  }
  t.note(`RESULT ${r.status}: ${r.detail}`);
  t.save(file);
  record(id, server, { ...r, file });
}

export type Outcome = Omit<Result, "file">;
export const pass = (detail: string): Outcome => ({ status: "PASS", detail });
export const fail = (detail: string): Outcome => ({ status: "FAIL", detail });
export const na = (detail: string): Outcome => ({ status: "N/A", detail });
export const check = (ok: boolean, detail: string): Outcome => (ok ? pass(detail) : fail(detail));

export function docker(...args: string[]): string {
  const r = Bun.spawnSync(["docker", ...args]);
  if (r.exitCode !== 0) throw new Error(`docker ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}
