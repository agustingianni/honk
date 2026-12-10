import { type BoxRenderable, MouseButton } from "@opentui/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { keyName, keyOr, matches } from "../keys.ts";
import { useKeys } from "./useKeys.ts";
import { nickColor, theme, useThemeVersion } from "../theme.ts";
import type { ThemeEntry } from "../themes/index.ts";
import { MatchLabel, windowStart } from "./matchList.tsx";
import {
  description,
  findSlashCommand,
  listCommand,
  fillsQuery,
  searchCommand,
  SLASH_COMMANDS,
  type SlashCommand,
  syntax,
} from "../irc/commands.ts";
import { isLoading } from "../irc/channelList.ts";
import { canListChannels, channelListHeader, searchChannels } from "./channelSearch.ts";
import { canPin, findBuffer, isOnline } from "../irc/buffers.ts";
import { isPinned } from "../irc/pins.ts";
import { notConnectedText } from "../irc/slashCommands.ts";
import { parseSearch } from "../log/search.ts";
import { casemappingOf, sameNick } from "../irc/names.ts";
import { type Casemapping, nameKey } from "../irc/protocol/casemapping.ts";
import type { ActiveBuffer, NamedBuffer, ServerState } from "../types.ts";
import { Clickable, useBackdropClose } from "./Clickable.tsx";
import { BadgeText } from "./Badge.tsx";
import { borderProps, bufferBadge, bufferDisplayName, cellWidth, inputColors, truncate, type BufferBadge } from "./display.ts";
import { type FuzzyMatch, fuzzyMatch, matchLabel, rankMatches, shorterFirst } from "./fuzzy.ts";
import { glyphs } from "./glyphs.ts";
import { hitRow, type LogSearch } from "./logSearch.ts";
import { mentionView } from "./mentionList.ts";
import type { MentionList, MentionRow } from "../irc/mentions.ts";
import {
  activeFirst,
  bufferActions,
  type OmniboxItem,
  connectedServers,
  type ContextMenu,
  inviteRows,
  joinRows,
  type MenuContext,
  menuActions,
  menuTitle,
  type MenuRow,
  pinRow,
  serverActions,
} from "./menus.ts";

/** When each action was last used: a higher number is more recent. See state.ts. */
export type RecentActions = Readonly<Record<string, number>>;

interface OmniboxProps {
  servers: ServerState[];
  active: ActiveBuffer | null;
  /** The Pinned buffers, in their order. See src/irc/pins.ts. */
  pins: readonly ActiveBuffer[];
  /** Pins a channel or DM of any server (true), or unpins it. */
  onSetPinned: (serverId: string, buffer: string, pinned: boolean) => void;
  /** Moves a pin one place up (-1) or down (1). */
  onMovePin: (serverId: string, buffer: string, delta: 1 | -1) => void;
  recentKeys: string[];
  width: number;
  /** The screen's height, for where the box starts. */
  height: number;
  onClose: () => void;
  onSelectBuffer: (serverId: string, buffer: string) => void;
  onOpenDm: (serverId: string, nick: string) => void;
  onRunCommand: (command: string) => void;
  /**
   * Runs a slash command on a given server, which may not be the active one, as if typed
   * in its `buffer` (its *status when left out).
   */
  onRunCommandOn: (serverId: string, command: string, buffer?: string) => void;
  /** Sets the "bridges" of a server, for the nick menu's "Treat as a bridge" (#769). */
  onSetBridges?: (serverId: string, list: string[]) => void;
  onToggleSidebar: () => void;
  onToggleNicklist: () => void;
  /** Whether the sidebar shows only the Pinned and unread Buffers (Alt+H). */
  hideRead: boolean;
  /** Turns that on or off. */
  onToggleHideRead: () => void;
  themes: ThemeEntry[];
  /** The theme in use, which closing the theme list without a choice goes back to. */
  themeId: string;
  /** Shows a theme without saving it. */
  onPreviewTheme: (id: string) => void;
  /** Uses a theme and saves it in the config file. */
  onChooseTheme: (id: string) => void;
  recentActions: RecentActions;
  /** An action was chosen, by its historyKey. */
  onActionUsed: (key: string) => void;
  /** Opens the settings screen. */
  onOpenSettings: () => void;
  /** Open in search mode, with this text typed. */
  initialSearch?: string;
  /** Text typed when it opens, in the main mode. */
  initialQuery?: string;
  /** Open on the color themes. */
  initialThemes?: boolean;
  /** The hit selected when the omnibox opens: the one a Context view came from. */
  initialHitId?: number;
  /** Searches the Log, or says why there is no search. */
  logSearch: LogSearch;
  /** A search hit was chosen: show its Context view. `query` brings the results back. */
  onOpenHit: (id: number, query: string) => void;
  /** Asks a Server for its Channel list. See IrcManager.requestChannelList. */
  onRequestChannels: (serverId: string, opts: { includeSmall?: boolean; ifStale?: boolean }) => void;
  /** Joins the channel, or goes to it when you are in it. */
  onJoinChannel: (serverId: string, channel: string) => void;
  /** Open on the Channel list of a Server, with words typed. */
  initialChannels?: ChannelsOpen;
  /** Open on the actions for what was right-clicked: a nick (#27), a sidebar row or a channel name (#497). */
  initialMenu?: ContextMenu;
  /** DCC is on: the nick actions offer to send a file. */
  dcc?: boolean;
  /** Open on the Mentions list (#707), with row `initialMentionId` selected. */
  initialMentions?: boolean;
  initialMentionId?: string;
  /** Reads the Mentions list. Read once, when the mode opens. See IrcManager.mentions. */
  mentions?: () => MentionList;
  /** Enter on a Mention or a DM row. */
  onOpenMention?: (row: MentionRow) => void;
  /** The newer release the update check found, such as "v0.3.0": a row opens its release notes. */
  newRelease?: string;
  /** Opens the release notes of a release, by its tag. */
  onOpenReleaseNotes?: (tag: string) => void;
}

/** Which Server's Channel list to show, with these words typed in the search field. */
export interface ChannelsOpen {
  serverId: string;
  words: string;
}

/** The rows the omnibox shows, and what it says about them. */
interface ListView {
  items: OmniboxItem[];
  /** Matches left out of the list, so the user knows to type more. */
  more: number;
  /** Lines shown when there are no rows. */
  note?: string[];
  /** The search found more Lines than it shows. */
  moreHits?: boolean;
  /** Lines above the rows, such as the Channel list's size and age. */
  header?: string[];
}

/**
 * "main": buffers and the prefix modes. "theme": the color theme list. "search": search
 * the Log (Ctrl+F, /search). "channels": the Channel list of a Server (Alt+L, /list).
 * "menu": the actions for what was right-clicked (see menus.ts). "mentions": your Mentions
 * (Alt+M, /mentions; see mentionList.ts).
 */
type OmniboxMode = "main" | "theme" | "search" | "channels" | "menu" | "mentions";

const MAX_RESULTS = 10;

/** The rows of the box around its results: the border, the input, a blank, and one line under them. */
const FRAME_ROWS = 2 + 1 + 1 + 1;
/** The rows of the box with a full list of MAX_RESULTS, and the channel list's two header lines. */
const FULL_HEIGHT = FRAME_ROWS + 2 + MAX_RESULTS;

/**
 * The row the box starts on: a fifth of the way down, as Spotlight sits, so it covers
 * less of the chat's title. The top stays put while you type, and only the bottom edge
 * moves. On a short screen it moves up, so a full list still fits, down to row 1.
 */
export function omniboxTop(screenHeight: number): number {
  return Math.max(1, Math.min(Math.floor(screenHeight / 5), screenHeight - FULL_HEIGHT - 1));
}

/**
 * How many result rows fit in a box that starts on `top`, with `headerLines` above them,
 * leaving the last row of the screen free. At least one.
 */
export function resultRowsThatFit(screenHeight: number, top: number, headerLines: number): number {
  return Math.max(1, screenHeight - top - 1 - FRAME_ROWS - headerLines);
}

const THEME_ACTION_LABEL = "Preferences: Color Theme...";
/** How far back the active buffer is read to rank recent speakers first in "@" mode. */
const RECENT_SPEAKER_SCAN = 300;
/**
 * How long typing must pause before search reads the Log. A search runs on the main
 * thread, and a half-typed nick, such as "from:og" on the way to "from:ogra_", matches
 * no Line: it reads every Chat line, about 250 ms in a Log of a million Lines.
 */
export const SEARCH_PAUSE_MS = 150;
/** The omnibox row of search hit `id`. */
const hitItemId = (id: number) => `hit-${id}`;
/** Shown in search mode before anything is typed. */
const SEARCH_HELP = [
  "Every word must match; check* also finds checker.",
  "from:alice  in:#rust  on:libera",
  "after:2026-09-01  before:2026-10-01",
];

/**
 * The keys the channel list names in its placeholder:
 * "Enter joins, ^R reloads, ^S small ones". A key without a binding is left out.
 */
function channelListKeys(canListSmall: boolean): string {
  const reload = keyName("reloadChannels", "short");
  const small = canListSmall ? keyName("smallChannels", "short") : undefined;
  return ["Enter joins", reload && `${reload} reloads`, small && `${small} small ones`].filter(Boolean).join(", ");
}

/** The matched positions that fall in the first `length` characters: the label's part. */
function labelHighlights(match: FuzzyMatch, length: number, offset = 0): number[] {
  return match.positions.map((p) => p + offset).filter((p) => p >= 0 && p < length);
}

/**
 * The actions that match `q`, best first, as in VS Code: equal matches go by the one
 * used last, then by list order (which puts the active server's rows first). A match in
 * the label ranks first; the detail can match too ("history" finds "Load Older Messages").
 */
export function rankActions<T extends Pick<OmniboxItem, "id" | "label" | "detail" | "historyKey">>(
  q: string,
  items: readonly T[],
  recent: RecentActions = {},
): (T & { highlights: number[] })[] {
  const usedAt = (item: T) => recent[item.historyKey ?? item.id] ?? 0;
  return rankMatches(
    q,
    items,
    (item) => [item.label, item.detail],
    (a, b) => usedAt(b) - usedAt(a),
  ).map(({ item, match }) => ({ ...item, highlights: labelHighlights(match, item.label.length) }));
}

interface KnownUser {
  serverId: string;
  serverName: string;
  /** The server's casemapping, to compare this nick with others. */
  casemapping: Casemapping;
  nick: string;
  /** The nick folded with the server's casemapping (see nameKey). */
  key: string;
  /** An open DM buffer with this user. */
  hasDm: boolean;
}

/** The key App keeps for a buffer you opened lately: "<server id>:<buffer name>". */
export function recentKey(serverId: string, buffer: string): string {
  return `${serverId}:${buffer}`;
}

/** The buffer name in a recentKey of `serverId`, or undefined for another server. */
function recentBufferOn(key: string, serverId: string): string | undefined {
  const prefix = recentKey(serverId, "");
  return key.startsWith(prefix) ? key.slice(prefix.length) : undefined;
}

/** Every user in a channel or an open DM, once per server, without yourself. */
function collectUsers(servers: ServerState[]): KnownUser[] {
  const users = new Map<string, KnownUser>();
  for (const s of servers) {
    const myKey = nameKey(s.nick, s.casemapping);
    for (const bufName of s.bufferOrder) {
      const buf = s.buffers[bufName];
      if (!buf) continue;
      const nicks = buf.kind === "dm" ? [buf.name] : buf.users.map((u) => u.nick);
      for (const nick of nicks) {
        const key = nameKey(nick, s.casemapping);
        if (key === myKey) continue;
        const known = users.get(`${s.id}:${key}`);
        if (known) {
          if (buf.kind === "dm") known.hasDm = true;
          continue;
        }
        users.set(`${s.id}:${key}`, {
          serverId: s.id,
          serverName: s.name,
          casemapping: s.casemapping,
          nick,
          key,
          hasDm: buf.kind === "dm",
        });
      }
    }
  }
  return [...users.values()];
}

interface QuickOpenContext {
  servers: ServerState[];
  active: ActiveBuffer | null;
  /** Buffers visited lately, newest first, as "serverId:buffer". */
  recentKeys: string[];
  onSelectBuffer: (serverId: string, buffer: string) => void;
  onOpenDm: (serverId: string, nick: string) => void;
}

/**
 * The rows for a query with no prefix (or "#"): your buffers, and the people you could
 * open a DM with, in one list. Each ranks by its name (see matchLabel), so "al" puts
 * @alice above #honk on server "alpha", which only matches by its server's name.
 *
 * With nothing typed (or "#" alone) the buffers that need you come first: mentions,
 * unread, then the ones visited lately. The buffer you are in goes last, so Ctrl+O then
 * Enter goes back to the previous one.
 */
export function quickOpenRows(q: string, ctx: QuickOpenContext): OmniboxItem[] {
  const { servers, active, recentKeys } = ctx;
  const channelOnly = q.startsWith("#");
  const browsing = !q || q === "#";
  // `isUser`: a buffer beats a person on an equal match, since you are already in it.
  const rows: { item: OmniboxItem; score: number; isUser: boolean }[] = [];

  for (const s of servers) {
    for (const bufName of s.bufferOrder) {
      const buf = s.buffers[bufName];
      if (!buf) continue;
      if (channelOnly && buf.kind !== "channel") continue;

      const key = recentKey(s.id, bufName);
      const displayName = bufferDisplayName(buf);
      const match = matchLabel(q, displayName, s.name);
      if (!match) continue;

      let boost = 0;
      if (browsing) {
        if (buf.hasMention) boost += 400;
        else if (buf.unread > 0) boost += 200 + Math.min(buf.unread, 50);
        const recIdx = recentKeys.indexOf(key);
        if (recIdx !== -1) boost += 100 - recIdx;
        if (active?.serverId === s.id && active.buffer === bufName) boost -= 10_000;
      }

      rows.push({
        score: match.score + boost,
        isUser: false,
        item: {
          id: `buf-${key}`,
          label: displayName,
          highlights: labelHighlights(match, displayName.length),
          labelColor:
            buf.kind === "channel"
              ? theme.fgBright
              : buf.kind === "dm"
                ? theme.accentAlt
                : theme.fgMuted,
          detail: s.name,
          badge: bufferBadge(buf),
          onSelect: () => ctx.onSelectBuffer(s.id, bufName),
        },
      });
    }
  }

  // People you share a channel with but have no DM with yet ("@alice" opens one). Someone
  // with a DM already has a row above, as its buffer. "alice beta" picks the server.
  if (!channelOnly && q) {
    for (const u of collectUsers(servers)) {
      if (u.hasDm) continue;
      // Matched as "@alice", the way their DM will be named, so both score alike.
      const label = `@${u.nick}`;
      const match = matchLabel(q, label, u.serverName);
      if (!match) continue;
      rows.push({
        score: match.score,
        isUser: true,
        item: {
          id: `user-${u.serverId}:${u.key}`,
          label,
          highlights: labelHighlights(match, label.length),
          labelColor: nickColor(u.nick),
          detail: `user, ${u.serverName}`,
          onSelect: () => ctx.onOpenDm(u.serverId, u.nick),
        },
      });
    }
  }

  // Equal matches: a buffer before a person, then the shorter name ("#rust" before
  // "#rust-dev"), then sidebar order (the sort is stable).
  rows.sort(
    (a, b) =>
      b.score - a.score ||
      Number(a.isUser) - Number(b.isUser) ||
      (browsing ? 0 : a.item.label.length - b.item.label.length),
  );
  return rows.map((r) => r.item);
}

/** Fits a row into `width` columns: the label keeps at least half, then the detail is cut. */
function fitRow(item: OmniboxItem, width: number): { label: string; detail?: string } {
  const extras = (item.hint ? cellWidth(item.hint) + 1 : 0) + (item.badge ? cellWidth(item.badge.text) : 0);
  const room = Math.max(4, width - extras);
  const detailWanted = item.detail ? cellWidth(item.detail) + 2 : 0;
  const labelMax = Math.max(room - detailWanted, Math.min(cellWidth(item.label), Math.ceil(room / 2)));
  const label = truncate(item.label, labelMax);
  const detailRoom = room - cellWidth(label) - 2;
  // At least 3 cells of the detail, plus the ellipsis.
  const detailFits = detailRoom >= 3 + cellWidth(glyphs.ellipsis);
  const detail = item.detail && detailFits ? truncate(item.detail, detailRoom) : undefined;
  return { label, detail };
}

/** The row of the item `id` in `list`, or `start` when it is not there (nothing selected yet). */
function rowOf(list: readonly OmniboxItem[], id: string | null, start: number): number {
  const found = list.findIndex((item) => item.id === id);
  return found === -1 ? start : found;
}

export function Omnibox({
  servers,
  active,
  pins,
  onSetPinned,
  onMovePin,
  recentKeys,
  width,
  height,
  onClose,
  onSelectBuffer,
  onOpenDm,
  onRunCommand,
  onRunCommandOn,
  onSetBridges,
  onToggleSidebar,
  onToggleNicklist,
  hideRead,
  onToggleHideRead,
  themes,
  themeId,
  onPreviewTheme,
  onChooseTheme,
  recentActions,
  onActionUsed,
  onOpenSettings,
  initialSearch,
  initialQuery,
  initialThemes,
  initialHitId,
  logSearch,
  onOpenHit,
  onRequestChannels,
  onJoinChannel,
  initialChannels,
  initialMenu,
  initialMentions,
  initialMentionId,
  mentions,
  onOpenMention,
  dcc = false,
  newRelease,
  onOpenReleaseNotes,
}: OmniboxProps) {
  const [mode, setMode] = useState<OmniboxMode>(
    initialMenu
      ? "menu"
      : initialMentions
        ? "mentions"
        : initialChannels
          ? "channels"
          : initialThemes
            ? "theme"
            : initialSearch === undefined
              ? "main"
              : "search",
  );
  const [query, setQueryText] = useState(initialChannels?.words ?? initialSearch ?? initialQuery ?? "");
  /** In "channels" mode: the Server whose Channel list is shown. */
  const [channelServerId, setChannelServerId] = useState(initialChannels?.serverId);
  /**
   * Where a line a menu row typed runs, while the query still starts with it: Set Topic
   * of a channel on another server. Otherwise a typed line runs on the buffer on screen.
   */
  const [fillTarget, setFillTarget] = useState<(NamedBuffer & { text: string }) | undefined>(undefined);
  /** The server whose "+ Join" rows come first in the "#" list: a server row's "Join a Channel...". */
  const [joinServerId, setJoinServerId] = useState<string | undefined>(undefined);
  // The selected item's id, not its row: the list is rebuilt when buffers or unread
  // counts change, and a row number would then point at another item or past the end.
  const [selectedId, setSelectedId] = useState<string | null>(
    initialMentionId ?? (initialHitId === undefined ? null : hitItemId(initialHitId)),
  );
  // The selection at once, before React draws it: several keys can come in one input
  // chunk, and Down then Enter must run the row Down moved to (#593).
  const selectedIdRef = useRef(selectedId);
  const selectId = (id: string | null) => {
    selectedIdRef.current = id;
    setSelectedId(id);
  };
  /** A new query starts at the top of the list. */
  const setQuery = (text: string) => {
    setQueryText(text);
    selectId(null);
  };
  const themeVersion = useThemeVersion();
  /** A theme was previewed, so closing must restore the theme in use. */
  const previewedRef = useRef(false);
  /** A theme was chosen with Enter or a click: keep it on close. */
  const chosenRef = useRef(false);
  const openThemeList = () => {
    setMode("theme");
    setQuery("");
  };
  /**
   * The query search reads: the typed one, once typing pauses for SEARCH_PAUSE_MS.
   * Until then the last results stay on screen.
   */
  const [searchText, setSearchText] = useState(query);
  useEffect(() => {
    if (mode !== "search") return;
    const timer = setTimeout(() => setSearchText(query), SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [mode, query]);
  /** Search mode with `text`, searched at once: nothing is being typed. */
  const openSearch = (text: string) => {
    setMode("search");
    setQuery(text);
    setSearchText(text);
  };
  const openChannels = (serverId: string, words: string) => {
    setMode("channels");
    setChannelServerId(serverId);
    setQuery(words);
    onRequestChannels(serverId, { ifStale: true });
  };
  const openMentions = () => {
    setMode("mentions");
    setQuery("");
  };
  /**
   * What choosing a slash command does: one that needs arguments fills the query, so the
   * user types them next; /search, /mentions and /list open their mode; any other runs.
   */
  const slashAction = (cmd: SlashCommand): Pick<OmniboxItem, "onSelect" | "keepOpen"> => {
    if (cmd.name === "search") return { onSelect: () => openSearch(""), keepOpen: true };
    if (cmd.name === "mentions" && mentions) return { onSelect: openMentions, keepOpen: true };
    if (cmd.name === "list" && listable) return { onSelect: () => openChannels(listable.id, ""), keepOpen: true };
    if (fillsQuery(cmd)) return { onSelect: () => setQuery(`/${cmd.name} `), keepOpen: true };
    return { onSelect: () => onRunCommand(`/${cmd.name}`) };
  };
  const searchRow = (id: string, label: string, hint?: string): OmniboxItem => ({
    id,
    label,
    hint,
    onSelect: () => openSearch(""),
    keepOpen: true,
  });

  const modalWidth = Math.min(64, Math.max(36, width - 6));
  const leftOffset = Math.max(0, Math.floor((width - modalWidth) / 2));
  // Border (2), the selection marker and its space (2), right padding (1).
  const rowWidth = modalWidth - 5;

  const activeServer = active
    ? servers.find((s) => s.id === active.serverId)
    : servers[0];
  /** The active Server, when it has a Channel list to show: a real server, not the demo. */
  const listable = canListChannels(activeServer) ? activeServer : undefined;

  /**
   * The search results. Apart from the other lists, so the Log is read again only when
   * the query changes, not on every IRC update or resize.
   */
  const searchedResult = useMemo(() => {
    if (mode !== "search") return undefined;
    if ("off" in logSearch) return { error: `Search is off: ${logSearch.off}` };
    if (!searchText.trim()) return { note: SEARCH_HELP };
    const parsed = parseSearch(searchText);
    if ("error" in parsed) return parsed;
    return logSearch.search(parsed.query);
  }, [mode, searchText, logSearch]);
  // An emptied query shows the help at once, and keeps the last results for a quick undo.
  const searchResult = mode === "search" && !query.trim() ? { note: SEARCH_HELP } : searchedResult;

  /** The search results as rows, cut to the omnibox's width. */
  const searchList = useMemo<ListView | undefined>(() => {
    if (!searchResult) return undefined;
    if ("error" in searchResult) return { items: [], more: 0, note: [searchResult.error] };
    if ("note" in searchResult) return { items: [], more: 0, note: searchResult.note };
    const now = new Date();
    return {
      items: searchResult.hits.map((hit): OmniboxItem => ({
        id: hitItemId(hit.id),
        // One cell goes to the space before the label.
        ...hitRow(hit, now, rowWidth - 1),
        // The query that found the hit, which Esc from its Context view searches again.
        onSelect: () => onOpenHit(hit.id, searchText),
      })),
      more: 0,
      note: ["No lines match"],
      moreHits: searchResult.more,
    };
  }, [searchResult, searchText, onOpenHit, rowWidth]);

  // "updated 3 min ago" moves on while the Channel list stays open.
  const [minuteTick, setMinuteTick] = useState(0);
  useEffect(() => {
    if (mode !== "channels") return;
    const timer = setInterval(() => setMinuteTick((n) => n + 1), 30_000);
    return () => clearInterval(timer);
  }, [mode]);
  /** In "channels" mode: the Server's Channel list as it is now. */
  const channelServer = mode === "channels" ? servers.find((s) => s.id === channelServerId) : undefined;
  const channelList = channelServer?.channelList;
  const includeSmall = channelList?.includeSmall ?? false;
  // The search runs again only when the channels or the words change: not when another
  // Buffer gets a Line, nor when the count of a loading list moves on.
  const channelEntries = channelList?.channels;
  const channelHits = useMemo(
    () => (mode === "channels" ? searchChannels(query, channelEntries ?? []) : []),
    [mode, query, channelEntries],
  );
  const channelServerName = channelServer?.name;
  // Only a registered connection can send LIST; while connecting, say so.
  const channelServerDown = channelServer?.status === "connected" ? undefined : notConnectedText(channelServer);
  const channelView = useMemo<ListView | undefined>(() => {
    if (!channelServerId || channelServerName === undefined) return undefined;
    const header = [channelListHeader(channelServerName, channelList, Date.now())];
    if (channelServerDown) header.push(channelServerDown);
    else if (channelList?.note) header.push(channelList.note);
    return {
      header,
      items: channelHits.map(({ channel, highlights }): OmniboxItem => ({
        id: `chan-${channel.name}`,
        label: channel.name,
        highlights,
        detail: channel.topic || undefined,
        hint: channel.users.toLocaleString("en-US"),
        onSelect: () => onJoinChannel(channelServerId, channel.name),
      })),
      more: 0,
      note: [
        channelList?.channels.length
          ? "No channels match"
          : isLoading(channelList)
            ? `Loading the channel list${glyphs.ellipsis}`
            : "No channel list",
      ],
    };
    // minuteTick: the header's age is read again every 30 s.
  }, [channelServerId, channelServerName, channelServerDown, channelList, channelHits, onJoinChannel, minuteTick]);

  /** The Mentions list, read once when the mode opens: one that comes later shows next time. */
  const mentionList = useMemo(() => (mode === "mentions" ? mentions?.() : undefined), [mode]);
  // The Server names rows show, as one string: a new snapshot with the same names does
  // not build the rows again.
  const serverNames = servers.length > 1 ? servers.map((s) => `${s.id}\t${s.name}`).join("\n") : "";
  const mentionRows = useMemo<ListView | undefined>(() => {
    if (!mentionList) return undefined;
    const names = new Map(serverNames ? serverNames.split("\n").map((l) => l.split("\t") as [string, string]) : []);
    const name = (id: string) => names.get(id);
    const view = mentionView(mentionList, query, new Date(), name, (row) => onOpenMention?.(row));
    const items = view.items.map((i) => (i.divider ? { ...i, labelColor: theme.fgMuted } : i));
    return { items, header: view.header, more: 0, note: [view.empty] };
    // themeVersion: the divider carries a theme color.
  }, [mentionList, query, serverNames, onOpenMention, themeVersion]);

  const searchOn = !("off" in logSearch);
  /** What the rows of a menu, and the > list's rows from menus.ts, do. */
  const menuCtx = useMemo<MenuContext>(() => ({
    onOpenDm,
    onRunCommandOn,
    onSetBridges,
    onSearch: searchOn ? openSearch : undefined,
    // The main mode, where "/dcc send alice " shows its usage and runs on Enter.
    onFill: (text, on) => {
      setMode("main");
      setQuery(text);
      setFillTarget({ ...on, text });
    },
    dcc,
    pins,
    onSetPinned,
    onListChannels: (serverId) => openChannels(serverId, ""),
    onJoinOn: (serverId) => {
      setMode("main");
      setQuery("#");
      setJoinServerId(serverId);
    },
    active,
    // openSearch and openChannels call only state setters and onRequestChannels.
  }), [onOpenDm, onRunCommandOn, onSetBridges, searchOn, dcc, pins, onSetPinned, active, onRequestChannels]);
  /** In "menu" mode: the actions for what was right-clicked, filtered by what is typed. */
  // The rows are built when the menu opens or a server changes, not on each key typed.
  const menuRows = useMemo(
    () => (mode === "menu" && initialMenu ? menuActions(initialMenu, servers, menuCtx) : undefined),
    // themeVersion: the rows carry theme colors.
    [mode, initialMenu, servers, menuCtx, themeVersion],
  );
  const menuView = useMemo<ListView | undefined>(
    () => menuRows && { items: rankActions(query.trim(), menuRows), more: 0, note: ["No matching actions"] },
    [menuRows, query],
  );

  const mainList = useMemo<ListView | undefined>(() => {
    if (mode === "search" || mode === "channels" || mode === "menu" || mode === "mentions") return undefined;
    const trimmed = query.trimStart();
    const top = (list: OmniboxItem[]) => ({
      items: list.slice(0, MAX_RESULTS),
      more: Math.max(0, list.length - MAX_RESULTS),
    });
    // The action and slash command lists are short and fixed: show them whole.
    const all = (list: OmniboxItem[]) => ({ items: list, more: 0 });

    // The color theme list. It is long, so the rows scroll (see `visible` below).
    if (mode === "theme") {
      const q = trimmed.trim();
      return all(
        rankMatches(
          q,
          themes,
          (entry) => [entry.name, `${entry.id} ${entry.variant}`],
          shorterFirst((entry) => entry.name),
        ).map(({ item: entry, match }): OmniboxItem => ({
            id: `theme-${entry.id}`,
            themeId: entry.id,
            label: entry.name,
            highlights: labelHighlights(match, entry.name.length),
            detail: [
              entry.variant,
              entry.source === "user" ? "yours" : undefined,
              entry.id === themeId ? "current" : undefined,
            ]
              .filter(Boolean)
              .join(", "),
            onSelect: () => {
              chosenRef.current = true;
              onChooseTheme(entry.id);
            },
          })),
      );
    }
    const themeAction = (id: string): OmniboxItem => ({
      id,
      label: THEME_ACTION_LABEL,
      detail: themes.find((t) => t.id === themeId)?.name,
      onSelect: openThemeList,
      keepOpen: true,
    });

    // ? -- mode help, as in VS Code
    if (trimmed === "?") {
      const mode = (id: string, label: string, color: string, detail: string, next: string) => ({
        id,
        label,
        labelColor: color,
        detail,
        onSelect: () => setQuery(next),
        keepOpen: true,
      });
      return top([
        mode("help-buffers", "(no prefix)", theme.accent, "Jump to a channel, DM or user", ""),
        mode("help-cmd", ">", theme.yellow, "Run an action (part, nick, topic, quit...)", ">"),
        mode("help-slash", "/", theme.cyan, "Run a slash command, with its usage shown", "/"),
        mode("help-users", "@", theme.accentAlt, "Find a user and open a DM", "@"),
        mode("help-channels", "#", theme.cyan, "Filter channels or join a new #channel", "#"),
        { ...searchRow("help-search", keyOr("search", "short")), labelColor: theme.green, detail: "Search your chat logs" },
      ]);
    }

    // / -- slash commands, also reachable as "> /..."
    const slash = trimmed.startsWith("/")
      ? trimmed
      : trimmed.startsWith(">") && trimmed.slice(1).trimStart().startsWith("/")
        ? trimmed.slice(1).trimStart()
        : null;
    if (slash !== null) {
      const [word = "", ...restWords] = slash.slice(1).split(" ");
      const known = findSlashCommand(word);
      // /list opens the Channel list of the active Server here, with the words after it.
      const listWords = listCommand(slash);
      if (listWords !== undefined && listable) {
        return top([
          {
            id: "slash-list",
            label: listWords ? `List channels on ${listable.name} matching ${listWords}` : `List channels on ${listable.name}`,
            labelColor: theme.cyan,
            onSelect: () => openChannels(listable.id, listWords),
            keepOpen: true,
          },
        ]);
      }
      // /search opens search mode here, with the words typed after it.
      const searchWords = searchCommand(slash);
      if (searchWords !== undefined) {
        return top([
          {
            ...searchRow("slash-search", searchWords ? `Search the log for ${searchWords}` : "Search the log"),
            labelColor: theme.cyan,
            onSelect: () => openSearch(searchWords),
          },
        ]);
      }
      // Arguments typed (or started): one item that runs the line as typed, on the
      // server a menu row typed it for.
      if (restWords.length > 0) {
        const target = fillTarget && slash.startsWith(fillTarget.text) ? fillTarget : undefined;
        const elsewhere = target && target.serverId !== active?.serverId ? servers.find((s) => s.id === target.serverId) : undefined;
        return top([
          {
            id: "slash-run",
            label: `Run ${slash.trimEnd()}${elsewhere ? ` on ${elsewhere.name}` : ""}`,
            labelColor: theme.cyan,
            detail: known ? syntax(known) : "unknown command",
            onSelect: () => (target ? onRunCommandOn(target.serverId, slash, target.buffer) : onRunCommand(slash)),
          },
        ]);
      }
      const commandRow = (cmd: SlashCommand, highlights: number[]): OmniboxItem => ({
        id: `slash-${cmd.name}`,
        label: syntax(cmd),
        highlights,
        labelColor: theme.cyan,
        detail: description(cmd),
        ...slashAction(cmd),
      });
      const matches = rankMatches(
        word,
        SLASH_COMMANDS,
        // An alias such as /exit finds its command, after the names that match.
        (cmd) => [cmd.name, cmd.aliases?.join(" ")],
        shorterFirst((cmd) => cmd.name),
        // The label starts with "/", so the name's positions move by one.
      ).map(({ item: cmd, match }) => commandRow(cmd, labelHighlights(match, cmd.name.length + 1, 1)));
      if (matches.length === 0 && word) {
        matches.push({
          id: "slash-run",
          label: `Run ${slash}`,
          labelColor: theme.cyan,
          detail: "unknown command",
          onSelect: () => onRunCommand(slash),
        });
      }
      return all(matches);
    }

    // > -- command palette: actions that fit the current buffer and server
    if (trimmed.startsWith(">")) {
      const q = trimmed.slice(1).trim();
      const fill = (next: string) => ({
        onSelect: () => {
          // Its own "#": the server on screen's "+ Join" rows first again.
          setJoinServerId(undefined);
          setQuery(next);
        },
        keepOpen: true,
      });
      const online = activeServer ? isOnline(activeServer) : false;
      const commands: OmniboxItem[] = [];
      // Every action is remembered when used (see historyKey), by its id unless it says otherwise.
      const add = (...list: OmniboxItem[]) =>
        commands.push(...list.map((item) => ({ historyKey: item.id, ...item })));

      add(
        { id: "cmd-join", label: "Channel: Join a Channel...", hint: "#", ...fill("#") },
        { id: "cmd-dm", label: "User: Open a DM...", hint: "@", ...fill("@") },
      );
      const ctx = menuCtx;
      /** A row from menus.ts, with its group before the label: "Chat: Clear Buffer". */
      const grouped = (row: MenuRow): OmniboxItem => ({ ...row, label: `${row.group}: ${row.label}` });
      if (activeServer && active) add(...bufferActions(activeServer, active.buffer, ctx).map(grouped));
      // Once you type, Pin or Unpin any other channel or DM of any server ("pin rust").
      // Not all of them with nothing typed: that list could be long.
      if (q) {
        for (const s of activeFirst(servers, activeServer)) {
          for (const name of s.bufferOrder) {
            if (s.id === active?.serverId && name === active.buffer) continue;
            const pin = pinRow(s, name, ctx);
            if (pin) add(grouped(pin));
          }
        }
      }
      // Stays open, so Enter again moves the pin one more place.
      if (active && pins.length > 1 && isPinned(pins, active.serverId, active.buffer)) {
        const shown = findBuffer(activeServer, active.buffer);
        const activeName = shown ? bufferDisplayName(shown) : active.buffer;
        for (const [verb, delta] of [["Up", -1], ["Down", 1]] as const) {
          add({
            id: `cmd-pin-${verb.toLowerCase()}`,
            label: `Sidebar: Move Pin ${verb}`,
            detail: activeName,
            keepOpen: true,
            onSelect: () => onMovePin(active.serverId, active.buffer, delta),
          });
        }
      }
      add(searchRow("cmd-search", "Chat: Search the Log...", keyName("search", "short")));
      if (mentions) {
        add({ id: "cmd-mentions", label: "Chat: Mentions...", hint: keyName("mentions", "short"), onSelect: openMentions, keepOpen: true });
      }
      add(
        themeAction("cmd-theme"),
        { id: "cmd-settings", label: "Preferences: Settings", hint: keyName("settings", "short"), onSelect: onOpenSettings },
        { id: "cmd-sidebar", label: "View: Toggle Sidebar", hint: keyName("toggleSidebar", "short"), onSelect: onToggleSidebar },
        {
          id: "cmd-nicklist",
          label: "View: Toggle User List",
          hint: keyName("toggleUserList", "short"),
          onSelect: onToggleNicklist,
        },
      );
      add({
        id: "cmd-hide-read",
        label: hideRead ? "Sidebar: Show All" : "Sidebar: Show Only Pinned and Unread",
        hint: keyName("toggleHideRead", "short"),
        onSelect: onToggleHideRead,
      });
      if (activeServer && online) {
        add({
          id: "cmd-nick",
          label: "Server: Change Nick...",
          detail: `${activeServer.nick}, ${activeServer.name}`,
          ...fill("/nick "),
        });
      }
      // Every server you can connect to, the active one first.
      for (const s of activeFirst(servers, activeServer)) {
        add(...serverActions(s, ctx).map(grouped));
      }
      add(
        { id: "cmd-connect", label: "Server: Connect to a New Server...", ...fill("/connect ") },
        { id: "cmd-slash", label: "IRC: Slash Commands...", hint: "/", ...fill("/") },
        { id: "cmd-update", label: "App: Check for Updates", onSelect: () => onRunCommand("/update") },
      );
      if (newRelease && onOpenReleaseNotes) {
        // One id for every release, so the row keeps its place among the actions you used last.
        add({ id: "cmd-whats-new", label: `App: What's New in ${newRelease}`, onSelect: () => onOpenReleaseNotes(newRelease) });
      }
      add({ id: "cmd-quit", label: "App: Quit", onSelect: () => onRunCommand("/quit") });

      // A channel someone just invited you to comes before every other action, so
      // Ctrl+O, ">" and Enter joins it.
      const invites = activeFirst(servers, activeServer).flatMap((s) =>
        inviteRows(s, onRunCommandOn).map(grouped),
      );
      return all([...rankActions(q, invites), ...rankActions(q, commands, recentActions)]);
    }

    // @ -- find a user and open a DM
    if (trimmed.startsWith("@")) {
      const q = trimmed.slice(1).trim();
      // Recent speakers in the buffer you are in, newest first.
      const recentSpeakers = new Map<string, number>();
      const activeBuf = active ? findBuffer(activeServer, active.buffer) : undefined;
      const activeKey = (nick: string) => nameKey(nick, casemappingOf(activeServer));
      const msgs = activeBuf?.messages ?? [];
      for (let i = msgs.length - 1; i >= Math.max(0, msgs.length - RECENT_SPEAKER_SCAN); i--) {
        const from = msgs[i]!.from;
        const key = from && activeKey(from);
        if (key && !recentSpeakers.has(key)) recentSpeakers.set(key, recentSpeakers.size);
      }

      const here =
        activeBuf?.kind === "channel"
          ? new Set(activeBuf.users.map((u) => activeKey(u.nick)))
          : new Set<string>();
      const dmKey = activeBuf?.kind === "dm" ? activeKey(activeBuf.name) : undefined;
      const inThisDm = (u: KnownUser) => u.serverId === active?.serverId && u.key === dmKey;

      const known = collectUsers(servers);
      const users = known
        .flatMap((u) => {
          const match = matchLabel(q, u.nick, u.serverName);
          if (!match) return [];
          let score = match.score;
          if (!q) {
            // People you talk with first: open DMs, then who spoke here lately,
            // then the rest of this channel. The DM you are in goes last.
            const sameServer = u.serverId === active?.serverId;
            if (inThisDm(u)) {
              score -= 10_000;
            } else if (u.hasDm) {
              const recIdx = recentKeys.findIndex((k) => {
                const buffer = recentBufferOn(k, u.serverId);
                return buffer !== undefined && nameKey(buffer, u.casemapping) === u.key;
              });
              score += 3000 - (recIdx === -1 ? 50 : recIdx);
            }
            const spoke = sameServer ? recentSpeakers.get(u.key) : undefined;
            if (spoke !== undefined) score += 2000 - spoke;
            else if (sameServer && here.has(u.key)) score += 1000;
          }
          return [{ u, score, match }];
        })
        .sort(
          (a, b) =>
            b.score - a.score ||
            (q ? a.u.nick.length - b.u.nick.length : 0) ||
            a.u.nick.localeCompare(b.u.nick),
        );

      const list = users.map(
        ({ u, match }): OmniboxItem => ({
          id: `user-${u.serverId}:${u.key}`,
          label: u.nick,
          highlights: labelHighlights(match, u.nick.length),
          labelColor: nickColor(u.nick),
          detail: u.hasDm ? `has a DM, ${u.serverName}` : u.serverName,
          onSelect: () => onOpenDm(u.serverId, u.nick),
        }),
      );

      const result = top(list);
      // A nick nobody shares a channel with: offer a new DM anyway, on each connected
      // server. A nick known somewhere gets these rows only when a server is named, as
      // in "@dave alpha", so "@dave" stays on the dave you know.
      const [nick = "", serverWord = ""] = q.split(/\s+/);
      // One pass over the users: the servers where this nick is known.
      const knownOn = new Set(
        known.filter((u) => u.key === nameKey(nick, u.casemapping)).map((u) => u.serverId),
      );
      if (nick && (knownOn.size === 0 || serverWord)) {
        for (const s of connectedServers(servers, activeServer, serverWord)) {
          if (sameNick(nick, s.nick, s.casemapping) || knownOn.has(s.id)) continue;
          result.items.push({
            id: `dm-new-${s.id}:${nick}`,
            label: `Message ${nick}`,
            labelColor: theme.accentAlt,
            detail: `new DM, ${s.name}`,
            onSelect: () => onOpenDm(s.id, nick),
          });
        }
      }
      return result;
    }

    // Default (or #) -- quick open buffers across all servers
    const channelOnly = trimmed.startsWith("#");
    const q = trimmed;
    const result = top(
      quickOpenRows(q, { servers, active, recentKeys, onSelectBuffer, onOpenDm }),
    );

    // "theme" or "color" typed: offer the theme list, after the buffers.
    if (!channelOnly && q.length >= 3 && "color theme".includes(q.toLowerCase())) {
      result.items.push(themeAction("theme-open"));
    }

    // "#name" not joined yet: offer to join it, on each connected server that is not in
    // it, the active one first. "#rust beta" picks the server.
    const [chan = "", serverWord = ""] = q.split(/\s+/);
    if (channelOnly && chan.length > 1) {
      const first = servers.find((s) => s.id === joinServerId) ?? activeServer;
      result.items.push(...joinRows(chan, servers, first, serverWord, onRunCommandOn));
    }

    return result;
  }, [
    mode,
    themes,
    themeId,
    onChooseTheme,
    // Rows carry theme colors, so rebuild them while a theme is previewed.
    themeVersion,
    query,
    servers,
    active,
    activeServer,
    pins,
    onSetPinned,
    onMovePin,
    recentKeys,
    recentActions,
    onSelectBuffer,
    onOpenDm,
    onRunCommand,
    onRunCommandOn,
    onToggleSidebar,
    onToggleNicklist,
    hideRead,
    onToggleHideRead,
    menuCtx,
    joinServerId,
    fillTarget,
    newRelease,
    onOpenReleaseNotes,
  ]);
  const { items, more, note, moreHits, header } =
    searchList ?? channelView ?? menuView ?? mentionRows ?? mainList ?? { items: [], more: 0 };

  // The theme list opens on the theme in use.
  const startIndex =
    mode === "theme" && !query ? Math.max(0, items.findIndex((i) => i.themeId === themeId)) : 0;
  const selectedIndex = rowOf(items, selectedId, startIndex);

  // Preview the selected theme. When the omnibox closes without a choice
  // (Esc, Ctrl+O, a buffer chosen elsewhere), go back to the theme in use.
  const previewThemeId = mode === "theme" ? items[selectedIndex]?.themeId : undefined;
  useEffect(() => {
    if (previewThemeId) onPreviewTheme(previewThemeId);
  }, [previewThemeId, onPreviewTheme]);
  const restoreRef = useRef(() => onPreviewTheme(themeId));
  restoreRef.current = () => onPreviewTheme(themeId);
  useEffect(
    () => () => {
      if (previewedRef.current && !chosenRef.current) restoreRef.current();
    },
    [],
  );
  if (previewThemeId) previewedRef.current = true;
  const itemsRef = useRef(items);
  itemsRef.current = items;
  // Where the highlight is when nothing was selected yet (the current theme in the theme list).
  const startIndexRef = useRef(startIndex);
  startIndexRef.current = startIndex;
  /** The row selected now, after every key handled so far, drawn or not. */
  const selectedRow = (): { list: OmniboxItem[]; at: number } => {
    const list = itemsRef.current;
    return { list, at: rowOf(list, selectedIdRef.current, startIndexRef.current) };
  };
  const moveSelection = (delta: 1 | -1) => {
    const { list, at } = selectedRow();
    if (list.length === 0) return;
    let next = (at + delta + list.length) % list.length;
    // A divider is never selected: step over it.
    if (list[next]?.divider) next = (next + delta + list.length) % list.length;
    selectId(list[next]?.id ?? null);
  };

  // A click outside the box, with any button, closes it and does nothing else, as a
  // dialog on a web page. The backdrop also keeps the wheel from the chat under it.
  const boxRef = useRef<BoxRenderable>(null);
  const backdrop = useBackdropClose(onClose, {
    button: "any",
    inside: ({ x, y }) => {
      const box = boxRef.current;
      return box !== null && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
    },
  });

  useKeys((key) => {
    if (key.name === "escape") {
      onClose();
      return true;
    }
    if (key.name === "down" || (key.ctrl && key.name === "n")) {
      moveSelection(1);
      return true;
    }
    if (key.name === "up" || (key.ctrl && key.name === "p")) {
      moveSelection(-1);
      return true;
    }
    if (channelServer && matches(key, "reloadChannels")) {
      onRequestChannels(channelServer.id, { includeSmall });
      return true;
    }
    if (channelServer?.canListSmall && matches(key, "smallChannels")) {
      onRequestChannels(channelServer.id, { includeSmall: !includeSmall });
      return true;
    }
    return false;
  });

  const select = (item: OmniboxItem | undefined) => {
    if (item?.divider) return;
    if (item?.historyKey) onActionUsed(item.historyKey);
    item?.onSelect();
    if (!item?.keepOpen) onClose();
  };
  /** Enter came while search waited for typing to pause: it selects once the results are in. */
  const [enterPending, setEnterPending] = useState(false);
  const executeSelected = () => {
    if (mode === "search" && query !== searchText) {
      setSearchText(query);
      setEnterPending(true);
      return;
    }
    const { list, at } = selectedRow();
    select(list[at]);
  };
  // Runs in the render that set the flag, whose items are the typed query's results:
  // `items` and `selectedIndex` are left out of the dependencies on purpose.
  useEffect(() => {
    if (!enterPending) return;
    setEnterPending(false);
    select(items[selectedIndex]);
  }, [enterPending]);

  // A list longer than the room shows a window of rows that keeps the selection in view.
  // The "/" and ">" lists show every row that fits; the others at most MAX_RESULTS.
  const top = omniboxTop(height);
  const room = resultRowsThatFit(height, top, header?.length ?? 0);
  const rows = mode === "main" ? room : Math.min(MAX_RESULTS, room);
  const scrolls = items.length > rows;
  const firstRow = scrolls ? windowStart(selectedIndex, items.length, rows) : 0;
  const visible = scrolls ? items.slice(firstRow, firstRow + rows) : items;

  return (
    <>
      <box position="absolute" top={0} left={0} width="100%" height="100%" zIndex={100} {...backdrop} />
      <box
        ref={boxRef}
        position="absolute"
        top={top}
        left={leftOffset}
        width={modalWidth}
        zIndex={101}
        flexDirection="column"
        backgroundColor={theme.bgOverlay}
        {...borderProps("rounded")}
        borderColor={theme.borderOverlay}
      >
        {/* Input row */}
        <box
          height={1}
          paddingLeft={1}
          paddingRight={1}
          backgroundColor={theme.bgInput}
          flexDirection="row"
        >
          <text fg={theme.accent}>
            <strong>{glyphs.prompt} </strong>
          </text>
          <input
            flexGrow={1}
            focused
            value={query}
            placeholder={
              mode === "theme"
                ? "Color theme (Up/Down to preview, Enter to keep, Esc to cancel)"
                : mode === "search"
                  ? `Search your chat logs${glyphs.ellipsis}`
                  : mode === "channels"
                    ? `Search channels${glyphs.ellipsis} (${channelListKeys(channelServer?.canListSmall ?? false)})`
                  : mode === "menu" && initialMenu
                    ? `Actions for ${menuTitle(initialMenu, servers)}${glyphs.ellipsis}`
                  : mode === "mentions"
                    ? `Filter your mentions${glyphs.ellipsis} (Enter opens, Esc closes)`
                  : `Jump to buffer${glyphs.ellipsis} (> actions, / commands, @ users, ? help)`
            }
            {...inputColors()}
            onInput={setQuery}
            onSubmit={executeSelected}
          />
        </box>

        {/* Results list */}
        <box flexDirection="column" paddingTop={1} paddingBottom={0}>
          {header?.map((line, i) => (
            <box key={`header-${i}`} height={1} paddingLeft={2}>
              <text fg={i === 0 ? theme.accent : theme.fgMuted}>{truncate(line, rowWidth)}</text>
            </box>
          ))}
          {items.length === 0 ? (
            (note ?? ["No matching results"]).map((line, i) => (
              <box key={i} height={1} paddingLeft={2}>
                <text fg={theme.fgMuted}>{truncate(line, rowWidth)}</text>
              </box>
            ))
          ) : (
            visible.map((item, row) => {
              const isSel = firstRow + row === selectedIndex;
              const { label, detail } = fitRow(item, rowWidth);
              return (
                <Clickable
                  key={item.id}
                  height={1}
                  // A badge has its own spaces: see unreadBadge.
                  paddingRight={item.badge ? 0 : 1}
                  flexDirection="row"
                  justifyContent="space-between"
                  backgroundColor={isSel ? theme.bgOverlaySel : theme.bgOverlay}
                  hoverColor={isSel ? undefined : theme.bgOverlayHover}
                  // Only the left button: a right-click opens this menu on a nick (#27), and a
                  // second one over "Ban alice" must not ban her.
                  onMouseDown={(event) => {
                    if (event.button === MouseButton.LEFT) select(item);
                  }}
                >
                  {(hovered) => (
                    <>
                      <text>
                        <MatchLabel
                          label={label}
                          full={item.label}
                          highlights={item.highlights}
                          color={item.labelColor}
                          selected={isSel}
                          hovered={hovered}
                        />
                      </text>

                      <text>
                        {detail ? <span fg={theme.fgMuted}>{detail}</span> : null}
                        {item.hint ? (
                          <span fg={theme.cyan}> {item.hint}</span>
                        ) : null}
                        {item.badge ? <BadgeText badge={item.badge} surface={theme.bgOverlay} /> : null}
                      </text>
                    </>
                  )}
                </Clickable>
              );
            })
          )}
          {more > 0 ? (
            <box height={1} paddingLeft={2}>
              <text fg={theme.fgMuted}>{`${more} more, type to narrow the list`}</text>
            </box>
          ) : null}
          {scrolls && more === 0 ? (
            <box height={1} paddingLeft={2}>
              <text fg={theme.fgMuted}>{`${selectedIndex + 1} of ${items.length}${moreHits ? "+" : ""}`}</text>
            </box>
          ) : null}
        </box>
      </box>
    </>
  );
}
