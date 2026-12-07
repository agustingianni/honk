/**
 * Registration as a pure state machine: parsed lines go in, actions come out. It has
 * no socket and no timer, so a test is a scripted conversation with a server:
 *
 *   C: CAP REQ :server-time batch draft/chathistory
 *   S: :srv CAP * NAK :server-time batch draft/chathistory
 *   C: CAP REQ :server-time
 *   C: CAP REQ :batch
 *   C: CAP REQ :draft/chathistory
 *   S: :srv CAP * ACK :server-time
 *   S: :srv CAP * ACK :batch
 *   S: :srv CAP * NAK :draft/chathistory
 *   C: CAP END
 *
 * With draft/pre-away ACKed and an away text from the last connection, "AWAY :text"
 * goes just before CAP END.
 *
 * The timers around it (the 20 s SASL wait, the 60 s register wait) are in session.ts.
 */

import { DEFAULT_CASEMAPPING, nameKey } from "./casemapping.ts";
import { formatMessage, type Message } from "./message.ts";
import { Caps, parseCapList, parseKv, wholeNumber } from "./isupport.ts";
import { authenticateLines, needsKey, SaslAbort, type KeyRequest, type Mechanism, type Reply } from "./sasl.ts";
import type { CertError } from "./certErrors.ts";

export interface RegConfig {
  readonly nick: string;
  /** Nicks to try, in order, when `nick` is refused, before the made-up ones (#364). */
  readonly altNicks?: readonly string[];
  readonly username: string;
  readonly realname: string;
  /** PASS. soju and ZNC take the account password here. */
  readonly serverPassword?: string;
  /**
   * The SASL mechanisms honk may use, best first: [SCRAM-SHA-512, SCRAM-SHA-256, PLAIN]
   * for authMethod "sasl" (#376). honk asks for the first one the server's sasl cap
   * lists, and after a 904 tries the next listed one. A server without a list gets the
   * last one.
   */
  readonly sasl?: readonly Mechanism[];
  /** True when the link is TLS. It decides what an sts cap means. */
  readonly tls: boolean;
  /** The caps honk asks for, when the server offers them. Never "all": ergo drops a client for one it forbids. */
  readonly wanted: readonly string[];
  /** Where the offered and enabled caps go. The session passes its own, so they outlive registration. */
  readonly caps?: Caps;
  /**
   * A plain link to `address`, a public address, where honk may not send the password
   * (#153). Only CAP LS goes out: an sts port in the reply moves honk to TLS (#158).
   * A server that answers it has no STS stops honk, and so may one that sends lines but
   * never answers it (see ignoredCap). Anything else (a close, an ERROR, silence) is left
   * to the Session, which retries as on any link.
   */
  readonly plaintextHold?: { readonly address: string };
  /**
   * The server ignored CAP on the last attempt (capUnanswered). Without it, a plain link
   * with a server password sends PASS, NICK and USER only after the CAP LS reply, so an
   * sts port in it moves honk to TLS first (#514). Such a server never replies, so the
   * lines go out at once.
   */
  readonly capIgnored?: true;
  /**
   * Your away text from the last connection. With draft/pre-away it goes out before
   * CAP END, so the server has you away from the start, with no moment "back" (#381).
   */
  readonly away?: string;
}

/** The cap that lets AWAY go out before CAP END. */
export const PRE_AWAY_CAP = "draft/pre-away";

/** The cap of REGISTER and VERIFY: /register makes an account. See src/irc/accountRegistration.ts. */
export const ACCOUNT_REGISTRATION_CAP = "draft/account-registration";

/** The cap that keeps a read marker per buffer on the server (MARKREAD). */
export const READ_MARKER_CAP = "draft/read-marker";

const isScram = (m: Mechanism): boolean => m.name.startsWith("SCRAM-");

/** A SASL mechanism list, "PLAIN,EXTERNAL", from CAP LS or 908. An empty list gives []. */
const mechList = (v: string): string[] => v.split(",").filter(Boolean);

/** Why honk stops for good. A retry would get the same answer. */
export type Fatal =
  | { readonly code: "sasl-unavailable" }
  /** `wanted` is the mechanism honk asked for, or its choices ("A or B"); `offered` is the server's list, maybe empty. */
  | { readonly code: "sasl-mech-unavailable"; readonly wanted: string; readonly offered: readonly string[] }
  /** `plainMayWork`: SCRAM was refused, honk had no PLAIN to try, and the server offers it: authMethod "sasl" would try it. */
  | { readonly code: "sasl-failed"; readonly numeric: string; readonly text: string; readonly plainMayWork?: true }
  /** honk sent "AUTHENTICATE *": the server's SASL message was wrong (a SaslAbort). `text` says how. */
  | { readonly code: "sasl-aborted"; readonly text: string }
  | { readonly code: "nick-refused"; readonly numeric: string; readonly nick: string; readonly text: string }
  | { readonly code: "password-refused"; readonly text: string }
  /** passwordCommand or serverPasswordCommand gave no password (#429). `text` says why, never the password. */
  | { readonly code: "password-command"; readonly text: string }
  | { readonly code: "banned"; readonly text: string }
  /**
   * An "https://" proxy at `host` and `port` sent a certificate honk rejects (#541).
   * `certCode` is the TLS code, such as "CERT_HAS_EXPIRED"; `names`, for a certificate
   * with another host name, the names it is for.
   */
  | { readonly code: "proxy-cert"; readonly host: string; readonly port: number; readonly certCode: CertError; readonly names?: readonly string[] }
  /** The port answered TLS with plain text: it has no TLS. A retry would get the same. */
  | { readonly code: "no-tls" }
  | {
      readonly code: "tls-failed";
      readonly text: string;
      /** For a certificate with another host name: the names it is for. */
      readonly names?: readonly string[];
      /** A certificate nobody vouches for, as a bouncer's own one: honk offers a pin (#180). */
      readonly pinnable?: true;
      /** The SHA-256 fingerprint of the certificate the server sent, if honk read it (#180). */
      readonly fingerprint?: string;
      /** TLS only because of a stored STS policy, which lasts until then (ms). */
      readonly stsUntil?: number;
    }
  | {
      readonly code: "plaintext-password";
      readonly address: string;
      /** The server never answered CAP LS, so honk can't tell if it offers TLS. */
      readonly noCap?: true;
    };

export type RegOut =
  | { readonly kind: "send"; readonly line: string }
  | { readonly kind: "nick-retry"; readonly tried: string; readonly next: string; readonly numeric: string }
  | { readonly kind: "sts-upgrade"; readonly port: number }
  | { readonly kind: "sts-policy"; readonly duration: number }
  | {
      readonly kind: "registered";
      readonly nick: string;
      readonly account: string | undefined;
    }
  /** End this attempt and try again after the backoff. */
  | { readonly kind: "retry"; readonly why: string }
  /**
   * Make this key (deriveKey, in the thread pool) and pass it to keyReady (#660). Give
   * Registration no line until then.
   */
  | { readonly kind: "derive"; readonly request: KeyRequest }
  | { readonly kind: "fatal"; readonly reason: Fatal };

/**
 * How many other nicks honk tries before it gives up (#166): "_" added to a taken nick,
 * or, after a 432 for such a nick (too long), its last letters replaced by "_".
 */
const NICK_RETRIES = 3;
const REQ_BYTES = 400;

/** "aborted": honk sent "AUTHENTICATE *" and stopped, so the server's answers don't count. */
type Phase = "ls" | "req" | "sasl" | "end" | "done" | "aborted";

const send = (line: string): RegOut => ({ kind: "send", line });
const fatal = (reason: Fatal): RegOut => ({ kind: "fatal", reason });
const last = (m: Message): string => m.params.at(-1) ?? "";
/**
 * The stop on a held link whose server says it has no STS: a whole CAP LS without an sts
 * port, or 421 or 451 (no CAP at all). A retry would get the same answer.
 */
const holdStop = (hold: { readonly address: string }): RegOut => fatal({ code: "plaintext-password", address: hold.address });

/** The PONG for a PING. */
export function pong(m: Message): string {
  return formatMessage("PONG", [m.params[0] ?? ""]);
}

/**
 * What an sts cap value asks of this link, from CAP LS or CAP NEW. On a plain link with
 * a port: close and come back with TLS. On a TLS link with a duration: keep the policy.
 */
export function stsOut(value: string, tls: boolean): RegOut | undefined {
  const keys = value.split(",").map((p) => p.split("=")[0]);
  // "Keys specified in this document MUST only occur at most once": a value that
  // repeats one is broken, and a broken value is no policy. Unknown keys are skipped.
  for (const k of ["port", "duration", "preload"]) if (keys.filter((x) => x === k).length > 1) return undefined;
  const policy = parseKv(value);
  if (!tls) {
    const port = wholeNumber(policy.get("port"));
    return port !== undefined && port >= 1 && port <= 65_535 ? { kind: "sts-upgrade", port } : undefined;
  }
  const duration = wholeNumber(policy.get("duration"));
  return duration === undefined ? undefined : { kind: "sts-policy", duration: Math.min(duration, MAX_STS_DURATION) };
}

/** One year, as Chrome caps HSTS max-age: a typo or a hostile server can't pin a host for ages. */
export const MAX_STS_DURATION = 31_536_000;

/** Packs cap names into "CAP REQ" lines whose list stays under REQ_BYTES. */
function packReq(names: readonly string[]): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const n of names) {
    if (cur !== "" && cur.length + 1 + n.length > REQ_BYTES) {
      lines.push(cur);
      cur = "";
    }
    cur = cur === "" ? n : `${cur} ${n}`;
  }
  if (cur !== "") lines.push(cur);
  return lines.map((l) => `CAP REQ :${l}`);
}

export class Registration {
  private phase: Phase = "ls";
  readonly caps: Caps;
  /** Names sent in a REQ with no ACK or NAK yet. ergo splits a long ACK into lines. */
  private readonly waiting = new Set<string>();
  /** Names already asked for alone after a NAK. */
  private readonly retried = new Set<string>();
  private lsDone = false;
  /** How many of the configured altNicks honk has tried. */
  private altTries = 0;
  /** How many made-up nicks honk has tried. */
  private nickTries = 0;
  /** Every nick sent at this login, folded as rfc1459 (no 005 yet). See isNew. */
  private readonly sentNicks = new Set<string>();
  /** The server sent 432 for the configured nick: honk makes up no nick from it. */
  private nickInvalid = false;
  /** The try at which a retry nick got 432 (too long): later tries keep the configured length. */
  private sameLengthFrom: number | undefined;
  private saslDone = false;
  /** The SASL mechanism in use: the best of `sasl` that CAP LS lists, else the last one. */
  private mech: Mechanism | undefined;
  /** The base64 of a server AUTHENTICATE message sent in 400-byte chunks, so far. */
  private saslIn = "";
  /** The listed mechanisms after `mech`, best first: the next is tried after a 904. */
  private next: Mechanism[] = [];
  /** The mechanisms honk sent "AUTHENTICATE <name>" for on this connection. */
  private readonly tried = new Set<Mechanism>();
  private sentAway = false;
  /** For capUnanswered: a line other than CAP or ERROR came, and a CAP line came. */
  private heard = false;
  private heardCap = false;
  /**
   * PASS, NICK and USER wait for the CAP LS reply (see capIgnored and plaintextHold),
   * until heldLogin sends them.
   */
  private waitsForLs: boolean;
  nick: string;
  account: string | undefined;

  constructor(private readonly cfg: RegConfig) {
    this.nick = cfg.nick;
    this.isNew(cfg.nick);
    this.caps = cfg.caps ?? new Caps();
    this.mech = cfg.sasl?.at(-1);
    this.waitsForLs = cfg.plaintextHold !== undefined || (!cfg.tls && cfg.serverPassword !== undefined && !cfg.capIgnored);
  }

  /** The SASL mechanism in use, or to be used: the trace shows its name. */
  get mechanism(): Mechanism | undefined {
    return this.mech;
  }

  get done(): boolean {
    return this.phase === "done";
  }

  /** The away text went out before CAP END (draft/pre-away), so no AWAY is needed after 001. */
  get awaySent(): boolean {
    return this.sentAway;
  }

  /** True from "AUTHENTICATE <mechanism>" until the SASL result. The session times this. */
  get saslWaiting(): boolean {
    return this.phase === "sasl";
  }

  /** The first lines, all at once, as soon as the socket is open. */
  start(): RegOut[] {
    const out = [send("CAP LS 302")];
    if (this.waitsForLs) return out;
    return [...out, ...this.login()];
  }

  /** The login lines start() held back, once, or nothing. */
  private heldLogin(): RegOut[] {
    if (!this.waitsForLs) return [];
    this.waitsForLs = false;
    return this.login();
  }

  /** PASS, if there is a server password, then NICK and USER. */
  private login(): RegOut[] {
    const out: RegOut[] = [];
    if (this.cfg.serverPassword !== undefined) out.push(send(formatMessage("PASS", [this.cfg.serverPassword])));
    out.push(send(formatMessage("NICK", [this.nick])));
    out.push(send(formatMessage("USER", [this.cfg.username, "0", "*", this.cfg.realname])));
    return out;
  }

  handle(m: Message): RegOut[] {
    if (m.command === "CAP") this.heardCap = true;
    else if (m.command !== "ERROR") this.heard = true;
    if (m.command === "PING") return [send(pong(m))];
    if (this.phase === "done" || this.phase === "aborted") return [];
    switch (m.command) {
      case "CAP":
        return this.onCap(m);
      case "AUTHENTICATE":
        return this.onAuthenticate(m);
      case "900": // logged in, but not the end of SASL: soju sends 900 after 001
        this.account = m.params[2];
        return [];
      case "902":
      case "903":
      case "904":
      case "905":
      case "906":
      case "907":
      case "908":
        return this.onSaslResult(m);
      case "432":
        return this.onNickInvalid(m);
      case "433":
      case "436":
      case "437":
        return this.onNickTaken(m);
      case "464":
        return [fatal({ code: "password-refused", text: last(m) })];
      case "465":
        return [fatal({ code: "banned", text: last(m) })];
      case "451": // "451 * :You have not registered", for CAP LS, or "451 * CAP :..."
        if (!this.waitsForLs || (m.params.length >= 3 && m.params[1]?.toUpperCase() !== "CAP")) return [];
        return this.noCap();
      case "421":
        if (m.params[1]?.toUpperCase() !== "CAP") return [];
        return this.noCap();
      case "001":
        if (this.mech && !this.saslDone) return [fatal({ code: "sasl-unavailable" })];
        this.nick = m.params[0] ?? this.nick;
        this.phase = "done";
        return [
{ kind: "registered", nick: this.nick, account: this.account }];
      default:
        return [];
    }
  }

  /**
   * A SASL result counts only while honk waits for one: a server may send a stray 904
   * with no login going on, and it must not stop honk for good (#666). 900 is not one
   * of these: it only names the account.
   */
  private onSaslResult(m: Message): RegOut[] {
    if (this.phase !== "sasl") return [];
    switch (m.command) {
      case "903":
        if (this.serverUnproved) {
          return [fatal({ code: "sasl-aborted", text: `The server said you are logged in, but skipped its ${this.mech?.name} proof, so it may not be the real server.` })];
        }
      // falls through
      case "907":
        this.saslDone = true;
        return this.capEnd();
      case "906":
        // Not after honk's own "AUTHENTICATE *" (the "aborted" phase drops it), so the
        // server aborted: the services are down. Solanum still offers sasl then, and
        // answers 906. They may come back.
        return [{ kind: "retry", why: `the server's SASL service is not answering (906 ${last(m)})` }];
      case "904":
        // An account made before the server had SCRAM may have no SCRAM key, and PLAIN
        // logged it in before (#376). Not after the server's proof: then the server knew
        // the password, and PLAIN would only hand it over.
        if (this.next.length > 0 && !this.mech?.done?.()) {
          this.mech = this.next.shift()!;
          this.tried.add(this.mech);
          this.saslIn = "";
          return [send(`AUTHENTICATE ${this.mech.name}`)];
        }
      // falls through
      case "902":
      case "905":
        return [fatal(this.saslFailed(m.command, last(m)))];
      case "908": {
        // The list comes before the 904 (Solanum, Atheme), as when CAP LS had none: the
        // 904 then moves to the best one honk has.
        const offered = mechList(m.params[1] ?? "");
        this.next = this.listed(offered);
        if (this.next.length > 0) return [];
        return [fatal({ code: "sasl-mech-unavailable", wanted: this.mech?.name ?? "", offered })];
      }
      default:
        return [];
    }
  }

  /** A server without CAP: NICK and USER are enough, after PASS if start() held them. */
  private noCap(): RegOut[] {
    if (this.cfg.plaintextHold) return [holdStop(this.cfg.plaintextHold)];
    if (this.mech) return [fatal({ code: "sasl-unavailable" })];
    this.phase = "end";
    return this.heldLogin();
  }

  /** "433 <me> <nick> :text": the nick is params[1] only with 3 or more params. */
  private nickParam(m: Message): string {
    return m.params.length >= 3 ? (m.params[1] ?? this.nick) : this.nick;
  }

  private onCap(m: Message): RegOut[] {
    const sub = (m.params[1] ?? "").toUpperCase();
    const more = m.params.length >= 4 && m.params[2] === "*";
    const list = parseCapList(last(m));
    switch (sub) {
      case "LS":
        return this.collectLs(m) ? this.afterLs() : [];
      case "ACK":
        this.caps.acked(last(m));
        for (const [k] of list) this.waiting.delete(k.replace(/^-/, ""));
        return this.afterReplies();
      case "NAK":
        return this.onNak(list.map(([k]) => k));
      case "NEW": {
        const sts = this.caps.added(last(m)).includes("sts") && this.offeredSts();
        return sts ? [sts] : [];
      }
      case "DEL":
        this.caps.removed(last(m));
        return [];
      default:
        return [];
    }
  }

  /**
   * On a held link: the stop, if the server sent lines but no CAP reply. Such a server
   * ignores CAP, so it has no STS. ircd 2.11 does this, with no 421 or 451: it sends a
   * notice, then closes the link after its own timeout. An ERROR line does not count, so
   * a bare "Too many connections" is not taken for it. The Session counts it only for a
   * link that stayed open long enough, and stops at the second attempt in a row: a link
   * that drops early, or a busy server slow to answer once, is retried.
   */
  get ignoredCap(): Fatal | undefined {
    const hold = this.cfg.plaintextHold;
    return hold && this.capUnanswered ? { code: "plaintext-password", address: hold.address, noCap: true } : undefined;
  }

  /** The server sent lines other than CAP or ERROR, but no CAP line. See ignoredCap. */
  get capUnanswered(): boolean {
    return this.heard && !this.heardCap;
  }

  /** Keeps the caps of one CAP LS line. True once the last line came. */
  private collectLs(m: Message): boolean {
    if (this.lsDone) return false;
    for (const [k, v] of parseCapList(last(m))) this.caps.offered.set(k, v);
    if (m.params.length >= 4 && m.params[2] === "*") return false;
    this.lsDone = true;
    return true;
  }

  /** What the sts cap in CAP LS asks of this link, if the server offers one. */
  private offeredSts(): RegOut | undefined {
    const value = this.caps.offered.get("sts");
    return value === undefined ? undefined : stsOut(value, this.cfg.tls);
  }

  private afterLs(): RegOut[] {
    const out: RegOut[] = [];
    const sts = this.offeredSts();
    // An upgrade goes before anything else.
    if (sts?.kind === "sts-upgrade") return [sts];
    if (this.cfg.plaintextHold) return [holdStop(this.cfg.plaintextHold)];
    if (sts) out.push(sts);
    out.push(...this.heldLogin());
    if (this.mech) {
      const v = this.caps.offered.get("sasl");
      if (v === undefined) return [...out, fatal({ code: "sasl-unavailable" })];
      const offered = mechList(v);
      if (offered.length > 0) {
        const listed = this.listed(offered);
        if (listed.length === 0) {
          const wanted = (this.cfg.sasl ?? []).map((x) => x.name).join(" or ");
          return [...out, fatal({ code: "sasl-mech-unavailable", wanted, offered })];
        }
        [this.mech, ...this.next] = listed as [Mechanism, ...Mechanism[]];
      }
    }
    const want = this.cfg.wanted.filter((c) => c !== "sts" && c !== "sasl" && this.caps.offered.has(c));
    if (this.mech) want.push("sasl");
    if (want.length === 0) return [...out, ...this.capEnd()];
    this.phase = "req";
    for (const c of want) this.waiting.add(c);
    return [...out, ...packReq(want).map(send)];
  }

  private onNak(names: string[]): RegOut[] {
    const out: RegOut[] = [];
    for (const n of names) this.waiting.delete(n);
    if (names.length > 1) {
      // Every lab server refuses a REQ as a whole (#179). Ask again one name per line,
      // once, so one bad cap costs only itself.
      for (const n of names) {
        if (this.retried.has(n)) continue;
        this.retried.add(n);
        this.waiting.add(n);
        out.push(send(`CAP REQ :${n}`));
      }
      return out.length > 0 ? out : this.afterReplies();
    }
    if (names[0] === "sasl" && this.mech) return [fatal({ code: "sasl-unavailable" })];
    return this.afterReplies();
  }

  private afterReplies(): RegOut[] {
    if (this.phase !== "req" || this.waiting.size > 0) return [];
    if (this.mech) {
      if (!this.caps.enabled.has("sasl")) return [fatal({ code: "sasl-unavailable" })];
      this.phase = "sasl";
      this.tried.add(this.mech);
      return [send(`AUTHENTICATE ${this.mech.name}`)];
    }
    return this.capEnd();
  }

  /**
   * honk's mechanisms in `offered`, best first, not tried yet, with one SCRAM at most:
   * after a 904 to one SCRAM, another would fail the same way with a wrong password, and
   * each failure counts toward the server's limit (ergo throttles logins).
   */
  private listed(offered: readonly string[]): Mechanism[] {
    const ok = (this.cfg.sasl ?? []).filter((x) => offered.includes(x.name) && !this.tried.has(x));
    const scram = ok.find(isScram);
    return ok.filter((x) => !isScram(x) || x === scram);
  }

  /** The mechanism in use has a server proof (SCRAM), and it has not come yet. */
  private get serverUnproved(): boolean {
    return this.mech?.done !== undefined && !this.mech.done();
  }

  /**
   * A refused SCRAM login with authMethod "scram" (no PLAIN to fall back to) on a server
   * that offers PLAIN: the account may have no SCRAM key, and "sasl" would try PLAIN.
   */
  private saslFailed(numeric: string, text: string): Fatal {
    const hasPlain = (this.cfg.sasl ?? []).some((x) => x.name === "PLAIN");
    const offered = mechList(this.caps.offered.get("sasl") ?? "");
    const plainMayWork = !hasPlain && this.mech && isScram(this.mech) && offered.includes("PLAIN");
    return { code: "sasl-failed", numeric, text, ...(plainMayWork ? { plainMayWork: true } : {}) };
  }

  /**
   * A server message comes as authenticateLines() sends ours: base64 in chunks of 400,
   * the last one shorter, or "+" after a last chunk of exactly 400.
   */
  private onAuthenticate(m: Message): RegOut[] {
    if (this.phase !== "sasl" || !this.mech) return [];
    const arg = m.params[0] ?? "";
    if (arg !== "+") this.saslIn += arg;
    if (arg.length === 400) return [];
    const challenge = new Uint8Array(Buffer.from(this.saslIn, "base64"));
    this.saslIn = "";
    try {
      const reply = this.mech.respond(challenge);
      return needsKey(reply) ? [{ kind: "derive", request: reply.needKey }] : this.answer(reply);
    } catch (e) {
      return this.saslAbort(e);
    }
  }

  /** The key of the last "derive": the mechanism's answer. */
  keyReady(salted: Buffer): RegOut[] {
    if (this.phase !== "sasl" || !this.mech?.withKey) return [];
    return this.answer(this.mech.withKey(salted));
  }

  /**
   * The AUTHENTICATE lines for a Reply. No reply: a SCRAM e= refusal. Atheme sends its
   * 904 right after it, and the 904 picks PLAIN or sasl-failed. Without a 904, the
   * session's SASL timer ends the attempt.
   */
  private answer(reply: Reply): RegOut[] {
    return reply ? authenticateLines(reply).map(send) : [];
  }

  /** A SaslAbort from the mechanism: "AUTHENTICATE *" and a fatal. Other errors are bugs. */
  private saslAbort(e: unknown): RegOut[] {
    if (!(e instanceof SaslAbort)) throw e;
    this.phase = "aborted";
    return [send("AUTHENTICATE *"), fatal({ code: "sasl-aborted", text: e.message })];
  }

  /**
   * CAP END, once, only after the REQ replies and the SASL result. ergo and soju take
   * it earlier, but servers with separate services may not. With draft/pre-away, your
   * away text goes just before it.
   */
  private capEnd(): RegOut[] {
    if (this.phase === "end" || this.phase === "done") return [];
    this.phase = "end";
    const away = this.cfg.away;
    if (!away || !this.caps.has(PRE_AWAY_CAP)) return [send("CAP END")];
    this.sentAway = true;
    return [send(formatMessage("AWAY", [away])), send("CAP END")];
  }

  /**
   * 432 for the configured nick: honk tries the altNicks, but makes up no nick from it,
   * and stops when they run out (ADR 0004). Some servers send it for a nick held for
   * services. For one of the altNicks it means that alternative can't be used here. For
   * one of our made-up nicks it means the "_" made it too long (NICKLEN): the next tries
   * keep the configured length, "goose" -> "goos_" -> "goo__".
   */
  private onNickInvalid(m: Message): RegOut[] {
    const tried = this.nickParam(m);
    if (this.nick === this.cfg.nick || tried === this.cfg.nick) this.nickInvalid = true;
    else if (this.nickTries > 0) this.sameLengthFrom ??= this.nickTries;
    return this.onNickTaken(m);
  }

  /** The next nick to try: the configured altNicks in order, then the made-up ones. */
  private onNickTaken(m: Message): RegOut[] {
    // InspIRCd's overrule has 3 params too: "433 old old :Nickname overruled."
    const tried = this.nickParam(m);
    const alts = this.cfg.altNicks ?? [];
    while (this.altTries < alts.length) {
      const alt = alts[this.altTries++]!;
      if (this.isNew(alt)) return this.retryWith(tried, alt, m.command);
    }
    const nick = this.cfg.nick;
    while (!this.nickInvalid && ++this.nickTries <= NICK_RETRIES) {
      const cut = this.sameLengthFrom === undefined ? 0 : Math.min(this.nickTries - this.sameLengthFrom, nick.length);
      const next = cut === 0 ? nick + "_".repeat(this.nickTries) : nick.slice(0, nick.length - cut) + "_".repeat(cut);
      if (this.isNew(next)) return this.retryWith(tried, next, m.command);
    }
    return [fatal({ code: "nick-refused", numeric: m.command, nick: tried, text: last(m) })];
  }

  /** True the first time: honk never sends the same nick twice at one login. */
  private isNew(nick: string): boolean {
    const key = nameKey(nick, DEFAULT_CASEMAPPING);
    if (this.sentNicks.has(key)) return false;
    this.sentNicks.add(key);
    return true;
  }

  private retryWith(tried: string, next: string, numeric: string): RegOut[] {
    this.nick = next;
    return [{ kind: "nick-retry", tried, next, numeric }, send(formatMessage("NICK", [next]))];
  }
}
