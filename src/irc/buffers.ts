/**
 * The Buffer list of one server: find, open, rename, merge and close Buffers, and put
 * a Line in its place. Plain functions on a ServerState. They change `server.buffers`
 * and `server.bufferOrder` and return what they did. The caller moves the active
 * Buffer if it has to, and tells React (IrcManager.emit).
 *
 * A Buffer's name ignores case, the way this server compares names (its CASEMAPPING).
 * So `server.buffers` is keyed by the folded name (bufferKey), and the name as the
 * server and you spell it is BufferState.name:
 *
 *   buffers = { "#rust": { name: "#Rust", ... }, "dave": { name: "Dave", ... } }
 */

import { casemappingOf, sameNick, STATUS_BUFFER, viaServer } from "./names.ts";
import { nameKey } from "./protocol/casemapping.ts";
import { parsePrefix } from "./protocol/channels.ts";
import { DEFAULT_PREFIX } from "./protocol/isupport.ts";
import type { BufferKey, BufferKind, BufferName, BufferState, ChatMessage, MessageKind, NickEntry, ServerState } from "../types.ts";
import { messageTime } from "../clock.ts";
import type { LineTags } from "./ircLine.ts";

/** Messages kept per buffer from live traffic. */
export const MAX_MESSAGES = 500;
/** Hard cap once history (/history, CHATHISTORY playback) has grown a buffer past MAX_MESSAGES. */
export const MAX_MESSAGES_WITH_HISTORY = 5000;

export function createBuffer(name: BufferName, kind: BufferKind): BufferState {
  return {
    name,
    kind,
    messages: [],
    users: [],
    unread: 0,
    hasMention: false,
  };
}

/**
 * True if the buffer still shows as unread: a count, or the mention mark. It clears
 * when the buffer counts as read (see IrcManager.markedRead).
 */
export function hasBadge(buf: BufferState): boolean {
  return buf.unread > 0 || buf.hasMention;
}

/** Buffer order for the sidebar: *status, then channels, then DMs, each sorted by name. */
export function sortBufferOrder(server: ServerState, order: BufferKey[]): BufferKey[] {
  return order.sort((a, b) => {
    if (a === STATUS_BUFFER) return -1;
    if (b === STATUS_BUFFER) return 1;
    // Channels first; DMs and DCC chats after them, together.
    const rank = (key: BufferKey) => (server.buffers[key]?.kind === "channel" ? 0 : 1);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
}

/** The names of a server's Buffers of this kind, in sidebar order. */
function namesOf(server: ServerState, kind: BufferKind): string[] {
  return server.bufferOrder.flatMap((key) => {
    const buf = server.buffers[key];
    return buf?.kind === kind ? [buf.name] : [];
  });
}

/** The names of a server's DM Buffers, in sidebar order. */
export function dmNames(server: ServerState): string[] {
  return namesOf(server, "dm");
}

/** The names of a server's channel Buffers, in sidebar order. */
export function channelNames(server: ServerState): string[] {
  return namesOf(server, "channel");
}

/**
 * The key of the Buffer called `name`: the name folded with the server's casemapping,
 * as IRC nicks and channels ignore case. "#Rust" and "#rust" have the key "#rust".
 * The casemapping is ServerState.bufferCasemapping, which follows the server's once a
 * connection settles it.
 */
export function bufferKey(server: ServerState, name: string): BufferKey {
  return nameKey(name, server.bufferCasemapping) as BufferKey;
}

/**
 * A line's time and msgid as a ChatMessage holds them. makeMessage calls it for its `tags`.
 *
 *   lineFields({ time: 10:00, timeFromServer: false, serverTime: 2099-01-01, msgid: "m1" })
 *   -> { timestamp: 10:00, timeFromServer: false, serverTime: 2099-01-01, msgid: "m1" }
 */
function lineFields(t: LineTags): Pick<ChatMessage, "timestamp" | "timeFromServer" | "serverTime" | "msgid"> {
  return {
    ...messageTime(t),
    ...(t.msgid && { msgid: t.msgid }),
  };
}

let nextMsgId = 1;
/**
 * A new Line for the screen, with the next id. A Line from the server passes its
 * `tags` (time and msgid, see lineTags). Its time is now unless `tags` or `extra` gives one.
 *
 *   makeMessage("message", "hi", { from: "alice", tags: lineTags(line, "m1") })
 */
export function makeMessage(
  kind: MessageKind,
  text: string,
  extra?: Partial<Omit<ChatMessage, "id" | "timestamp" | "kind" | "text">> & {
    timestamp?: number;
    tags?: LineTags;
  },
): ChatMessage {
  const { tags, ...rest } = extra ?? {};
  const fromLine = tags && lineFields(tags);
  return {
    timeFromServer: false,
    ...rest,
    ...fromLine,
    id: String(nextMsgId++),
    timestamp: fromLine?.timestamp ?? rest.timestamp ?? Date.now(),
    kind,
    text,
  };
}

/** The Buffer of this server called `name`, ignoring case, if there is one. */
export function findBuffer(server: ServerState | undefined, name: string): BufferState | undefined {
  return server?.buffers[bufferKey(server, name)];
}

/**
 * The name of the Buffer at `key`, to send or show: "#Rust" for the key "#rust". A key
 * with no Buffer, as when the server is gone, gives the key itself, the only spelling
 * left. This is the one place a key is cast to a name.
 */
export function nameOfKey(server: ServerState | undefined, key: BufferKey): BufferName {
  return server?.buffers[key]?.name ?? (key as string);
}

/** True if this server has a Buffer called `name`, ignoring case. */
export function hasBuffer(server: ServerState, name: string): boolean {
  return Boolean(findBuffer(server, name));
}

/** Replaces Buffer `name` by `buf`. A new object, so React sees the change. */
export function putBuffer(server: ServerState, name: string, buf: BufferState): void {
  server.buffers = { ...server.buffers, [bufferKey(server, name)]: buf };
}

/** Adds a new Buffer and puts it in its place in the sidebar order. */
export function addBuffer(server: ServerState, buf: BufferState): void {
  const key = bufferKey(server, buf.name);
  server.buffers = { ...server.buffers, [key]: buf };
  server.bufferOrder = sortBufferOrder(server, [...server.bufferOrder, key]);
}

/**
 * Renames a buffer (a DM after a nick change). Does nothing if `to` already exists.
 * Returns the old and the new key if it renamed. A change of case only, "dave" to
 * "Dave", keeps the key: only the name changes.
 */
export function renameBuffer(
  server: ServerState,
  from: string,
  to: string,
): { from: BufferKey; to: BufferKey } | undefined {
  const key = bufferKey(server, from);
  const buf = server.buffers[key];
  if (!buf || buf.name === to) return undefined;
  // "*Status" from a bouncer matches "*status" ignoring case; the status buffer keeps its name.
  const toKey = bufferKey(server, to);
  if (key === STATUS_BUFFER || toKey === STATUS_BUFFER) return undefined;
  if (toKey === key) {
    putBuffer(server, key, { ...buf, name: to });
    return { from: key, to: key };
  }
  if (server.buffers[toKey]) return undefined;

  const { [key]: _, ...rest } = server.buffers;
  server.buffers = { ...rest, [toKey]: { ...buf, name: to } };
  server.bufferOrder = sortBufferOrder(
    server,
    server.bufferOrder.map((b) => (b === key ? toKey : b)),
  );
  return { from: key, to: toKey };
}

/**
 * Moves Buffer `from` into Buffer `into`, which already exists, and removes `from`: a
 * DM whose nick changed to that of another open DM, or a channel renamed to the name of
 * another open channel. The Lines of both go in time order. The rest, such as a
 * channel's topic and users, is the moved Buffer's, which is the live one. Returns both
 * keys if it merged.
 */
export function mergeBuffers(
  server: ServerState,
  from: string,
  into: string,
): { from: BufferKey; into: BufferKey } | undefined {
  const fromKey = bufferKey(server, from);
  const intoKey = bufferKey(server, into);
  const src = server.buffers[fromKey];
  const dst = server.buffers[intoKey];
  if (!src || !dst || fromKey === intoKey) return undefined;
  if (fromKey === STATUS_BUFFER || intoKey === STATUS_BUFFER) return undefined;

  const { [fromKey]: _, ...rest } = server.buffers;
  server.buffers = { ...rest, [intoKey]: merged(src, dst) };
  server.bufferOrder = server.bufferOrder.filter((b) => b !== fromKey);
  return { from: fromKey, into: intoKey };
}

/**
 * Buffer `src` moved into Buffer `dst`: the Lines of both in time order, and the rest
 * from `src`, the live one, but with the name of `dst`. See mergeBuffers.
 */
function merged(src: BufferState, dst: BufferState): BufferState {
  const limit = Math.max(
    src.messageLimit ?? MAX_MESSAGES,
    dst.messageLimit ?? MAX_MESSAGES,
  );
  // Array.prototype.sort is stable, so lines with the same time keep their order.
  const messages = [...src.messages, ...dst.messages].sort(
    (a, b) => a.timestamp - b.timestamp,
  );
  if (messages.length > limit) messages.splice(0, messages.length - limit);
  const unreadIds = new Set([src.firstUnreadId, dst.firstUnreadId]);
  const firstUnreadId = messages.find((m) => unreadIds.has(m.id))?.id;
  return {
    ...src,
    name: dst.name,
    messages,
    messageLimit: limit,
    unread: src.unread + dst.unread,
    hasMention: src.hasMention || dst.hasMention,
    firstUnreadId,
  };
}

/**
 * Keys the Buffers again with the server's casemapping, which becomes its
 * bufferCasemapping. Two Buffers whose names are one name now merge, the later one in
 * sidebar order into the earlier one, whose name it takes; its topic, users and flags
 * win, as nothing says which one is live. "#[x]" and "#{x}" are two channels under
 * ascii, one under rfc1459. Returns the keys that changed, old -> new, so what names a Buffer
 * by its key can follow.
 */
export function rekeyBuffers(server: ServerState): Map<BufferKey, BufferKey> {
  const moved = new Map<BufferKey, BufferKey>();
  if (server.bufferCasemapping === server.casemapping) return moved;
  server.bufferCasemapping = server.casemapping;
  const buffers: Record<BufferKey, BufferState> = {};
  const order: BufferKey[] = [];
  for (const key of server.bufferOrder) {
    const buf = server.buffers[key];
    if (!buf) continue;
    const to = bufferKey(server, buf.name);
    if (to !== key) moved.set(key, to);
    const earlier = buffers[to];
    if (earlier) {
      buffers[to] = merged(buf, earlier);
    } else {
      buffers[to] = buf;
      order.push(to);
    }
  }
  if (moved.size === 0) return moved;
  server.buffers = buffers;
  server.bufferOrder = sortBufferOrder(server, order);
  return moved;
}

/** True while the server is connected, or connecting: as the sidebar shows it. */
export function isOnline(server: ServerState): boolean {
  return server.status === "connected" || server.status === "connecting" || server.status === "reconnecting";
}

/**
 * True if a click on the server, like /connect with no argument, would connect it: it has
 * a host and is not trying to connect (disconnected, or stopped: honk gave up retrying).
 */
export function canConnect(server: ServerState): boolean {
  return !isOnline(server) && Boolean(server.config.host);
}

/** True if `name` is a channel you were kicked from, still open. See BufferState.kicked. */
export function isKicked(server: ServerState, name: string): boolean {
  return findBuffer(server, name)?.kicked === true;
}

/**
 * Whether one key or click may close `buf` (Alt+W, the sidebar's close mark, a middle
 * click): a channel or DM that is not `pinned`, or the *status of a server that is not
 * connected, so one stray press never drops every channel of a server, or a Buffer you
 * pinned. /close closes those too.
 */
export function canCloseSoftly(server: ServerState, buf: BufferState, pinned: boolean): boolean {
  if (buf.kind !== "status") return !pinned;
  return !isOnline(server);
}

/** The server's PREFIX as mode letters and their symbols: "(ov)@+" until it sends one. */
function prefixOf(server: ServerState): { modes: string; symbols: string } {
  return parsePrefix(server.modeSyntax?.prefix ?? DEFAULT_PREFIX);
}

/** The rank symbol of channel mode `mode` on this server: "o" -> "@". Undefined when it has none, as "h" on many servers. */
export function rankSymbol(server: ServerState, mode: string): string | undefined {
  const { modes, symbols } = prefixOf(server);
  const at = modes.indexOf(mode);
  return at === -1 ? undefined : symbols[at];
}

/**
 * What you may do to others in channel `name`, from your rank in its user list: "op"
 * for "@" (+o) or a rank above it, such as "~" or "&"; "halfop" for "%" (+h). Voice
 * ("+") or no rank: undefined.
 */
export function channelPower(server: ServerState, name: string): "op" | "halfop" | undefined {
  const me = channelMember(server, name, server.nick);
  const { modes, symbols } = prefixOf(server);
  const rank = me?.prefix ? symbols.indexOf(me.prefix) : -1;
  if (rank === -1) return undefined;
  /** True if your rank is `mode`'s or above it. */
  const atLeast = (mode: string) => {
    const i = modes.indexOf(mode);
    return i !== -1 && rank <= i;
  };
  return atLeast("o") ? "op" : atLeast("h") ? "halfop" : undefined;
}

/**
 * Your power over `nick` in channel `name`: channelPower, unless her highest rank is
 * above yours, or, for a halfop, the same as yours. An operator may act on another
 * operator, as servers allow; "@" over "~" is nothing.
 */
export function powerOver(server: ServerState, name: string, nick: string): "op" | "halfop" | undefined {
  const power = channelPower(server, name);
  if (!power) return undefined;
  const { symbols } = prefixOf(server);
  /** 0 for the highest rank; no rank is below them all. */
  const rankOf = (entry: NickEntry | undefined) => {
    const i = entry?.prefix ? symbols.indexOf(entry.prefix) : -1;
    return i === -1 ? symbols.length : i;
  };
  const mine = rankOf(channelMember(server, name, server.nick));
  const hers = rankOf(channelMember(server, name, nick));
  return (power === "op" ? hers >= mine : hers > mine) ? power : undefined;
}

/** The user list entry of `nick` in channel `name`, compared in the server's case. Undefined outside a channel. */
export function channelMember(server: ServerState, name: string, nick: string): NickEntry | undefined {
  const buf = findBuffer(server, name);
  if (buf?.kind !== "channel") return undefined;
  return buf.users.find((u) => sameNick(u.nick, nick, casemappingOf(server)));
}

/** Whether `buf` can be pinned: a channel or DM, never *status or a DCC chat. See src/irc/pins.ts. */
export function canPin(buf: BufferState): boolean {
  // A DCC chat lasts one connection: there would be nothing to pin at the next start.
  return viaServer(buf.kind);
}

/** Closes a Buffer. *status never closes. Returns the key if it closed one. */
export function removeBuffer(server: ServerState, name: string): BufferKey | undefined {
  const key = bufferKey(server, name);
  if (key === STATUS_BUFFER || !server.buffers[key]) return undefined;
  const { [key]: _, ...rest } = server.buffers;
  server.buffers = rest;
  server.bufferOrder = server.bufferOrder.filter((b) => b !== key);
  return key;
}

/**
 * `buf`'s Lines with `message` in its place, and the Buffer's new limit. Live lines go
 * at the end. History lines (CHATHISTORY playback, /history BEFORE) are inserted in
 * time order; the scan from the end replaces a full re-sort. Lines with the same time
 * keep the batch's order: a /history's Lines also go before the Line with id
 * `beforeLineId`, which is near the top.
 */
export function placeLine(
  buf: BufferState,
  message: ChatMessage,
  beforeLineId?: string,
): { messages: ChatMessage[]; messageLimit: number } {
  const messages = [...buf.messages];
  let at = messages.length;
  if (message.isHistory) {
    at = timeOrderIndex(messages, message.timestamp);
    const askedBefore =
      beforeLineId === undefined ? -1 : messages.findIndex((m) => m.id === beforeLineId);
    if (askedBefore >= 0) at = Math.min(at, askedBefore);
  }
  messages.splice(at, 0, message);
  // History lines go in front of older lines, so trimming the oldest would drop them
  // right away. Grow the buffer's limit for them instead.
  let limit = buf.messageLimit ?? MAX_MESSAGES;
  if (message.isHistory && messages.length > limit) {
    limit = Math.min(MAX_MESSAGES_WITH_HISTORY, messages.length);
  }
  if (messages.length > limit) messages.splice(0, messages.length - limit);
  return { messages, messageLimit: limit };
}

/**
 * Where a line with time `t` goes in `messages`, which are in time order: after every
 * line that is not newer. The scan starts at the end, where new lines usually go.
 */
function timeOrderIndex(messages: readonly ChatMessage[], t: number): number {
  let at = messages.length;
  while (at > 0 && messages[at - 1]!.timestamp > t) at--;
  return at;
}

/**
 * Moves your line `id`, whose time the Echo just set, to its place in time order among
 * other people's lines. It never passes another line of yours, because the server got
 * your lines in the order you sent them:
 *
 *   before: hi, one (t), two (t), between (t+3)      echoes say t+5
 *   after:  hi, between, one, two
 *
 * When the line moves, your line next to it on the side it left may now follow, so
 * that one is placed again too. Changes `messages`; returns true if a line moved.
 */
export function placeOwnLine(messages: ChatMessage[], id: string): boolean {
  const from = messages.findLastIndex((m) => m.id === id);
  if (from < 0) return false;
  const line = messages[from]!;
  const t = line.timestamp;
  // How far it may go: up to, not past, your next line on either side.
  let first = from;
  while (first > 0 && !messages[first - 1]!.isSelf) first--;
  let last = from;
  while (last < messages.length - 1 && !messages[last + 1]!.isSelf) last++;

  let at = from;
  while (at < last && messages[at + 1]!.timestamp <= t) at++;
  if (at === from) while (at > first && messages[at - 1]!.timestamp > t) at--;
  if (at === from) return false;
  messages.splice(from, 1);
  messages.splice(at, 0, line);

  const neighbor = at > from ? messages[first - 1] : messages[last + 1];
  if (neighbor?.timeFromServer) placeOwnLine(messages, neighbor.id);
  return true;
}

/**
 * The name of the Buffer that shows Line `id`: `name` if it does, or else the Buffer
 * that has it now. A DM follows the other person to a new nick, renamed or merged into
 * their other DM, so your line to "bob" can be in "bobby" by the time the server
 * confirms it.
 */
export function bufferWithLine(server: ServerState, name: string, id: string): string | undefined {
  // From the newest Line: a line you just sent is near the end.
  const has = (buf: BufferState | undefined) => buf?.messages.findLast((m) => m.id === id) !== undefined;
  const named = findBuffer(server, name);
  if (has(named)) return named!.name;
  return server.bufferOrder.map((key) => server.buffers[key]).find(has)?.name;
}

/** Replaces the Lines with these ids in Buffer `name` by `update(line)`. */
export function updateLines(
  server: ServerState,
  name: string,
  ids: ReadonlySet<string>,
  update: (m: ChatMessage) => ChatMessage,
): void {
  const buf = findBuffer(server, name);
  if (!buf) return;
  putBuffer(server, name, { ...buf, messages: buf.messages.map((m) => (ids.has(m.id) ? update(m) : m)) });
}

/** Moves your Line whose Echo set its time to its place among other Lines. See placeOwnLine. */
export function moveOwnLine(server: ServerState, name: string, id: string): void {
  const buf = findBuffer(server, name);
  if (!buf) return;
  const messages = [...buf.messages];
  if (placeOwnLine(messages, id)) putBuffer(server, name, { ...buf, messages });
}
