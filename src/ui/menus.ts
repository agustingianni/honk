/**
 * The rows of the omnibox's menus: what a right-click on a nick (#27), a sidebar row or a
 * channel name in a message (#497) offers. The > list builds its rows for the buffer on
 * screen and for each server from the same functions, with the group in front of each
 * label: "Clear Buffer" in a menu is "Chat: Clear Buffer" there.
 */
import { keyName } from "../keys.ts";
import { theme } from "../theme.ts";
import { bufferKey, canPin, channelMember, isOnline, powerOver, rankSymbol } from "../irc/buffers.ts";
import { hasMask } from "../irc/ignore.ts";
import { STATUS_BUFFER, sameNick, viaServer } from "../irc/names.ts";
import { isPinned } from "../irc/pins.ts";
import { ranksOf } from "../irc/userList.ts";
import type { ActiveBuffer, ServerState } from "../types.ts";
import { bufferDisplayName } from "./display.ts";
import type { OmniboxItem } from "./Omnibox.tsx";

/** What a right-click opened the omnibox on. */
export type ContextMenu =
  | ({ kind: "nick" } & NickMenu)
  /** A sidebar row: a channel, a DM, or a server's row (its *status). */
  | { kind: "buffer"; serverId: string; buffer: string }
  /** A channel name in a message on `serverId`, which you may not be in. */
  | { kind: "channel"; serverId: string; channel: string };

/** A row of a menu, and the group the > list shows before its label. */
export type MenuRow = OmniboxItem & { group: "Channel" | "User" | "Sidebar" | "Chat" | "Server" };

/** What the nick rows do, and whether DCC is on. */
interface NickContext {
  onOpenDm: (serverId: string, nick: string) => void;
  /** Runs a slash command on a server, as if typed in its `buffer` (its *status when left out). */
  onRunCommandOn: (serverId: string, command: string, buffer?: string) => void;
  /** Searches the Log with this text typed, such as "from:alice on:lab". Undefined when the Log is off. */
  onSearch?: (text: string) => void;
  /** Types this command in the omnibox, for the rest of it: "/dcc send alice ". */
  onFill: (text: string) => void;
  /** "dcc": { "enabled": true }: offer to send a file. */
  dcc: boolean;
}

/** What every menu's rows do. */
export interface MenuContext extends NickContext {
  /** The Pinned buffers, to offer Pin or Unpin. */
  pins: readonly ActiveBuffer[];
  onSetPinned: (serverId: string, buffer: string, pinned: boolean) => void;
  /** Opens the server's Channel list. */
  onListChannels: (serverId: string) => void;
  /** Opens the "#" list to join a channel, with this server's "+ Join" rows first. */
  onJoinOn: (serverId: string) => void;
}

/**
 * The rows of a menu, by what was right-clicked. A channel name in a message gets the
 * rows of its sidebar row when you are in it on that server, else Join it.
 */
export function menuActions(menu: ContextMenu, servers: readonly ServerState[], ctx: MenuContext): MenuRow[] {
  const server = servers.find((s) => s.id === menu.serverId);
  if (!server) return [];
  if (menu.kind === "nick") return nickActions(menu, server, ctx).map((row) => ({ ...row, group: "User" }));
  if (menu.kind === "channel") {
    // As a left-click decides (IrcManager.openChannel): a channel buffer on this server.
    const key = bufferKey(server, menu.channel);
    if (server.buffers[key]?.kind !== "channel") return joinActions(menu.channel, server, servers, ctx);
    return bufferActions(server, key, ctx);
  }
  if (menu.buffer !== STATUS_BUFFER) return bufferActions(server, menu.buffer, ctx);
  const rows = serverActions(server, ctx);
  // Join a Channel..., after List Channels: only the server's own menu has it.
  const list = rows.findIndex((r) => r.id.startsWith("cmd-list-"));
  if (list !== -1) {
    rows.splice(list + 1, 0, {
      id: `cmd-join-on-${server.id}`,
      group: "Channel",
      label: "Join a Channel...",
      detail: server.name,
      keepOpen: true,
      onSelect: () => ctx.onJoinOn(server.id),
    });
  }
  return [...rows, ...bufferActions(server, STATUS_BUFFER, ctx)];
}

/** What the menu is for, as its placeholder names it: "alice", "#go", "@alice", or a server's name for its row. */
export function menuTitle(menu: ContextMenu, servers: readonly ServerState[]): string {
  if (menu.kind === "nick") return menu.nick;
  if (menu.kind === "channel") return menu.channel;
  const server = servers.find((s) => s.id === menu.serverId);
  if (menu.buffer === STATUS_BUFFER) return server?.name ?? menu.serverId;
  const buf = server?.buffers[menu.buffer];
  return buf ? bufferDisplayName(buf) : menu.buffer;
}

/**
 * A channel you are not in, named in a message on `clicked`: Join it on each connected
 * server that is not in it, `clicked` first, as the "+ Join" rows of the "#" list. Then
 * Search the log for it, which finds it if you were ever there.
 */
function joinActions(channel: string, clicked: ServerState, servers: readonly ServerState[], ctx: MenuContext): MenuRow[] {
  const rows: MenuRow[] = [];
  for (const s of [clicked, ...servers.filter((x) => x !== clicked)]) {
    if (s.status !== "connected" || s.buffers[bufferKey(s, channel)]) continue;
    rows.push({
      id: `join-${s.id}:${channel}`,
      group: "Channel",
      label: `Join ${channel}`,
      labelColor: theme.green,
      detail: s.name,
      onSelect: () => ctx.onRunCommandOn(s.id, `/join ${channel}`),
    });
  }
  const { onSearch } = ctx;
  if (onSearch) {
    rows.push({ id: "cmd-search-here", group: "Chat", label: `Search ${channel}`, detail: "the log", keepOpen: true, onSelect: () => onSearch(`in:${channel}`) });
  }
  return rows;
}

/**
 * The rows for one buffer of `server`, each acting on it, not on the buffer on screen:
 *
 *   #go       -> Set Topic... (or Rejoin #go), Ban List, Close #go, Pin #go,
 *                Load Older Messages, Search #go, Clear Buffer
 *   alice     -> the nick rows but Message, Close DM with alice, Pin alice, ...
 *   *status   -> Clear Buffer
 *
 * `here`: it is the buffer on screen, so the rows show the keys that act on it.
 */
export function bufferActions(server: ServerState, name: string, ctx: MenuContext, { here = false } = {}): MenuRow[] {
  const buf = server.buffers[name];
  if (!buf) return [];
  const rows: MenuRow[] = [];
  /** A row that runs `command` in this buffer. */
  const run = (command: string) => () => ctx.onRunCommandOn(server.id, command, name);
  const close = here ? keyName("closeBuffer", "short") : undefined;
  if (buf.kind === "channel") {
    // A channel you were kicked from, or one from a link, can only be joined.
    if (buf.kicked || buf.joinOnEnter) {
      rows.push({
        id: "cmd-rejoin",
        group: "Channel",
        label: `${buf.kicked ? "Rejoin" : "Join"} ${name}`,
        detail: server.name,
        onSelect: run("/join"),
      });
    } else {
      rows.push(
        // The line runs in the buffer on screen, which may be another one: name the channel.
        { id: "cmd-topic", group: "Channel", label: "Set Topic...", detail: name, keepOpen: true, onSelect: () => ctx.onFill(`/topic ${name} `) },
        { id: "cmd-banlist", group: "Channel", label: "Ban List", detail: name, onSelect: run("/banlist") },
      );
    }
    rows.push({ id: "cmd-close", group: "Channel", label: `Close ${name}`, detail: server.name, hint: close, onSelect: run(`/close ${name}`) });
  }
  if (buf.kind === "dm") {
    const nickRows = nickActions({ serverId: server.id, buffer: name, nick: name }, server, ctx);
    // Message opens the DM, which this is.
    for (const row of nickRows) if (row.id !== "nick-message") rows.push({ ...row, group: "User" });
    rows.push({ id: "cmd-close", group: "User", label: `Close DM with ${name}`, hint: close, onSelect: run(`/close ${name}`) });
  }
  if (canPin(buf)) {
    const pinned = isPinned(ctx.pins, server.id, name);
    const verb = pinned ? "Unpin" : "Pin";
    rows.push({
      id: `cmd-${verb.toLowerCase()}-${server.id}:${name}`,
      group: "Sidebar",
      label: `${verb} ${bufferDisplayName(buf)}`,
      detail: server.name,
      // Not remembered, as Server: Close: an Enter with no query must not pin or unpin.
      historyKey: undefined,
      onSelect: () => ctx.onSetPinned(server.id, name, !pinned),
    });
  }
  if (viaServer(buf.kind)) {
    rows.push({ id: "cmd-history", group: "Chat", label: "Load Older Messages", detail: "/history", onSelect: run("/history") });
  }
  const { onSearch } = ctx;
  if (buf.kind === "channel" && onSearch) {
    rows.push({
      id: "cmd-search-here",
      group: "Chat",
      label: `Search ${name}`,
      detail: "the log",
      keepOpen: true,
      onSelect: () => onSearch(`in:${name} on:${server.id}`),
    });
  }
  rows.push({ id: "cmd-clear", group: "Chat", label: "Clear Buffer", detail: name, onSelect: run("/clear") });
  return rows;
}

/**
 * A server's rows: Connect, or Reconnect, List Channels and Disconnect when it is up;
 * then Close. None for the demo, which has no host. Rows for each server share one
 * history key ("cmd-reconnect"), so the active server's row still comes first.
 * `here`: it is the active server, so List Channels shows its key.
 */
export function serverActions(server: ServerState, ctx: MenuContext, { here = false } = {}): MenuRow[] {
  if (!server.config.host) return [];
  const up = isOnline(server);
  const rows: MenuRow[] = [
    {
      id: `cmd-reconnect-${server.id}`,
      group: "Server",
      label: `${up ? "Reconnect" : "Connect"} ${server.name}`,
      historyKey: "cmd-reconnect",
      onSelect: () => ctx.onRunCommandOn(server.id, "/connect"),
    },
  ];
  if (up) {
    rows.push(
      {
        id: `cmd-list-${server.id}`,
        group: "Server",
        label: `List Channels on ${server.name}`,
        hint: here ? keyName("listChannels", "short") : undefined,
        historyKey: "cmd-list",
        keepOpen: true,
        onSelect: () => ctx.onListChannels(server.id),
      },
      {
        id: `cmd-disconnect-${server.id}`,
        group: "Server",
        label: `Disconnect ${server.name}`,
        historyKey: "cmd-disconnect",
        onSelect: () => ctx.onRunCommandOn(server.id, "/disconnect"),
      },
    );
  }
  rows.push({
    id: `cmd-close-server-${server.id}`,
    group: "Server",
    label: `Close ${server.name}`,
    // Not remembered: a close used once must not become the top action, where an
    // Enter with no query would close a connected server.
    historyKey: undefined,
    onSelect: () => ctx.onRunCommandOn(server.id, "/close"),
  });
  return rows;
}

/** A nick that was right-clicked, in the user list or the chat of `buffer` (#27). */
export interface NickMenu {
  serverId: string;
  /** The Buffer the click was in: a channel's actions (Op, Kick...) run there. */
  buffer: string;
  nick: string;
}

/**
 * The actions for a right-clicked nick (#27), in this order: Message (open the DM),
 * Whois, Search their messages (when the Log is on), Send a File (when DCC is on),
 * Ignore or Unignore. In a channel where you are an operator, also Op or Deop, Halfop or
 * Dehalfop (when the server has halfops), Voice or Devoice, Kick, Ban and Kickban. A
 * halfop gets only Voice or Devoice and Kick. None of these on someone who outranks you
 * (see powerOver). On your own nick, only Whois.
 *
 *   alice (voiced) in #rust, where you have "@" -> Message alice, Whois alice,
 *     Search alice's messages, Ignore alice, Op alice, Devoice alice, Kick alice,
 *     Ban alice, Kickban alice
 */
export function nickActions(menu: NickMenu, server: ServerState, ctx: NickContext): OmniboxItem[] {
  const { nick, buffer } = menu;
  /** "Kick" -> the row "Kick alice", which runs "/kick alice" in `buffer`. */
  const row = (verb: string, detail = server.name): OmniboxItem => ({
    id: `nick-${verb.toLowerCase()}`,
    label: `${verb} ${nick}`,
    detail,
    onSelect: () => ctx.onRunCommandOn(server.id, `/${verb.toLowerCase()} ${nick}`, buffer),
  });
  const whois = row("Whois");
  if (sameNick(nick, server.nick, server.casemapping)) return [whois];
  const rows: OmniboxItem[] = [
    { ...row("Message"), labelColor: theme.accentAlt, onSelect: () => ctx.onOpenDm(server.id, nick) },
    whois,
  ];
  const { onSearch } = ctx;
  if (onSearch) {
    rows.push({
      id: "nick-search",
      label: `Search ${nick}'s messages`,
      detail: "the log",
      keepOpen: true,
      onSelect: () => onSearch(`from:${nick} on:${server.id}`),
    });
  }
  if (ctx.dcc) {
    rows.push({
      id: "nick-dcc-send",
      label: `Send a File to ${nick}...`,
      detail: "DCC",
      keepOpen: true,
      // The filled line runs in the buffer on screen, which is the clicked one: the
      // menu opens only on a nick in the active buffer.
      onSelect: () => ctx.onFill(`/dcc send ${nick} `),
    });
  }
  // The ignore list is kept in the config of a real server; the demo has none.
  if (server.config.host) {
    const ignored = hasMask(server.config.ignore ?? [], nick, server.casemapping);
    rows.push(row(ignored ? "Unignore" : "Ignore"));
  }
  const power = powerOver(server, buffer, nick);
  if (!power) return rows;
  const member = channelMember(server, buffer, nick);
  const ranks = member ? ranksOf(member) : "";
  /** One row that gives or takes the rank of `mode`, from whether she has it: "Op alice" runs /op, "Deop alice" /deop. */
  const toggle = (mode: string, give: string) => {
    const symbol = rankSymbol(server, mode);
    if (!symbol) return;
    rows.push(row(ranks.includes(symbol) ? `De${give.toLowerCase()}` : give, buffer));
  };
  if (power === "op") {
    toggle("o", "Op");
    toggle("h", "Halfop");
  }
  toggle("v", "Voice");
  rows.push(row("Kick", buffer));
  if (power === "op") rows.push(row("Ban", buffer), row("Kickban", buffer));
  return rows;
}

