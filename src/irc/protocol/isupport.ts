/**
 * RPL_ISUPPORT (005) and the CAP state. Both are maps that change in order: 005 at any
 * time (soju sends it again when its network connects, with -TOKEN to delete one), and
 * CAP NEW and DEL after 001.
 */

import { parsePrefix } from "./channels.ts";
import { nameKey, parseCasemapping, type Casemapping } from "./casemapping.ts";

/** The channel types of a server that sends no CHANTYPES in 005 (RFC 2812). */
export const DEFAULT_CHANTYPES = "#&";

/** STATUSMSG when the server sends none. */
export const DEFAULT_STATUSMSG = "@+";

/** "300" -> 300. Only digits: "", "1.5", "-5", "0x10", " 300" and "1e400" are not one. */
export function wholeNumber(text: string | undefined): number | undefined {
  return text !== undefined && /^\d+$/.test(text) ? Number(text) : undefined;
}

const utf8 = new TextDecoder();
const enc = new TextEncoder();

/**
 * An ISUPPORT value with "\xHH" escapes -> the value. Each escape is one byte, and the
 * bytes are decoded as UTF-8 (#188):
 *
 *   "Insp\x20Lab" -> "Insp Lab"      "Caf\xC3\xA9" -> "Café"
 */
function unescapeIsupportValue(raw: string): string {
  if (!raw.includes("\\x")) return raw;
  const out: number[] = [];
  for (let i = 0; i < raw.length; ) {
    const m = /^\\x([0-9A-Fa-f]{2})/.exec(raw.slice(i, i + 4));
    if (m?.[1] !== undefined) {
      out.push(parseInt(m[1], 16));
      i += 4;
    } else {
      const ch = String.fromCodePoint(raw.codePointAt(i) ?? 0);
      out.push(...enc.encode(ch));
      i += ch.length;
    }
  }
  return utf8.decode(new Uint8Array(out));
}

/** MODES when the server sends none, as RFC 2812 says. */
const DEFAULT_MODES = 3;

/** The RFC's PREFIX and CHANMODES, for a server that sends none. */
export const DEFAULT_PREFIX = "(ov)@+";
export const DEFAULT_CHANMODES = "beI,k,l,imnpst";

export class Isupport {
  private readonly map = new Map<string, string>();
  /** Parsed once per change: fold() runs several times for each line. */
  private mapping: Casemapping = parseCasemapping(undefined);

  /** The params of one 005 line: [me, ...tokens, "are supported by this server"]. */
  apply(params: readonly string[]): void {
    for (const tok of params.slice(1, -1)) {
      if (tok.startsWith("-")) {
        this.map.delete(tok.slice(1).toUpperCase());
        continue;
      }
      const eq = tok.indexOf("=");
      const key = (eq === -1 ? tok : tok.slice(0, eq)).toUpperCase();
      this.map.set(key, eq === -1 ? "" : unescapeIsupportValue(tok.slice(eq + 1)));
    }
    this.mapping = parseCasemapping(this.get("CASEMAPPING"));
  }

  clear(): void {
    this.map.clear();
    this.mapping = parseCasemapping(undefined);
  }

  get(key: string): string | undefined {
    return this.map.get(key);
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  entries(): IterableIterator<[string, string]> {
    return this.map.entries();
  }

  /** TARGMAX for one command: a number, Infinity for "CMD:" (no limit), undefined when not given. */
  targmax(command: string): number | undefined {
    for (const part of (this.get("TARGMAX") ?? "").split(",")) {
      const [cmd, n] = part.split(":");
      if (cmd?.toUpperCase() === command.toUpperCase()) return n === undefined || n === "" ? Infinity : Number(n);
    }
    return undefined;
  }

  /**
   * The CHANLIMIT entry for channels that start with `prefix`. "#&:15" means at most 15
   * channels that start with # or & together:
   *
   *   CHANLIMIT=#&:15  chanlimit("#") -> { prefixes: "#&", limit: 15 }
   */
  chanlimit(prefix: string): { readonly prefixes: string; readonly limit: number } | undefined {
    for (const part of (this.get("CHANLIMIT") ?? "").split(",")) {
      const [prefixes = "", n = ""] = part.split(":");
      if (prefix !== "" && prefixes.includes(prefix)) return { prefixes, limit: n === "" ? Infinity : Number(n) };
    }
    return undefined;
  }

  /** A length such as HOSTLEN or USERLEN. Undefined when missing, 0, or not plain digits (#386). */
  length(key: string): number | undefined {
    const n = wholeNumber(this.get(key));
    return n === undefined || n < 1 ? undefined : n;
  }

  /** The server lets clients send fast (ergo, soju and InspIRCd in the lab). */
  get safeRate(): boolean {
    return this.has("SAFERATE") || this.has("SOJU.IM/SAFERATE");
  }

  /** The most messages one CHATHISTORY request may ask for. 0: no limit given. */
  get chathistoryLimit(): number | undefined {
    const v = this.get("CHATHISTORY") ?? this.get("DRAFT/CHATHISTORY");
    return v === undefined ? undefined : Number(v) || 0;
  }

  /** The most nicks MONITOR may hold: Infinity for "MONITOR" with no value, undefined without it. */
  get monitorLimit(): number | undefined {
    const v = this.get("MONITOR");
    return v === undefined ? undefined : v === "" ? Infinity : Number(v);
  }

  /**
   * MODES: the most mode changes that take a parameter, such as the "+o alice" of /op,
   * in one MODE line. 3 without the token (RFC 2812), Infinity for "MODES" with no value.
   */
  get modesLimit(): number {
    return this.get("MODES") === "" ? Infinity : (this.length("MODES") ?? DEFAULT_MODES);
  }

  get casemapping(): Casemapping {
    return this.mapping;
  }

  /** A nick or channel name folded with the server's CASEMAPPING. See nameKey. */
  fold(name: string): string {
    return nameKey(name, this.mapping);
  }

  /** CHANMODES, "A,B,C,D", or the RFC default. */
  get chanmodes(): string {
    return this.get("CHANMODES") ?? DEFAULT_CHANMODES;
  }

  /** The list modes, the first group of CHANMODES: "beI,k,l,imnpst" -> "beI". */
  get listModes(): string {
    return this.chanmodes.split(",")[0] ?? "";
  }

  /** PREFIX, such as "(qaohv)~&@%+", or the RFC default. */
  get prefix(): string {
    return this.get("PREFIX") ?? DEFAULT_PREFIX;
  }

  /**
   * The characters that send a message to some members of a channel only, such as
   * the "@" of "@#honk" (its ops). Without a STATUSMSG token, ops and voiced users.
   */
  get statusmsg(): string {
    return this.get("STATUSMSG") ?? DEFAULT_STATUSMSG;
  }

  /**
   * The characters a channel name starts with, such as "#&". "#&" before 005 and when
   * the server sends none (RFC 2812), "" for "CHANTYPES" with no value: no channels.
   */
  get chantypes(): string {
    return this.get("CHANTYPES") ?? DEFAULT_CHANTYPES;
  }

  /** The symbols of PREFIX: "(ov)@+" -> "@+". */
  get prefixSymbols(): string {
    return parsePrefix(this.prefix).symbols;
  }

  /** The letter of BOT= that marks a bot in WHO flags (#378), such as "B". "" for none. */
  get botFlag(): string {
    return this.get("BOT") ?? "";
  }

  /**
   * False when CLIENTTAGDENY blocks the client-only tag `tag` (without its "+"): the
   * server drops it, so sending it is no use.
   *
   *   CLIENTTAGDENY=*                  allowsClientTag("typing") -> false
   *   CLIENTTAGDENY=*,-typing          allowsClientTag("typing") -> true
   *   CLIENTTAGDENY=draft/react,typing allowsClientTag("typing") -> false
   */
  allowsClientTag(tag: string): boolean {
    const deny = (this.get("CLIENTTAGDENY") ?? "").split(",");
    if (deny.includes(`-${tag}`)) return true;
    return !deny.includes("*") && !deny.includes(tag);
  }

  /** The mode letters of PREFIX: "(ov)@+" -> "ov". */
  get prefixModes(): string {
    return parsePrefix(this.prefix).modes;
  }
}

/** "a b=1 c" -> [["a", ""], ["b", "1"], ["c", ""]]. */
export function parseCapList(text: string): [string, string][] {
  return text
    .split(" ")
    .filter((t) => t !== "")
    .map((t) => {
      const eq = t.indexOf("=");
      return eq === -1 ? [t, ""] : [t.slice(0, eq), t.slice(eq + 1)];
    });
}

/** The caps the server offers, with their values (#156), and the ones that are on. */
export class Caps {
  /** With their values from LS or NEW: "sasl=PLAIN,EXTERNAL" -> "PLAIN,EXTERNAL". */
  readonly offered = new Map<string, string>();
  readonly enabled = new Set<string>();

  has(cap: string): boolean {
    return this.enabled.has(cap);
  }

  /** CAP NEW. Returns the new names. */
  added(text: string): string[] {
    const names: string[] = [];
    for (const [k, v] of parseCapList(text)) {
      this.offered.set(k, v);
      names.push(k);
    }
    return names;
  }

  /** CAP DEL. A DEL of sts is ignored: the sts spec says a policy can't be removed that way. */
  removed(text: string): void {
    for (const [k] of parseCapList(text)) {
      if (k === "sts") continue;
      this.offered.delete(k);
      this.enabled.delete(k);
    }
  }

  /** CAP ACK after registration: "-cap" turns one off. */
  acked(text: string): void {
    for (const [k] of parseCapList(text)) {
      if (k.startsWith("-")) this.enabled.delete(k.slice(1));
      else this.enabled.add(k);
    }
  }

  reset(): void {
    this.offered.clear();
    this.enabled.clear();
  }
}

/**
 * "k=v,k=v" -> a map, for a cap value ("port=6697,duration=300") or a SCRAM message
 * ("r=abc,s=xyz==,i=4096"): a value may hold "=". "" for a key alone, as "email-required".
 */
export function parseKv(value: string): ReadonlyMap<string, string> {
  return new Map(
    value
      .split(",")
      .filter(Boolean)
      .map((p) => {
        const eq = p.indexOf("=");
        return eq === -1 ? [p, ""] : [p.slice(0, eq), p.slice(eq + 1)];
      }),
  );
}
