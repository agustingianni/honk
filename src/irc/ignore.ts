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

import { type Casemapping, isUserSender, nameKey } from "./names.ts";
import type { Known } from "./protocol/index.ts";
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
export const IGNORE_TYPES_TEXT = IGNORE_TYPES.join(", ");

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
export function ignoreEntryText(entry: IgnoreEntry): string {
  return [entry.mask, ...entry.types].join(" ");
}

/**
 * The three parts of a mask, with "*" for a part it leaves out:
 *
 *   "spambot"         -> ["spambot", "*", "*"]
 *   "*@1.2.3.4"       -> ["*", "*", "1.2.3.4"]
 *   "bob!~bob"        -> ["bob", "~bob", "*"]
 */
function maskParts(mask: string): [string, string, string] {
  const at = mask.indexOf("@");
  const left = at === -1 ? mask : mask.slice(0, at);
  const host = at === -1 ? "*" : mask.slice(at + 1);
  const bang = left.indexOf("!");
  if (bang !== -1) return [left.slice(0, bang), left.slice(bang + 1), host];
  // "user@host" names no nick; "bob" names no user or host.
  return at === -1 ? [left, "*", "*"] : ["*", left, host];
}

/** True if `pattern`, with "*" and "?", matches all of `value`. Both are folded already. */
function globMatches(pattern: string, value: string): boolean {
  const source = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${source}$`, "s").test(value);
}

/**
 * True if masks `a` and `b` name the same entry: /unignore removes it, and /ignore
 * replaces it. The server's casemapping decides: "Foo[" and "foo{" are one under rfc1459.
 */
export function sameMask(a: string, b: string, mapping: Casemapping): boolean {
  return nameKey(a, mapping) === nameKey(b, mapping);
}

/**
 * True if a line of `type` from `source` is hidden by one of `entries`. `source` is
 * "nick!user@host", or only "nick" for a line from the Log: then only a mask that
 * allows any user and host ("bob", "bob!*@*") matches it. A server ("irc.libera.chat")
 * is never ignored.
 *
 *   ["*!*@1.2.3.4 ctcp"], "bob!b@1.2.3.4", "ctcp" -> true
 *   ["*!*@1.2.3.4 ctcp"], "bob!b@1.2.3.4", "msgs" -> false
 *   ["Foo["], "foo{!f@h", "msgs" (rfc1459)          -> true
 */
export function isIgnored(
  entries: readonly IgnoreEntry[],
  source: string | undefined,
  type: IgnoreType,
  mapping: Casemapping,
): boolean {
  if (entries.length === 0 || !source) return false;
  const { name, user, host } = parseSource(source);
  if (!isUserSender(name)) return false;
  const fold = (s: string) => nameKey(s, mapping);
  const values = [fold(name), user === undefined ? undefined : fold(user), host === undefined ? undefined : fold(host)];
  return entries.some((entry) => {
    if (entry.types.length > 0 && !entry.types.includes(type)) return false;
    return maskParts(fold(entry.mask)).every((pattern, i) => {
      const value = values[i];
      // An unknown user or host matches only a part that allows anything.
      return value === undefined ? /^\*+$/.test(pattern) : globMatches(pattern, value);
    });
  });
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

/**
 * The type of a line as the ignore list sees it, or undefined for a line no entry hides
 * (a kick, a topic, a mode change):
 *
 *   PRIVMSG "hi", "\x01ACTION waves\x01" -> msgs     PRIVMSG "\x01VERSION\x01" -> ctcp
 *   NOTICE "hi" -> notices                          JOIN, PART, QUIT, NICK -> joins
 */
export function ignoreTypeOf(v: Known): IgnoreType | undefined {
  switch (v.type) {
    case "privmsg":
      return v.ctcp && v.ctcp.command !== "ACTION" ? "ctcp" : "msgs";
    case "notice":
      return v.ctcp ? "ctcp" : "notices";
    case "join":
    case "part":
    case "quit":
    case "nick":
      return "joins";
    default:
      return undefined;
  }
}

/** The type of a Line kept in the Log (see LogLine.kind), as ignoreTypeOf gives it. */
export function storedIgnoreType(kind: string): IgnoreType | undefined {
  switch (kind) {
    case "message":
    case "action":
      return "msgs";
    case "notice":
      return "notices";
    case "join":
    case "part":
    case "quit":
    case "nick":
      return "joins";
    default:
      return undefined;
  }
}

/** The mask of an entry as the config keeps it: "*!*@1.2.3.4 ctcp" -> "*!*@1.2.3.4". */
function maskOf(text: string): string {
  return text.trim().split(/\s+/)[0] ?? "";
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

/** The list without the entry for `mask`: withoutMask(["bob ctcp", "eve"], "BOB") -> ["eve"]. */
export function withoutMask(list: readonly string[], mask: string, mapping: Casemapping): string[] {
  return list.filter((text) => !sameMask(maskOf(text), mask, mapping));
}
