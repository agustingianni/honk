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

import type { Isupport } from "./protocol/isupport.ts";
import { unixDate } from "./eventText.ts";

export type ModeListKind = "bans" | "excepts" | "invex" | "quiets";

interface ModeListInfo {
  /** The letter /banlist takes, and the letter the server uses unless 005 names another. */
  letter: string;
  /** The numerics of one entry and of the end. */
  entry: string;
  end: string;
  /** "Bans on #honk:", "No bans on #honk." */
  name: string;
}

export const MODE_LISTS: Readonly<Record<ModeListKind, ModeListInfo>> = {
  bans: { letter: "b", entry: "367", end: "368", name: "bans" },
  excepts: { letter: "e", entry: "348", end: "349", name: "ban exceptions" },
  invex: { letter: "I", entry: "346", end: "347", name: "invite exceptions" },
  // Solanum and charybdis. The reply has one more param, the letter: "728 goose #honk q mask ...".
  quiets: { letter: "q", entry: "728", end: "729", name: "quiets" },
};

const KINDS = Object.keys(MODE_LISTS) as ModeListKind[];

/** The kind a typed /banlist letter names: "b" -> "bans". Case matters: "I" is not "i". */
export function modeListOfWord(word: string): ModeListKind | undefined {
  return KINDS.find((kind) => MODE_LISTS[kind].letter === word);
}

/**
 * The mode letter of `kind` on this server, or undefined if it has no such list.
 * EXCEPTS and INVEX may name another letter; without a value they mean "e" and "I".
 */
export function modeListLetter(kind: ModeListKind, isupport: Isupport): string | undefined {
  const named = kind === "excepts" ? isupport.get("EXCEPTS") : kind === "invex" ? isupport.get("INVEX") : undefined;
  const letter = named || MODE_LISTS[kind].letter;
  const typeA = isupport.chanmodes.split(",")[0] ?? "";
  return typeA.includes(letter) ? letter : undefined;
}

/**
 * The list a MODE asks for, if it asks for one: one list letter, with or without "+",
 * and no mask. "MODE #honk b" and "MODE #honk +b" ask for the bans; "+b mask" sets one.
 */
export function modeListAsked(modes: readonly string[], isupport: Isupport): ModeListKind | undefined {
  if (modes.length !== 1) return undefined;
  const letter = /^\+?(\S)$/.exec(modes[0] ?? "")?.[1];
  return KINDS.find((kind) => letter !== undefined && modeListLetter(kind, isupport) === letter);
}

/** The list and the part of a list reply a numeric is, if it is one. */
export function modeListReply(code: string): { kind: ModeListKind; end: boolean } | undefined {
  for (const kind of KINDS) {
    if (MODE_LISTS[kind].entry === code) return { kind, end: false };
    if (MODE_LISTS[kind].end === code) return { kind, end: true };
  }
  return undefined;
}

/** One entry of a list: the mask, and who set it and when, if the server says. */
export interface ModeListEntry {
  mask: string;
  setBy?: string;
  setAt?: string;
}

/** The params of an entry numeric after your nick -> the channel and the entry. */
export function parseModeListEntry(kind: ModeListKind, args: readonly string[]): { channel: string; entry: ModeListEntry } {
  // "#honk q mask setter time": the quiet list repeats its letter.
  const [channel = "", ...rest] = args;
  const [mask = "", setBy, setAt] = kind === "quiets" ? rest.slice(1) : rest;
  return { channel, entry: { mask, setBy, setAt } };
}

/**
 * The lines a whole list shows:
 *
 *   "Bans on #honk:"  "*!*@bad.host, set by alice on 2025-12-01 12:53"  "Remove one with /unban <mask>."
 *   "No bans on #honk."
 */
export function modeListLines(kind: ModeListKind, channel: string, letter: string, entries: readonly ModeListEntry[]): string[] {
  const { name } = MODE_LISTS[kind];
  if (entries.length === 0) return [`No ${name} on ${channel}.`];
  const remove = kind === "bans" ? "/unban <mask>" : `/mode -${letter} <mask>`;
  return [
    `${name[0]!.toUpperCase()}${name.slice(1)} on ${channel}:`,
    ...entries.map(entryText),
    `Remove one with ${remove}.`,
  ];
}

/** "*!*@bad.host, set by alice on 2025-12-01 12:53". The setter's nick only, without user and host. */
function entryText({ mask, setBy, setAt }: ModeListEntry): string {
  const nick = setBy?.split("!")[0];
  const date = setAt === undefined ? undefined : unixDate(setAt);
  const by = nick ? ` by ${nick}` : "";
  const when = date ? ` on ${date}` : "";
  return by || when ? `${mask}, set${by}${when}` : mask;
}

/**
 * The entries of the lists that are still coming, by kind and channel (its nameKey).
 * The end numeric takes them all.
 */
export class ModeListEntries {
  private readonly lists = new Map<string, ModeListEntry[]>();

  add(kind: ModeListKind, channel: string, entry: ModeListEntry): void {
    const key = `${kind} ${channel}`;
    const list = this.lists.get(key);
    if (list) list.push(entry);
    else this.lists.set(key, [entry]);
  }

  /** The entries of a list that ended, and forgets them. */
  take(kind: ModeListKind, channel: string): ModeListEntry[] {
    const key = `${kind} ${channel}`;
    const list = this.lists.get(key) ?? [];
    this.lists.delete(key);
    return list;
  }

  clear(): void {
    this.lists.clear();
  }
}
