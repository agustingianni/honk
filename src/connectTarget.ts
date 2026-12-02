/**
 * Reads the words after /connect, or a server on the command line, in the forms that
 * web pages and other clients print:
 *
 *   ircs.overthewire.org                       -> TLS on 6697 (see resolvePort)
 *   -ssl ircs.overthewire.org 6697             -> the irssi style
 *   irc.libera.chat/+6697 alex #libera         -> the WeeChat and HexChat style
 *   ircs://alex@irc.libera.chat/#libera,#honk  -> a URL
 *   bnc.home.example -fingerprint 6C:BA:...    -> trust that certificate (#180)
 *
 * Words are read by their form, not their place: a port is digits ("+" means TLS), a
 * channel starts with # or &, and the first other word after the host is the nick.
 */

import { isIPv6 } from "node:net";
import { FINGERPRINT_EXAMPLE, parseFingerprint } from "./irc/protocol/certErrors.ts";

export interface ConnectTarget {
  host: string;
  /** Only when given. */
  port?: number;
  /** Only when given: by -ssl or -notls, a "+port", or an "ircs://" URL. */
  tls?: boolean;
  /**
   * An "irc://" URL: plain text for a server honk does not know. It is not a request
   * for plain text: a web page writes the link, so a known server keeps its TLS and
   * port. Only a typed -notls or --no-tls lowers TLS.
   */
  plainIfNew?: true;
  nick?: string;
  channels: string[];
  /** Only when given, by -fingerprint: the SHA-256 of the server's certificate, "6C:BA:...". */
  fingerprint?: string;
  /** Only when given, by a URL's "?key": the key of a channel, by its name in `channels`. */
  keys?: Record<string, string>;
}

const TLS_ON = new Set(["-ssl", "-tls"]);
const TLS_OFF = new Set(["-nossl", "-notls"]);
/** The draft's words for what a URL names: "irc://host/#honk,needkey". Not channels. */
const URL_FLAGS = new Set(["ischannel", "needkey", "needpass"]);
/** A URL that names a nick or a server, not channels: "irc://host/alice,isnick". */
const NOT_CHANNELS = new Set(["isnick", "isserver"]);

/** A word shaped like a port: "6697" or "+6697" (TLS, the HexChat style). */
const PORT_WORD = /^(\+)?(\d+)$/;

/** Whether /connect reads `word` as its port. */
export const isPortWord = (word: string): boolean => PORT_WORD.test(word);

/** "6697" or "+6697". Undefined if `word` isn't a port from 1 to 65535. */
function readPort(word: string): { port: number; tls?: boolean } | undefined {
  const m = PORT_WORD.exec(word);
  const port = m ? Number(m[2]) : 0;
  if (!m || port < 1 || port > 65535) return undefined;
  return m[1] ? { port, tls: true } : { port };
}

/**
 * "host:port", with an IPv6 host in brackets, so that the two read apart and /connect
 * reads the text back:
 *
 *   ("2001:db8::1", 7000) -> "[2001:db8::1]:7000"
 */
export function hostPort(host: string, port: number): string {
  return isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
}

/** The port a server uses when none is given. */
function defaultPort(tls: boolean): number {
  return tls ? 6697 : 6667;
}

/** `a` then the channels of `b` that `a` lacks, ignoring case: "#Rust" and "#rust" are one. */
export function mergeChannels(a: readonly string[] = [], b: readonly string[] = []): string[] {
  const seen = new Set(a.map((c) => c.toLowerCase()));
  return [...a, ...b.filter((c) => !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase()))];
}

/**
 * A /connect channel starts with # or &. Unlike ANY_CHANTYPES (names.ts), not "+" or
 * "!": "+6697" is a TLS port.
 */
export function isConnectChannel(word: string): boolean {
  return /^[#&]./.test(word);
}

export function isIrcUrl(word: string): boolean {
  return /^ircs?:\/\//i.test(word);
}

/** What is wrong with a word that starts with "[" but does not hold an IPv6 address. */
function notBracketedIPv6(word: string): string {
  return `${word} is not an IPv6 address in brackets, such as [2001:db8::1]:6697.`;
}

/**
 * Control characters (C0, DEL, C1) and characters that draw as nothing: zero-width ones,
 * bidi controls, U+3164 HANGUL FILLER, and the tag characters that hide ASCII text
 * (Unicode's Default_Ignorable_Code_Point, which UTS #39 keeps out of identifiers). A web
 * page writes the link, so a name with one is a terminal escape such as "%1B]52;c;..." or
 * a look-alike of another name. An emoji with U+FE0F or a ZWJ is refused too: rare in a
 * channel name, and a link can name the channel without it.
 */
const NOT_IN_A_LINK = /[\p{Cc}\p{Default_Ignorable_Code_Point}]/u;

/** `text` with its %XX escapes decoded, or as it is if it has a stray "%". */
function decodeUrlPart(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * "ircs://alice@irc.libera.chat:6697/#libera,honk?key" -> its parts. A channel without
 * a prefix gets "#", as the draft says. The key after "?" is the first channel's, as in
 * "JOIN #libera,#honk key". An ircs URL without a port means 6697, as other clients
 * read it, not the draft's 994.
 */
function readUrl(word: string): ConnectTarget | string {
  const m = /^(ircs?):\/\/(?:([^@/]*)@)?([^/?#]*)\/?([^?]*)(?:\?(.*))?/i.exec(word);
  if (!m) return `No host in ${word}.`;
  // RFC 6874 writes a zone's "%" as "%25": "[fe80::1%25en0]".
  const split = splitHostPort(m[3]!.replaceAll("%25", "%"));
  if (typeof split === "string") return split;
  const { host, portText } = split;
  if (!host) return `No host in ${word}.`;
  const scheme = m[1]!.toLowerCase() === "ircs" ? { tls: true } : { plainIfNew: true as const };
  let port: number | undefined;
  if (portText) {
    port = readPort(portText)?.port;
    if (port === undefined) return `Invalid port: ${portText}`;
  }
  const nick = m[2]?.split(":")[0] || undefined;
  const channels: string[] = [];
  const parts = (m[4] ?? "").split(",");
  if (parts.some((p) => NOT_CHANNELS.has(p.toLowerCase()))) parts.length = 0;
  for (const raw of parts) {
    const name = decodeUrlPart(raw);
    if (!name || URL_FLAGS.has(name.toLowerCase())) continue;
    channels.push(isConnectChannel(name) ? name : `#${name}`);
  }
  const key = decodeUrlPart(m[5] ?? "");
  // Before a name becomes a buffer or a JOIN (see NOT_IN_A_LINK). The nick and host are
  // checked as decoded too, "al%20ex" as "al ex", but not an IPv6 host: its zone is
  // "%" and a name, such as "fe80::1%11".
  const checked = {
    channel: channels.join(""),
    key,
    nick: decodeUrlPart(nick ?? ""),
    host: isIPv6(host) ? host : decodeUrlPart(host),
  };
  for (const [part, text] of Object.entries(checked)) {
    if (NOT_IN_A_LINK.test(text)) return `The link's ${part} has a control or invisible character.`;
    // No IRC name has a space (RFC 2812): "#x%20y" would open a buffer that can never be
    // joined (#471).
    if (/\s/u.test(text)) return `The link's ${part} has a space.`;
  }
  // A "%2C" in a channel or key: JOIN would read two, and "#x,0" parts every channel.
  for (const [part, text] of Object.entries({ channel: channels.join(" "), key })) {
    if (text.includes(",")) return `The link's ${part} has a comma.`;
  }
  const keys = key && channels[0] ? { keys: { [channels[0]]: key } } : {};
  return { host, ...(port ? { port } : {}), ...scheme, ...(nick ? { nick } : {}), channels, ...keys };
}

/**
 * "host:6697", "host/6697" or "host/+6697" -> the host and the port text after it.
 * An IPv6 address has ":" in it, so a bare one is all host, and one with a port goes in
 * brackets, as in a URL:
 *
 *   "2001:db8::1"        -> host "2001:db8::1", no port
 *   "[2001:db8::1]:6697" -> host "2001:db8::1", port text "6697"
 *
 * A word in brackets that is not an IPv6 address returns what is wrong, as one sentence.
 */
function splitHostPort(word: string): { host: string; portText?: string } | string {
  if (isIPv6(word)) return { host: word };
  if (word.startsWith("[")) {
    const m = /^\[([^\]]*)\](?:[:/](.*))?$/.exec(word);
    if (!m || !isIPv6(m[1]!)) return notBracketedIPv6(word);
    return m[2] === undefined ? { host: m[1]! } : { host: m[1]!, portText: m[2] };
  }
  const cut = word.search(/[:/]/);
  return cut === -1 ? { host: word } : { host: word.slice(0, cut), portText: word.slice(cut + 1) };
}

/** Returns the target, or what is wrong as one sentence. */
export function parseConnectArgs(words: readonly string[]): ConnectTarget | string {
  let target: ConnectTarget | undefined;
  let flagTls: boolean | undefined;
  let fingerprint: string | undefined;
  const channels: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const lower = word.toLowerCase();
    if (TLS_ON.has(lower) || TLS_OFF.has(lower)) {
      flagTls = TLS_ON.has(lower);
    } else if (lower === "-fingerprint") {
      const value = words[++i];
      if (value === undefined) return "-fingerprint needs the server's SHA-256 fingerprint after it.";
      fingerprint = parseFingerprint(value);
      if (fingerprint === undefined) return `${value} is not ${FINGERPRINT_EXAMPLE}.`;
    } else if (word.startsWith("-")) {
      return `Unknown option ${word}.`;
    } else if (isConnectChannel(word)) {
      channels.push(word);
    } else if (!target) {
      if (isIrcUrl(word)) {
        const url = readUrl(word);
        if (typeof url === "string") return url;
        target = url;
        continue;
      }
      const split = splitHostPort(word);
      if (typeof split === "string") return split;
      const { host, portText } = split;
      if (!host || PORT_WORD.test(host)) return "Which server? Give its host first.";
      target = { host, channels: [] };
      if (portText !== undefined) {
        const port = readPort(portText);
        if (!port) return `Invalid port: ${portText}`;
        target = { ...target, ...port };
      }
    } else if (PORT_WORD.test(word)) {
      if (target.port !== undefined) return `Did not expect ${word}: the port is ${target.port}.`;
      const port = readPort(word);
      if (!port) return `Invalid port: ${word}`;
      target = { ...target, ...port };
    } else if (target.nick === undefined) {
      target = { ...target, nick: word };
    } else {
      return `Did not expect ${word}.`;
    }
  }
  if (!target) return "Which server? Give its host first.";
  const tls = flagTls ?? target.tls;
  if (fingerprint && !resolvePort({ ...target, tls }).tls) {
    return "-fingerprint needs TLS: leave out -notls, or give a TLS port such as +6697.";
  }
  return {
    ...target,
    ...(flagTls !== undefined ? { tls: flagTls } : {}),
    channels: mergeChannels(target.channels, channels),
    ...(fingerprint ? { fingerprint } : {}),
  };
}

/**
 * The port and TLS for a target: TLS unless told otherwise, as in HexChat, on 6697 when
 * no port is given. Port 6667 is plain text, as everyone means it; -notls alone is 6667,
 * and so is an "irc://" URL to a server honk does not know.
 */
export function resolvePort(target: Pick<ConnectTarget, "port" | "tls" | "plainIfNew">): { port: number; tls: boolean } {
  const tls = target.tls ?? (!target.plainIfNew && target.port !== 6667);
  return { port: target.port ?? defaultPort(tls), tls };
}
