import { stripIrcFormatting } from "../notify.ts";
import type { BufferKind } from "../types.ts";

export const STATUS_BUFFER = "*status";

/** The sender of a message whose source has no name. */
export const UNKNOWN_SENDER = "unknown";

/**
 * True when a message's sender is a person you could message. A server name
 * (irc.example.net) has a dot, and a nick cannot (RFC 2812).
 */
export function isUserSender(from: string): boolean {
  return from !== "" && from !== UNKNOWN_SENDER && !from.includes(".");
}

/** One character that a nick can hold (RFC 2812, with digits and "-" anywhere). */
export const NICK_CHAR = /[\w[\]\\`^{}|-]/;

/** The channel types of a server that sends no CHANTYPES in 005 (RFC 2812). */
export const DEFAULT_CHANTYPES = "#&";

/**
 * Every channel type IRC defines, for code with no server to ask: a config file, a
 * link, the arguments of /connect.
 */
export const ANY_CHANTYPES = "#&+!";

/**
 * True when `name` is a channel on a server with these CHANTYPES (see
 * Isupport.chantypes). On a server with CHANTYPES=#, "+bob" is a nick:
 *
 *   isChannelName("#rust", "#&")  -> true
 *   isChannelName("+bob", "#")    -> false
 *   isChannelName("+bob", "#&+!") -> true
 */
export function isChannelName(name: string, chantypes: string): boolean {
  return name !== "" && chantypes.includes(name[0]!);
}

/**
 * True when `name` is one channel, not a list such as "#a,#b", for a command that
 * takes one channel (TOPIC, NAMES with one reply):
 *
 *   isOneChannel("#rust", "#&")  -> true
 *   isOneChannel("#a,#b", "#&")  -> false
 */
export function isOneChannel(name: string, chantypes: string): boolean {
  return isChannelName(name, chantypes) && !name.includes(",");
}

/** The server's CHANTYPES, or the default when there is no server. */
export function chantypesOf(server?: { chantypes: string }): string {
  return server?.chantypes ?? DEFAULT_CHANTYPES;
}

/**
 * True for a Buffer whose lines go through the server: a channel or DM. The server can
 * send its history and read marker, and the Log keeps it. Not *status or a DCC chat.
 */
export function viaServer(kind: BufferKind): boolean {
  return kind === "channel" || kind === "dm";
}

/** True for a Buffer with one other person, where every line is for you: a DM or a DCC chat. */
export function isPersonal(kind: BufferKind): boolean {
  return kind === "dm" || kind === "dcc";
}

/** A nick can't start with "=", so "=bob" is only ever a DCC chat (see IrcManager.openDccChat). */
export function isDccName(name: string): boolean {
  return name.startsWith("=");
}

export function bufferKindFor(name: string, chantypes: string): BufferKind {
  if (name === STATUS_BUFFER) return "status";
  if (isDccName(name)) return "dcc";
  return isChannelName(name, chantypes) ? "channel" : "dm";
}

/**
 * How a server decides which nick and channel names are the same, from CASEMAPPING
 * in ISUPPORT (005). The first three fold a run of uppercase bytes onto the bytes 32
 * above:
 *
 *   ascii           A-Z         -> a-z
 *   rfc1459-strict  A-Z [ \ ]   -> a-z { | }
 *   rfc1459         A-Z [ \ ] ^ -> a-z { | } ~
 *
 * RFC 2812 words it as if ~ were the uppercase one, but servers fold ^ to ~. Both
 * make the same names equal; only the key differs, and keys are stored (ADR 0002).
 *
 * rfc8265 is PRECIS (Ergo sends it, or rfc7613 in older versions). It folds Unicode
 * names, so "Ärger" and "ärger" are one nick.
 */
export const CASEMAPPINGS = ["ascii", "rfc1459", "rfc1459-strict", "rfc8265"] as const;
export type Casemapping = (typeof CASEMAPPINGS)[number];

/** The mapping of a server that sends no CASEMAPPING, as the spec says. */
export const DEFAULT_CASEMAPPING: Casemapping = "rfc1459";

/** The mapping a CASEMAPPING value from ISUPPORT names. Undefined: the server sent none. */
export function parseCasemapping(value: string | undefined): Casemapping {
  if (!value) return DEFAULT_CASEMAPPING;
  switch (value.toLowerCase()) {
    case "ascii":
      return "ascii";
    case "rfc1459":
      return "rfc1459";
    // strict-rfc1459 is the older spelling, still sent by some servers.
    case "rfc1459-strict":
    case "strict-rfc1459":
      return "rfc1459-strict";
    case "rfc8265":
    case "rfc7613":
      return "rfc8265";
    default:
      // An unknown mapping. Every mapping folds A-Z, so ascii folds only what the
      // server surely folds. honk may then show one name as two Buffers, but it never
      // puts two of the server's names in one.
      return "ascii";
  }
}

/**
 * Adds 32 to every byte from A (0x41) to `last`, the way servers fold. Returns `name`
 * itself when it has no such byte, which is the common case, so no new string is made.
 */
function foldBytes(name: string, last: number): string {
  let i = 0;
  while (i < name.length) {
    const c = name.charCodeAt(i);
    if (c >= 0x41 && c <= last) break;
    i++;
  }
  if (i === name.length) return name;
  let out = name.slice(0, i);
  for (; i < name.length; i++) {
    const c = name.charCodeAt(i);
    out += String.fromCharCode(c >= 0x41 && c <= last ? c + 32 : c);
  }
  return out;
}

/** How each mapping folds a name. See Casemapping. */
const FOLD: Record<Casemapping, (name: string) => string> = {
  ascii: (name) => foldBytes(name, 0x5a), // Z
  "rfc1459-strict": (name) => foldBytes(name, 0x5d), // ]
  rfc1459: (name) => foldBytes(name, 0x5e), // ^
  // Close to PRECIS, not exactly it. PRECIS maps full-width forms, lowercases, and
  // normalizes with NFC. NFKC also maps full-width forms; most other characters it
  // changes are ones a PRECIS name may not hold.
  rfc8265: (name) => name.normalize("NFKC").toLowerCase(),
};

/**
 * A nick or channel name folded with the server's casemapping, for use as a map key.
 *
 *   nameKey("#FOO[", "rfc1459") -> "#foo{"
 *   nameKey("#FOO[", "ascii")   -> "#foo["
 */
export function nameKey(name: string, mapping: Casemapping): string {
  return FOLD[mapping](name);
}

/** The server's casemapping, or the default when there is no server. */
export function casemappingOf(server?: { casemapping: Casemapping }): Casemapping {
  return server?.casemapping ?? DEFAULT_CASEMAPPING;
}

/** True when the server sees two nicks (or channel names) as one. See nameKey. */
export function sameNick(
  a: string | undefined,
  b: string | undefined,
  mapping: Casemapping,
): boolean {
  return a !== undefined && b !== undefined && nameKey(a, mapping) === nameKey(b, mapping);
}

/** Strips `!user` if a bouncer/server omits `@host` (e.g. `goose!goose` -> `goose`). */
export function normalizeNick(name?: string): string {
  if (!name) return "";
  const bang = name.indexOf("!");
  return bang === -1 ? name : name.slice(0, bang);
}

/**
 * True if `text` contains `nick` as a whole word, touching no nick character on either
 * side. `\b` fails for nicks like `goose[m]`. Both are folded with the server's
 * casemapping first, so on rfc1459 "GOOSE{M}: hi" names goose[m].
 *
 * The check runs on the raw text and on the text without formatting codes, and either
 * match counts:
 *
 *   "\x0304goose\x03: hi"  raw fails (the color digit 4 touches the nick), stripped matches
 *   "x\x02goose\x02: hi"   stripped fails ("xgoose"), raw matches (\x02 is no nick character)
 */
export function mentionsNick(text: string, nick: string, mapping: Casemapping): boolean {
  if (!nick) return false;
  const escaped = escapeRegExp(nameKey(nick, mapping));
  const word = new RegExp(`(?<!${NICK_CHAR.source})${escaped}(?!${NICK_CHAR.source})`);
  if (word.test(nameKey(text, mapping))) return true;
  const plain = stripIrcFormatting(text);
  return plain !== text && word.test(nameKey(plain, mapping));
}

/** `text` with each character that means something in a RegExp escaped, so it matches as it is. */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A letter, digit or "_" in any script: what a highlight word must not touch. */
const WORD_CHAR = "[\\p{L}\\p{N}_]";

/**
 * True if `text` contains one of your highlight words (#362) as a whole word, in any
 * case. Unlike a nick, a word ends at any character that is not a letter, digit or
 * "_", so brackets and "-" next to it do not hide it. A word may hold spaces, and
 * characters such as "+" and "." match as they are. As in mentionsNick, the text with
 * its formatting codes stripped counts too.
 *
 *   mentionsHighlight("Deploy failed on web1", ["deploy failed"]) -> true
 *   mentionsHighlight("try [Honk] or c++.", ["honk"])            -> true
 *   mentionsHighlight("I like c++.", ["c++"])                    -> true
 *   mentionsHighlight("honking geese", ["honk"])                 -> false
 */
export function mentionsHighlight(text: string, words: readonly string[]): boolean {
  if (words.length === 0) return false;
  const any = words.map((w) => escapeRegExp(w.toLowerCase())).join("|");
  const word = new RegExp(`(?<!${WORD_CHAR})(?:${any})(?!${WORD_CHAR})`, "u");
  if (word.test(text.toLowerCase())) return true;
  const plain = stripIrcFormatting(text);
  return plain !== text && word.test(plain.toLowerCase());
}

/**
 * A target that sends a message to some members of a channel only: one or more
 * STATUSMSG characters, then the channel. Undefined for any other target.
 *
 *   statusTarget("@#honk", "@+", "#&")    -> { prefix: "@", channel: "#honk" }
 *   statusTarget("+#honk", "@+", "#&")    -> { prefix: "+", channel: "#honk" }
 *   statusTarget("#honk", "@+", "#&")     -> undefined
 *   statusTarget("+honk", "@+", "#&+!")   -> undefined (the channel "+honk")
 */
export function statusTarget(
  target: string,
  statusmsg: string,
  chantypes: string,
): { prefix: string; channel: string } | undefined {
  let i = 0;
  while (i < target.length && statusmsg.includes(target[i]!)) i++;
  const channel = target.slice(i);
  return i > 0 && isChannelName(channel, chantypes) ? { prefix: target.slice(0, i), channel } : undefined;
}

/**
 * A chat line to `target`, as honk shows it: one from someone else to some members of
 * a channel only goes to the channel, with the prefix before its text. Your own stays
 * in the buffer "@#honk", where the Outbox shows what you send there, live and from
 * History alike. Other lines stay as they are.
 *
 *   ("@#honk", "kick the spammer", false) -> { target: "#honk", text: "[@] kick the spammer" }
 *   ("@#honk", "kick the spammer", true)  -> { target: "@#honk", text: "kick the spammer" }
 */
export function statusLine(
  target: string,
  text: string,
  isSelf: boolean,
  statusmsg: string,
  chantypes: string,
): { target: string; text: string } {
  const st = isSelf ? undefined : statusTarget(target, statusmsg, chantypes);
  return st ? { target: st.channel, text: `[${st.prefix}] ${text}` } : { target, text };
}

/**
 * The buffer a chat line belongs to, and its text as shown: the channel (see
 * statusLine for "@#honk"), or for a DM the other person.
 */
export function routeLine(
  rawTarget: string,
  text: string,
  from: string,
  isSelf: boolean,
  statusmsg: string,
  chantypes: string,
): { target: string; text: string } {
  const line = statusLine(rawTarget, text, isSelf, statusmsg, chantypes);
  return isChannelName(line.target, chantypes) || isSelf ? line : { target: from, text };
}
