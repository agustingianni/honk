/**
 * The rows of the omnibox's menus: what a right-click on a nick (#27), a sidebar row or a
 * channel name in a message (#497) offers. The > list builds its rows for the buffer on
 * screen and for each server from the same functions, with the group in front of each
 * label: "Clear Buffer" in a menu is "Chat: Clear Buffer" there.
 */
import { keyName } from "../keys.ts";
import { theme } from "../theme.ts";
import { bufferKey, canPin, channelMember, findBuffer, isOnline, powerOver, rankSymbol } from "../irc/buffers.ts";
import { hasMask } from "../irc/ignore.ts";
import { STATUS_BUFFER, sameNick, viaServer } from "../irc/names.ts";
import { isPinned } from "../irc/pins.ts";
import type { ActiveBuffer, NamedBuffer, ServerState } from "../types.ts";
import { bufferDisplayName } from "./display.ts";
import type { BufferBadge } from "./display.ts";
import { fuzzyMatch } from "./fuzzy.ts";

/** A row of the omnibox. */
export interface OmniboxItem {
  id: string;
  label: string;
  labelColor?: string;
  detail?: string;
  badge?: BufferBadge;
  hint?: string;
  /** Runs before the omnibox closes. */
  onSelect: () => void;
  /** Keep the omnibox open after selecting (items that change the query, like "?" help). */
  keepOpen?: boolean;
  /** In the theme list: the theme this row previews when selected. */
  themeId?: string;
  /** Indexes of the label's characters that the query matched, shown highlighted. */
  highlights?: readonly number[];
  /**
   * In the actions list: the key that remembers this action was used (see state.ts), so
   * it ranks first among equal matches. Rows for each server share one key, such as
   * "cmd-reconnect", so the active server's row still comes first.
   */
  historyKey?: string;
  /** A line between groups of rows, such as "read" in the Mentions list: never selected. */
  divider?: boolean;
}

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
  /**
   * Types this command in the omnibox, for the rest of it: "/dcc send alice ". It runs
   * on `on`, a server and buffer that may not be on screen.
   */
  onFill: (text: string, on: NamedBuffer) => void;
  /** "dcc": { "enabled": true }: offer to send a file. */
  dcc: boolean;
  /** Sets the "bridges" of a server (#769), for "Treat as a bridge". Undefined: no such row. */
  onSetBridges?: (serverId: string, list: string[]) => void;
}

/** What every menu's rows do. */
export interface MenuContext extends NickContext {
  /** The buffer on screen: its rows show the keys that act on it. */
  active: ActiveBuffer | null;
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
  return [...serverActions(server, ctx, { join: true }), ...bufferActions(server, STATUS_BUFFER, ctx)];
}

/** The servers with the active one first, the rest in their usual order. */
export function activeFirst(servers: readonly ServerState[], active: ServerState | undefined): readonly ServerState[] {
  return active ? [active, ...servers.filter((s) => s !== active)] : servers;
}

/**
 * The servers a "+ Join" or "Message" row can act on: connected ones, the active server
 * first. `nameFilter` (the second word typed, as in "#rust beta") narrows them by name.
 */
export function connectedServers(
  servers: readonly ServerState[],
  active: ServerState | undefined,
  nameFilter: string,
): ServerState[] {
  return activeFirst(servers, active).filter(
    (s) => s.status === "connected" && fuzzyMatch(nameFilter, s.name) !== null,
  );
}

/**
 * "+ Join #go" on each connected server that is not in #go, `first` first, as the "#"
 * list and a channel name in a message offer it. `serverWord` narrows the servers by
 * name, as in "#go beta".
 */
export function joinRows(
  channel: string,
  servers: readonly ServerState[],
  first: ServerState | undefined,
  serverWord: string,
  onRunCommandOn: MenuContext["onRunCommandOn"],
): MenuRow[] {
  return connectedServers(servers, first, serverWord)
    .filter((s) => !isIn(s, channel))
    .map((s) => ({
      id: `join-${s.id}:${channel}`,
      group: "Channel",
      label: `+ Join ${channel}`,
      labelColor: theme.green,
      detail: s.name,
      onSelect: () => onRunCommandOn(s.id, `/join ${channel}`),
    }));
}

/**
 * "Join #secret" for each channel someone invited you to on `server` (#373), newest
 * first. The manager keeps only invites of this connection to channels you are not in.
 * honk never joins on its own: the row is how you accept.
 */
export function inviteRows(server: ServerState, onRunCommandOn: MenuContext["onRunCommandOn"]): MenuRow[] {
  return (server.invites ?? []).map(({ channel, by }) => ({
    id: `invite-${server.id}:${channel}`,
    group: "Channel",
    label: `Join ${channel}`,
    labelColor: theme.green,
    detail: `invited by ${by} on ${server.name}`,
    // Not remembered: each invite is new, and it ranks first on its own.
    historyKey: undefined,
    onSelect: () => onRunCommandOn(server.id, `/join ${channel}`),
  }));
}

/** True when you are in `channel` on `server`: its buffer is there, and not kicked or only from a link. */
function isIn(server: ServerState, channel: string): boolean {
  const buf = server.buffers[bufferKey(server, channel)];
  return buf !== undefined && !buf.kicked && !buf.joinOnEnter;
}

/** Pin or Unpin `name` of `server` in the sidebar. */
export function pinRow(server: ServerState, name: string, ctx: Pick<MenuContext, "pins" | "onSetPinned">): MenuRow | undefined {
  const buf = findBuffer(server, name);
  if (!buf || !canPin(buf)) return undefined;
  const pinned = isPinned(ctx.pins, server.id, bufferKey(server, name));
  const verb = pinned ? "Unpin" : "Pin";
  return {
    id: `cmd-${verb.toLowerCase()}-${server.id}:${name}`,
    group: "Sidebar",
    label: `${verb} ${bufferDisplayName(buf)}`,
    detail: server.name,
    // Not remembered, as Server: Close: an Enter with no query must not pin or unpin.
    historyKey: undefined,
    onSelect: () => ctx.onSetPinned(server.id, name, !pinned),
  };
}

/** Search the log for `channel`: "in:#go", with "on:lab" when it is one server's. */
function searchChannelRow(channel: string, onSearch: (text: string) => void, server?: ServerState): MenuRow {
  const query = server ? `in:${channel} on:${server.id}` : `in:${channel}`;
  return { id: "cmd-search-here", group: "Chat", label: `Search ${channel}`, detail: "the log", keepOpen: true, onSelect: () => onSearch(query) };
}

/** What the menu is for, as its placeholder names it: "alice", "#go", "@alice", or a server's name for its row. */
export function menuTitle(menu: ContextMenu, servers: readonly ServerState[]): string {
  if (menu.kind === "nick") return menu.nick;
  if (menu.kind === "channel") return menu.channel;
  const server = servers.find((s) => s.id === menu.serverId);
  if (menu.buffer === STATUS_BUFFER) return server?.name ?? menu.serverId;
  const buf = findBuffer(server, menu.buffer);
  return buf ? bufferDisplayName(buf) : menu.buffer;
}

/**
 * A channel you are not in, named in a message on `clicked`: Join it on each connected
 * server that is not in it, `clicked` first, as the "+ Join" rows of the "#" list. Then
 * Search the log for it, which finds it if you were ever there.
 */
function joinActions(channel: string, clicked: ServerState, servers: readonly ServerState[], ctx: MenuContext): MenuRow[] {
  const rows = joinRows(channel, servers, clicked, "", ctx.onRunCommandOn);
  if (ctx.onSearch) rows.push(searchChannelRow(channel, ctx.onSearch));
  return rows;
}

/**
 * The rows for one buffer of `server`, each acting on it, not on the buffer on screen:
 *
 *   #go       -> Set Topic... (or Rejoin #go), Ban List, Close #go, Pin #go,
 *                Load Older Messages, Search #go, Clear Buffer
 *   alice     -> the nick rows but Message, Close DM with alice, Pin alice, ...
 *   *status   -> Clear Buffer
 */
export function bufferActions(server: ServerState, at: string, ctx: MenuContext): MenuRow[] {
  const buf = findBuffer(server, at);
  if (!buf) return [];
  // `at` may be the Buffer's key, such as "#rust": the rows say its name, "#Rust".
  const { name } = buf;
  const rows: MenuRow[] = [];
  /** A row that runs `command` in this buffer. */
  const run = (command: string) => () => ctx.onRunCommandOn(server.id, command, name);
  const here = ctx.active?.serverId === server.id && bufferKey(server, ctx.active.buffer) === bufferKey(server, at);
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
        // The line names the channel: the > list runs it as typed.
        {
          id: "cmd-topic",
          group: "Channel",
          label: "Set Topic...",
          detail: name,
          keepOpen: true,
          onSelect: () => ctx.onFill(`/topic ${name} `, { serverId: server.id, buffer: name }),
        },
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
  const pin = pinRow(server, name, ctx);
  if (pin) rows.push(pin);
  if (viaServer(buf.kind)) {
    rows.push({ id: "cmd-history", group: "Chat", label: "Load Older Messages", detail: "/history", onSelect: run("/history") });
  }
  if (buf.kind === "channel" && ctx.onSearch) rows.push(searchChannelRow(name, ctx.onSearch, server));
  rows.push({ id: "cmd-clear", group: "Chat", label: "Clear Buffer", detail: name, onSelect: run("/clear") });
  return rows;
}

/**
 * A server's rows: List Channels, Reconnect and Disconnect when it is up, else Connect;
 * then Close. None for the demo, which has no host. Rows for each server share one
 * history key ("cmd-reconnect"), so the active server's row still comes first.
 * `join`: Join a Channel... after List Channels, in the server's own menu.
 */
export function serverActions(server: ServerState, ctx: MenuContext, { join = false } = {}): MenuRow[] {
  if (!server.config.host) return [];
  const up = isOnline(server);
  const rows: MenuRow[] = [];
  if (up) {
    // First when it is up, so an Enter right after the menu opens does not reconnect.
    rows.push({
      id: `cmd-list-${server.id}`,
      group: "Server",
      label: `List Channels on ${server.name}`,
      hint: ctx.active?.serverId === server.id ? keyName("listChannels", "short") : undefined,
      historyKey: "cmd-list",
      keepOpen: true,
      onSelect: () => ctx.onListChannels(server.id),
    });
    if (join) {
      rows.push({
        id: `cmd-join-on-${server.id}`,
        group: "Channel",
        label: "Join a Channel...",
        detail: server.name,
        keepOpen: true,
        onSelect: () => ctx.onJoinOn(server.id),
      });
    }
  }
  rows.push({
    id: `cmd-reconnect-${server.id}`,
    group: "Server",
    label: `${up ? "Reconnect" : "Connect"} ${server.name}`,
    historyKey: "cmd-reconnect",
    onSelect: () => ctx.onRunCommandOn(server.id, "/connect"),
  });
  if (up) {
    rows.push({
      id: `cmd-disconnect-${server.id}`,
      group: "Server",
      label: `Disconnect ${server.name}`,
      historyKey: "cmd-disconnect",
      onSelect: () => ctx.onRunCommandOn(server.id, "/disconnect"),
    });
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
  /** For the name of a Relayed line, its Bridge bot (#769): `nick` is not on IRC. */
  relay?: string;
}

/**
 * The actions for the name of a Relayed line (#769), which is not on IRC: Search its
 * messages (when the Log is on), Ignore or Unignore it, and Whois its Bridge bot. A
 * name with a space gets only the Whois.
 *
 *   alice, relayed by d -> Search alice's messages, Ignore alice, Whois d
 */
function relayedNickActions(
  { nick, buffer, relay }: NickMenu & { relay: string },
  row: (verb: string) => OmniboxItem,
  server: ServerState,
  ctx: NickContext,
): OmniboxItem[] {
  const rows: OmniboxItem[] = [];
  // "from:" and /ignore take one word: a name with a space gets only the Whois.
  const oneWord = !/\s/.test(nick);
  const { onSearch } = ctx;
  if (onSearch && oneWord) {
    rows.push({
      id: "nick-search",
      label: `Search ${nick}'s messages`,
      detail: "the log",
      keepOpen: true,
      onSelect: () => onSearch(`from:${nick} on:${server.id}`),
    });
  }
  if (server.config.host && oneWord) rows.push(row(hasMask(server.config.ignore ?? [], nick, server.casemapping) ? "Unignore" : "Ignore"));
  rows.push({
    id: "nick-whois",
    label: `Whois ${relay}`,
    detail: server.name,
    onSelect: () => ctx.onRunCommandOn(server.id, `/whois ${relay}`, buffer),
  });
  return rows;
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
  if (menu.relay) return relayedNickActions({ ...menu, relay: menu.relay }, row, server, ctx);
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
      onSelect: () => ctx.onFill(`/dcc send ${nick} `, { serverId: server.id, buffer }),
    });
  }
  // The ignore list is kept in the config of a real server; the demo has none.
  if (server.config.host) {
    const ignored = hasMask(server.config.ignore ?? [], nick, server.casemapping);
    rows.push(row(ignored ? "Unignore" : "Ignore"));
    const { onSetBridges } = ctx;
    if (onSetBridges) {
      const list = server.config.bridges ?? [];
      // An entry is a nick or a mask: "d" or "d!*@bridge.example.org".
      const others = list.filter((entry) => !sameNick(entry.split(/[!@]/)[0]!, nick, server.casemapping));
      const bridge = others.length < list.length;
      rows.push({
        id: "nick-bridge",
        label: bridge ? `Stop treating ${nick} as a bridge` : `Treat ${nick} as a bridge`,
        detail: server.name,
        onSelect: () => onSetBridges(server.id, bridge ? others : [...list, nick]),
      });
    }
  }
  const power = powerOver(server, buffer, nick);
  if (!power) return rows;
  const member = channelMember(server, buffer, nick);
  const ranks = member?.ranks ?? member?.prefix ?? "";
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

