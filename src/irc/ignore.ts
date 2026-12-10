/**
 * The ignore list of a server (#361): whose lines honk hides. An entry is a nick or a
 * nick!user@host mask, with "*" and "?", and the types of line it hides. No type
 * means all of them. The config keeps each entry as one string:
 *
 *   "ignore": ["spambot", "*!*@1.2.3.4 ctcp"]
 *
 *   spambot            -> every line of spambot: messages, notices, CTCP, joins, invites
 *   *!*@1.2.3.4 ctcp   -> only the CTCP queries and replies from that host
 *
 * Names match the way the server folds them (CASEMAPPING): under rfc1459 the mask
 * "Foo[" matches the nick "foo{". The Log still keeps ignored lines; only the screen
 * leaves them out.
 */

import { escapeRegExp, isUserSender, sameNick } from "./names.ts";
import { type Casemapping, nameKey } from "./protocol/casemapping.ts";
import { parseSource } from "./protocol/message.ts";

/**
 * The types of line an entry can hide:
 *
 *   msgs     PRIVMSG and /me actions
 *   notices  NOTICE
 *   ctcp     CTCP queries (VERSION, PING...) and their replies; honk does not answer them
 *   joins    join, part, quit and nick changes
 *   invites  INVITE
 */
export const IGNORE_TYPES = ["msgs", "notices", "ctcp", "joins", "invites"] as const;
export type IgnoreType = (typeof IGNORE_TYPES)[number];

export interface IgnoreEntry {
  /** As typed: "spambot", "*!*@1.2.3.4". */
  mask: string;
  /** Empty: every type. */
  types: IgnoreType[];
}

/** "msgs, notices, ctcp, joins, invites", for a message about a wrong type. */
const IGNORE_TYPES_TEXT = IGNORE_TYPES.join(", ");

/**
 * Reads one entry, as the config and /ignore write it: the mask, then its types. A
 * string says what is wrong.
 *
 *   parseIgnoreEntry("*!*@1.2.3.4 ctcp")  -> { mask: "*!*@1.2.3.4", types: ["ctcp"] }
 *   parseIgnoreEntry("bob shouts")        -> 'Unknown type "shouts". The types are: msgs, ...'
 */
export function parseIgnoreEntry(text: string): IgnoreEntry | string {
  const [mask, ...words] = text.trim().split(/\s+/);
  if (!mask) return "An entry needs a nick or a mask.";
  const types: IgnoreType[] = [];
  for (const word of words) {
    const type = IGNORE_TYPES.find((t) => t === word.toLowerCase());
    if (!type) return `Unknown type "${word}". The types are: ${IGNORE_TYPES_TEXT}.`;
    if (!types.includes(type)) types.push(type);
  }
  return { mask, types };
}

/** The entry as the config keeps it: ignoreEntryText({ mask: "bob", types: ["ctcp"] }) -> "bob ctcp". */
function ignoreEntryText(entry: IgnoreEntry): string {
  return [entry.mask, ...entry.types].join(" ");
}

/**
 * The three parts of a mask, with "*" for a part it leaves out:
 *
 *   "spambot"         -> ["spambot", "*", "*"]
 *   "*@1.2.3.4"       -> ["*", "*", "1.2.3.4"]
 *   "bob!~bob"        -> ["bob", "~bob", "*"]
 */
export function maskParts(mask: string): [string, string, string] {
  const at = mask.indexOf("@");
  const left = at === -1 ? mask : mask.slice(0, at);
  const host = at === -1 ? "*" : mask.slice(at + 1);
  const bang = left.indexOf("!");
  if (bang !== -1) return [left.slice(0, bang), left.slice(bang + 1), host];
  // "user@host" names no nick; "bob" names no user or host.
  return at === -1 ? [left, "*", "*"] : ["*", left, host];
}

/**
 * A part of a mask as a RegExp on folded text, or undefined for a part that allows
 * anything ("*", "**"). "*" and "?" are wildcards; every other character is itself.
 */
function partPattern(part: string): RegExp | undefined {
  if (/^\*+$/.test(part)) return undefined;
  const source = part
    .split(/([*?])/)
    .map((p) => (p === "*" ? ".*" : p === "?" ? "." : escapeRegExp(p)))
    .join("");
  return new RegExp(`^${source}$`, "s");
}

/** An entry made ready to match many lines: its mask parts, folded and compiled once. See compileIgnoreList. */
export interface IgnoreMatcher {
  /** Empty: every type. */
  types: readonly IgnoreType[];
  /** Nick, user and host; undefined allows anything, also a user or host honk does not know. */
  parts: readonly [RegExp | undefined, RegExp | undefined, RegExp | undefined];
}

/**
 * The config's list of entries, folded with the server's casemapping and compiled, so
 * that isIgnored does no parsing for each line. Throws as parseIgnoreList does.
 */
export function compileIgnoreList(list: readonly string[], mapping: Casemapping): IgnoreMatcher[] {
  return parseIgnoreList(list).map(({ mask, types }) => {
    const [nick, user, host] = maskParts(nameKey(mask, mapping));
    return { types, parts: [partPattern(nick), partPattern(user), partPattern(host)] };
  });
}

/**
 * True if a line of `type` from `source` is hidden by one of `matchers`. `source` is
 * "nick!user@host", or only "nick" for a line from the Log: then only a mask that
 * allows any user and host ("bob", "bob!*@*") matches it. A server ("irc.libera.chat")
 * is never ignored.
 *
 *   ["*!*@1.2.3.4 ctcp"], "bob!b@1.2.3.4", "ctcp" -> true
 *   ["*!*@1.2.3.4 ctcp"], "bob!b@1.2.3.4", "msgs" -> false
 *   ["Foo["], "foo{!f@h", "msgs" (rfc1459)          -> true
 */
export function isIgnored(
  matchers: readonly IgnoreMatcher[],
  source: string | undefined,
  type: IgnoreType | undefined,
  mapping: Casemapping,
): boolean {
  if (matchers.length === 0 || !source || !type) return false;
  const { name, user, host } = parseSource(source);
  if (!isUserSender(name)) return false;
  const values = [name, user, host].map((v) => (v === undefined ? undefined : nameKey(v, mapping)));
  return matchers.some(
    (m) =>
      (m.types.length === 0 || m.types.includes(type)) &&
      // An unknown user or host matches only a part that allows anything.
      m.parts.every((pattern, i) => !pattern || (values[i] !== undefined && pattern.test(values[i]))),
  );
}

/**
 * The entries in the config's list of strings. Throws the first wrong one's reason, so
 * the config loader can name it.
 */
export function parseIgnoreList(list: readonly string[]): IgnoreEntry[] {
  return list.map((text) => {
    const entry = parseIgnoreEntry(text);
    if (typeof entry === "string") throw new Error(`"${text}": ${entry}`);
    return entry;
  });
}

/**
 * The full mask for SILENCE: the server wants nick!user@host.
 *
 *   silenceMask("spambot")    -> "spambot!*@*"
 *   silenceMask("*@1.2.3.4")  -> "*!*@1.2.3.4"
 */
export function silenceMask(mask: string): string {
  const [nick, user, host] = maskParts(mask);
  return `${nick}!${user}@${host}`;
}

/** The type of each kind of line: a PRIVMSG or NOTICE as the protocol reads it, a Log row's kind (LogLine.kind). */
const KIND_TYPES: Readonly<Record<string, IgnoreType>> = {
  privmsg: "msgs",
  message: "msgs",
  // A TAGMSG, such as a typing notice, is part of what someone writes.
  tagmsg: "msgs",
  action: "msgs",
  notice: "notices",
  join: "joins",
  part: "joins",
  quit: "joins",
  nick: "joins",
};

/**
 * The type of a line as the ignore list sees it, or undefined for a line no entry hides
 * (a kick, a topic, a mode change). Takes a protocol line's type or a Log row's kind,
 * and the line's CTCP, if any:
 *
 *   privmsg "hi", or "\x01ACTION waves\x01" -> msgs     privmsg "\x01VERSION\x01" -> ctcp
 *   notice "hi" -> notices                             join, part, quit, nick -> joins
 */
export function ignoreTypeOf(kind: string, ctcp?: { command: string }): IgnoreType | undefined {
  if (ctcp && (kind === "notice" || ctcp.command !== "ACTION")) return "ctcp";
  return KIND_TYPES[kind];
}

/** The mask of an entry as the config keeps it: "*!*@1.2.3.4 ctcp" -> "*!*@1.2.3.4". */
function maskOf(text: string): string {
  const entry = parseIgnoreEntry(text);
  return typeof entry === "string" ? text : entry.mask;
}

/**
 * The list with `entry` at its end, in place of an entry with the same mask, so a new
 * /ignore of a mask changes its types:
 *
 *   withEntry(["bob ctcp"], { mask: "Bob", types: [] }) -> ["Bob"]
 */
export function withEntry(list: readonly string[], entry: IgnoreEntry, mapping: Casemapping): string[] {
  return [...withoutMask(list, entry.mask, mapping), ignoreEntryText(entry)];
}

/** True if the list has an entry for `mask`, which /unignore can remove: hasMask(["bob ctcp"], "BOB") -> true. */
export function hasMask(list: readonly string[], mask: string, mapping: Casemapping): boolean {
  return list.some((text) => sameNick(maskOf(text), mask, mapping));
}

/** The list without the entry for `mask`: withoutMask(["bob ctcp", "eve"], "BOB") -> ["eve"]. */
export function withoutMask(list: readonly string[], mask: string, mapping: Casemapping): string[] {
  return list.filter((text) => !sameNick(maskOf(text), mask, mapping));
}
