/**
 * The lists of masks a channel keeps: its bans (+b), ban exceptions (+e), invite
 * exceptions (+I) and quiets (+q). /banlist asks for one with a MODE that has the letter
 * and no mask, and the server answers with one numeric per entry, then an end numeric:
 *
 *   /banlist       -> MODE #honk +b
 *                  <- 367 goose #honk *!*@bad.host alice!a@host 1764590000
 *                  <- 368 goose #honk :End of channel ban list
 *                  -> "Bans on #honk:"
 *                     "*!*@bad.host, set by alice on 2025-12-01 12:53"
 *
 * The letters of exceptions and invite exceptions come from EXCEPTS and INVEX in 005. A
 * server has a list only when its letter is in the first group of CHANMODES (type A).
 */

import type { AskedKind } from "./askedReplies.ts";
import { unixDate } from "./eventText.ts";
import { parseSource } from "./protocol/message.ts";
import type { Isupport } from "./protocol/isupport.ts";

export type ModeListKind = Extract<AskedKind, "bans" | "excepts" | "invex" | "quiets">;

interface ModeListInfo {
  /** The letter /banlist takes, and the letter the server uses unless `token` names another. */
  letter: string;
  /** The 005 token that may name another letter. Without a value it means `letter`. */
  token?: "EXCEPTS" | "INVEX";
  /** The numerics of one entry and of the end. */
  entry: string;
  end: string;
  /** The entries repeat the letter before the mask: "728 goose #honk q mask ...". */
  repeatsLetter?: true;
  /** "Bans on #honk:", "No bans on #honk." */
  name: string;
  /** The command that removes an entry, if not "/mode -<letter>". */
  remove?: string;
}

export const MODE_LISTS: Readonly<Record<ModeListKind, ModeListInfo>> = {
  bans: { letter: "b", entry: "367", end: "368", name: "bans", remove: "/unban" },
  excepts: { letter: "e", token: "EXCEPTS", entry: "348", end: "349", name: "ban exceptions" },
  invex: { letter: "I", token: "INVEX", entry: "346", end: "347", name: "invite exceptions" },
  // Solanum and charybdis.
  quiets: { letter: "q", entry: "728", end: "729", repeatsLetter: true, name: "quiets" },
};

const KINDS = Object.keys(MODE_LISTS) as ModeListKind[];

/** Each list numeric, such as "367", -> its list, and whether it is the end. */
const REPLIES = new Map(
  KINDS.flatMap((kind) => [
    [MODE_LISTS[kind].entry, { kind, end: false }],
    [MODE_LISTS[kind].end, { kind, end: true }],
  ]),
);

/** The kind a typed /banlist letter names: "b" -> "bans". Case matters: "I" is not "i". */
export function modeListOfWord(word: string): ModeListKind | undefined {
  return KINDS.find((kind) => MODE_LISTS[kind].letter === word);
}

/** The mode letter of `kind` on this server, or undefined if it has no such list. */
export function modeListLetter(kind: ModeListKind, isupport: Isupport): string | undefined {
  const { letter, token } = MODE_LISTS[kind];
  const named = (token && isupport.get(token)) || letter;
  return isupport.listModes.includes(named) ? named : undefined;
}

/**
 * The lists a MODE asks for: list letters only, with or without "+", and no mask.
 * "MODE #honk b" and "MODE #honk +bI" ask for lists; "+b mask" sets a ban, and "+m" asks
 * for none.
 */
export function modeListsAsked(modes: readonly string[], isupport: Isupport): ModeListKind[] {
  const letters = modes.length === 1 ? /^\+?(\S+)$/.exec(modes[0] ?? "")?.[1] : undefined;
  const kinds = [...(letters ?? "")].map((letter) => KINDS.find((kind) => modeListLetter(kind, isupport) === letter));
  return kinds.every((kind) => kind !== undefined) ? kinds : [];
}

/** The list and the part of a list reply a numeric is, if it is one. */
export function modeListReply(code: string): { readonly kind: ModeListKind; readonly end: boolean } | undefined {
  return REPLIES.get(code);
}

/** One entry of a list: the mask, and who set it and when, if the server says. */
export interface ModeListEntry {
  mask: string;
  setBy?: string;
  setAt?: string;
}

/** The params of an entry numeric after your nick, then the channel -> the entry. */
export function parseModeListEntry(kind: ModeListKind, params: readonly string[]): ModeListEntry {
  const [mask = "", setBy, setAt] = params.slice(MODE_LISTS[kind].repeatsLetter ? 2 : 1);
  return { mask, setBy, setAt };
}

/**
 * The lines a whole list shows:
 *
 *   "Bans on #honk:"  "*!*@bad.host, set by alice on 2025-12-01 12:53"  "Remove one with /unban <mask>."
 *   "No bans on #honk."
 */
export function modeListLines(kind: ModeListKind, channel: string, isupport: Isupport, entries: readonly ModeListEntry[]): string[] {
  const { name, remove } = MODE_LISTS[kind];
  if (entries.length === 0) return [`No ${name} on ${channel}.`];
  const command = remove ?? `/mode -${modeListLetter(kind, isupport) ?? MODE_LISTS[kind].letter}`;
  return [`${name[0]!.toUpperCase()}${name.slice(1)} on ${channel}:`, ...entries.map(entryText), `Remove one with ${command} <mask>.`];
}

/** "*!*@bad.host, set by alice on 2025-12-01 12:53". The setter's nick only, without user and host. */
function entryText({ mask, setBy, setAt }: ModeListEntry): string {
  const nick = setBy === undefined ? undefined : parseSource(setBy).name;
  const date = setAt === undefined ? undefined : unixDate(setAt);
  const by = nick ? ` by ${nick}` : "";
  const when = date ? ` on ${date}` : "";
  return by || when ? `${mask}, set${by}${when}` : mask;
}
