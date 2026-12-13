import { CliRenderEvents } from "@opentui/core";
import {
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { isMentionsCommand, isReloadCommand, isSettingsCommand, listCommand, previewCommand, searchCommand } from "./irc/commands.ts";
import type { MentionRow } from "./irc/mentions.ts";
import { bufferKey, bufferWithLine, findBuffer } from "./irc/buffers.ts";
import type { IrcManager } from "./irc/manager.ts";
import { casemappingOf, STATUS_BUFFER } from "./irc/names.ts";
import { withActionUsed } from "./state.ts";
import { releaseNotesUrl, whatsNewLine } from "./version.ts";
import { applyTheme, theme, ThemeVersion } from "./theme.ts";
import type { ThemeEntry } from "./themes/index.ts";
import type { LogContext } from "./log/search.ts";
import { ChatPane, type ChatPaneHandle } from "./ui/ChatPane.tsx";
import { useGrowingWidth, type WidthSeen } from "./ui/useGrowingWidth.ts";
import { Drafts } from "./ui/drafts.ts";
import { ContextView } from "./ui/ContextView.tsx";
import { SettingsView } from "./ui/SettingsView.tsx";
import type { SettingsAccess } from "./clientSettings.ts";
import { Compact, isCompact, setWidthMethod } from "./ui/display.ts";
import { Nicklist, nicklistWidth } from "./ui/Nicklist.tsx";
import { type ChannelsOpen, Omnibox, recentKey } from "./ui/Omnibox.tsx";
import type { ContextMenu } from "./ui/menus.ts";
import { canListChannels } from "./ui/channelSearch.ts";
import { NICKLIST_MIN, panelLayout, panelsFit, SIDEBAR_MIN } from "./ui/panelWidths.ts";
import type { LogSearch } from "./ui/logSearch.ts";
import type { CopyText } from "./clipboard.ts";
import { Sidebar, sidebarWidth } from "./ui/Sidebar.tsx";
import { type HintClicks, StatusBar } from "./ui/StatusBar.tsx";
import { Welcome } from "./ui/Welcome.tsx";
import { useSelectionCopy } from "./ui/useSelectionCopy.ts";
import { type Action, LEADER_CLICK_TIMEOUT_MS, matches, PIN_ACTIONS, pinFor } from "./keys.ts";
import { cameAfterLeader, repeatAfterLeader, startLeader, stopLeader } from "./ui/leader.ts";
import { useKeys } from "./ui/useKeys.ts";
import type { AppDisplay, ChatMessage, ImageProtocol } from "./types.ts";
import type { FetchedImage, PreviewProxy } from "./images/fetchImage.ts";
import {
  ImageOverlay,
  ImagePreviewProvider,
  newestImageLink,
  NO_IMAGE_LINK_TEXT,
  PREVIEWS_OFF_TEXT,
} from "./ui/ImagePreview.tsx";

interface AppProps {
  manager: IrcManager;
  /** The settings the Client owns: the settings screen and /reload use them. */
  settings: SettingsAccess;
  /** Every theme the picker offers. */
  themes: ThemeEntry[];
  /** The theme in use when App mounts. index.tsx has applied it already. */
  initialThemeId: string;
  /** Called when the user keeps a theme in the picker, to save it. */
  onThemeChosen: (id: string) => void;
  /** The omnibox actions used last, from state.ts. */
  initialRecentActions: Record<string, number>;
  /** Called after an action is used, to save the new order. */
  onRecentActionsChanged: (recent: Record<string, number>) => void;
  /** Whether the sidebar shows only the Pinned and unread Buffers (Alt+H), from state.ts. */
  initialHideRead: boolean;
  /** Called when Alt+H or the omnibox turns that on or off, to save it. */
  onHideReadChanged: (on: boolean) => void;
  /** The Log that search reads, or why there is none. */
  logSearch: LogSearch;
  /** The display keys of the config. See AppDisplay. */
  display: AppDisplay;
  /**
   * Goes up when /reload changed the theme, the glyphs or the time format: App takes
   * `initialThemeId` again, and its memoized rows draw again.
   */
  styleVersion?: number;
  /** Puts text on the clipboard. See src/clipboard.ts. */
  copyText: CopyText;
  /**
   * The protocol image previews draw with, already chosen for tmux (see
   * imageProtocolFor). Left out: previews are off ("images.preview": "off").
   */
  imageProtocol?: ImageProtocol;
  /** DCC is on ("dcc": { "enabled": true }): the nick menu offers to send a file. */
  dcc?: boolean;
  /**
   * Opens a clicked link, from the "linkCommand" config key (see linkOpener). Left out,
   * a click on a link opens nothing, and the terminal's own Cmd+click is left.
   */
  openLink?: (href: string) => void;
  /** Downloads an image for the preview, through `proxy` if set. For tests: the real download when left out. */
  loadImage?: (href: string, signal: AbortSignal, proxy?: PreviewProxy) => Promise<FetchedImage>;
}

/**
 * The open omnibox. `key` changes each time it opens, so it starts fresh. `search` opens
 * it in search mode with that text; `hitId` selects that hit. `query` opens it in its
 * main mode with that text typed.
 */
interface OmniboxOpen {
  key: number;
  search?: string;
  /** Opens it with this text typed, such as "/" from the welcome screen. */
  query?: string;
  hitId?: number;
  /** Open on a Server's Channel list (Alt+L, /list). */
  channels?: ChannelsOpen;
  /** Open on the actions for what was right-clicked: a nick (#27), a sidebar row or a channel name (#497). */
  menu?: ContextMenu;
  /** Open on the color themes: Enter on "theme" in the settings. */
  themes?: boolean;
  /** Open on the Mentions list (Alt+M, /mentions), with row `mentionId` selected (#707). */
  mentions?: boolean;
  mentionId?: string;
}

/** How long after Ctrl+C on an empty input a second press quits, as in opencode. */
const QUIT_PRESS_MS = 5000;

/**
 * A search hit or a Mention opened from its list, and the list to go back to with Esc
 * (`back`): in a Context view, or in its real Buffer (#119), where its Line on screen is
 * highlighted. A jump ends when you send a line or go to another Buffer.
 */
type HitOpen = { back: Omit<OmniboxOpen, "key"> } & (
  | { kind: "context"; view: LogContext }
  | { kind: "jump"; serverId: string; buffer: string; lineId: string }
);

/** The keys of the chat view that run one action, in the order App checks them. */
const KEY_ACTIONS: Action[] = [
  "settings",
  "preview",
  "toggleSidebar",
  "toggleUserList",
  "toggleHideRead",
  "mentions",
  "listChannels",
  "closeBuffer",
];

export function App({
  manager,
  settings,
  themes,
  initialThemeId,
  onThemeChosen,
  initialRecentActions,
  onRecentActionsChanged,
  initialHideRead,
  onHideReadChanged,
  logSearch,
  display: { nickColumnMax, joinPart, lagThreshold, density, pasteConfirmLines, colorNamesInText },
  styleVersion,
  copyText,
  imageProtocol,
  dcc = false,
  openLink,
  loadImage,
}: AppProps) {
  const renderer = useRenderer();
  const { width, height } = useTerminalDimensions();
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [nicklistOpen, setNicklistOpen] = useState(true);
  const [omnibox, setOmnibox] = useState<OmniboxOpen | null>(null);
  // The settings screen, in the chat pane's place: /settings, Ctrl+X , or the omnibox.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  // The omnibox's "App: What's New in v0.3.0". With no way to open a link (over ssh,
  // with no "linkCommand"), the link goes in the buffer on screen, to click or copy.
  const openReleaseNotes = useCallback(
    (tag: string) => (openLink ? openLink(releaseNotesUrl(tag)) : manager.addNoticeHere(whatsNewLine(tag))),
    [openLink, manager],
  );
  const closeSettings = useCallback(() => setSettingsOpen(false), []);
  const omniboxOpen = omnibox !== null;
  const omniboxCount = useRef(0);
  const openOmnibox = useCallback((how: Omit<OmniboxOpen, "key"> = {}) => {
    omniboxCount.current += 1;
    setOmnibox({ key: omniboxCount.current, ...how });
  }, []);
  const [hit, setHit] = useState<HitOpen | null>(null);
  // The image link shown in the preview overlay. Nothing is downloaded until this is set.
  // `ask`: honk picked the link (/preview alone, or the preview key), so the box asks before it loads.
  // `proxy`: the proxy of the Server the link came from, so the image loads through it (#512).
  const [preview, setPreview] = useState<{ href: string; ask: boolean; proxy?: PreviewProxy } | null>(null);
  const previewOpen = preview !== null;
  const previewsOn = imageProtocol !== undefined;
  // The Lines of the Buffer on screen, for /preview alone. Set while rendering, below.
  const activeMessages = useRef<readonly ChatMessage[]>([]);
  // The Server whose Lines are on screen, for openPreview. Set while rendering, below.
  const shownServer = useRef<string | undefined>(undefined);
  /**
   * /preview, the preview key and a click on a placeholder: shows `href`, or the newest image link
   * here. The newest link may be anyone's, such as a flooder's, so the box then shows its
   * name and host and loads it only after Enter. The link belongs to the Server whose
   * Lines are on screen, also in a Context view of another Server's Log: the image loads
   * through its proxy, and never for an onion (#512) or a Server set to "off" (#545).
   */
  const openPreview = useCallback(
    (href?: string) => {
      if (!previewsOn) {
        manager.addNoticeHere(PREVIEWS_OFF_TEXT);
        return;
      }
      const route = manager.previewRoute(shownServer.current);
      if (route.kind === "off") {
        manager.addNoticeHere(route.why);
        return;
      }
      const shown = href ?? newestImageLink(activeMessages.current);
      if (!shown) {
        manager.addNoticeHere(NO_IMAGE_LINK_TEXT);
        return;
      }
      // The omnibox would still take keys under the box.
      setOmnibox(null);
      setPreview({ href: shown, ask: href === undefined, proxy: route.proxy });
    },
    [manager, previewsOn],
  );
  const closePreview = useCallback(() => setPreview(null), []);
  const mouse = renderer.useMouse;
  const context = hit?.kind === "context" ? hit : null;
  const jump = hit?.kind === "jump" ? hit : null;
  // The Context view unmounts the chat pane; this keeps its nick column for when it comes back.
  const nickColumnMemory = useRef<WidthSeen | null>(null);
  // The unsent text of each buffer. The settings and the Context view unmount the chat
  // pane; this keeps the text for when it comes back.
  const [drafts] = useState(() => new Drafts());
  // A buffer or server that goes away takes its draft with it.
  useEffect(() => drafts.prune(snapshot.servers), [drafts, snapshot.servers]);
  /** Ctrl+F and /search: the search mode of the omnibox, over whatever is on screen. */
  const openSearch = useCallback(
    (text: string) => {
      setHit(null);
      setSettingsOpen(false);
      openOmnibox({ search: text });
    },
    [openOmnibox],
  );
  /** Alt+M and /mentions: the Mentions list (#707). */
  const openMentions = useCallback(() => {
    setHit(null);
    setSettingsOpen(false);
    openOmnibox({ mentions: true });
  }, [openOmnibox]);
  const requestChannels = useCallback(
    (serverId: string, opts: { includeSmall?: boolean; ifStale?: boolean }) => manager.requestChannelList(serverId, opts),
    [manager],
  );
  /** Enter in the Channel list. */
  const joinListedChannel = useCallback(
    (serverId: string, channel: string) => {
      setHit(null);
      setSettingsOpen(false);
      manager.openChannel(serverId, channel);
    },
    [manager],
  );
  /**
   * Alt+L and /list: the Channel list of a Server, with `words` typed. False for a
   * Server with no host to ask (the welcome screen, the demo).
   */
  const openChannels = useCallback(
    (serverId: string, words: string): boolean => {
      if (!canListChannels(manager.getSnapshot().servers.find((s) => s.id === serverId))) return false;
      setHit(null);
      setSettingsOpen(false);
      manager.requestChannelList(serverId, { ifStale: true });
      openOmnibox({ channels: { serverId, words } });
      return true;
    },
    [manager, openOmnibox],
  );
  const [recentKeys, setRecentKeys] = useState<string[]>([]);
  const [themeId, setThemeId] = useState(initialThemeId);
  const [themeVersion, setThemeVersion] = useState(0);
  // /reload changed the theme, the glyphs or the time format (index.tsx applied them).
  const drawnStyle = useRef(styleVersion);
  useEffect(() => {
    if (drawnStyle.current === styleVersion) return;
    drawnStyle.current = styleVersion;
    setThemeId(initialThemeId);
    setThemeVersion((v) => v + 1);
  }, [styleVersion, initialThemeId]);
  const [recentActions, setRecentActions] = useState(initialRecentActions);
  // The latest value, so two actions used before a re-render both count.
  const recentActionsRef = useRef(initialRecentActions);
  const actionUsed = useCallback(
    (key: string) => {
      const next = withActionUsed(recentActionsRef.current, key);
      recentActionsRef.current = next;
      setRecentActions(next);
      onRecentActionsChanged(next);
    },
    [onRecentActionsChanged],
  );

  // Measure text as the renderer does. The width method comes from the terminal's
  // answers, which can arrive after the first frame. When it changes, the theme
  // version makes memoized components cut and pad their text again.
  useEffect(() => {
    const sync = () => {
      if (setWidthMethod(renderer.widthMethod)) setThemeVersion((v) => v + 1);
    };
    sync();
    renderer.on(CliRenderEvents.CAPABILITIES, sync);
    return () => {
      renderer.off(CliRenderEvents.CAPABILITIES, sync);
    };
  }, [renderer]);

  // Copies the colors into the shared `theme` object, then re-renders. The
  // version tells memoized components to render again too.
  const previewTheme = useCallback(
    (id: string) => {
      const entry = themes.find((t) => t.id === id);
      if (!entry) return;
      applyTheme(entry.theme);
      setThemeVersion((v) => v + 1);
    },
    [themes],
  );
  const chooseTheme = useCallback(
    (id: string) => {
      previewTheme(id);
      setThemeId(id);
      onThemeChosen(id);
    },
    [previewTheme, onThemeChosen],
  );

  useEffect(() => {
    if (!snapshot.active) return;
    const key = recentKey(snapshot.active.serverId, snapshot.active.buffer);
    setRecentKeys((prev) => [key, ...prev.filter((k) => k !== key)].slice(0, 20));
  }, [snapshot.active?.serverId, snapshot.active?.buffer]);

  // Copies selected text. See useSelectionCopy.
  const copied = useSelectionCopy(copyText);

  // Ctrl+C on an empty input: a second press within QUIT_PRESS_MS quits.
  const chatPane = useRef<ChatPaneHandle>(null);
  const [quitPending, setQuitPending] = useState(false);
  useEffect(() => {
    if (!quitPending) return;
    const timer = setTimeout(() => setQuitPending(false), QUIT_PRESS_MS);
    return () => clearTimeout(timer);
  }, [quitPending]);
  // A copy shows its own notice, and a Ctrl+C after it asks again. StatusBar puts
  // the quit notice first, so without this the copy notice would not show.
  useEffect(() => {
    if (copied) setQuitPending(false);
  }, [copied]);

  // index.tsx disconnects and exits once the renderer has closed: see its "destroy" listener.
  const quit = useCallback(() => renderer.destroy(), [renderer]);

  // /reload is the Client's: it reloads its own settings, then the Core's, wherever you
  // run it from. The one line it says goes to the Buffer you are in.
  const reload = useCallback(() => {
    for (const line of settings.reload()) manager.addNoticeHere(line.text, line.kind);
  }, [manager, settings]);
  // Stable handlers, so memoized children (Nicklist, the Omnibox item list) skip work.
  // The buffer the chat pane shows. The manager switches at once, and the pane only when
  // React draws the switch, so a key right after a switch can reach the old buffer's input.
  const shownActive = useRef(snapshot.active);
  shownActive.current = snapshot.active;
  const submit = useCallback(
    (value: string): "refused" | void => {
      const words = searchCommand(value);
      if (words !== undefined) return openSearch(words);
      if (isMentionsCommand(value)) return openMentions();
      if (isSettingsCommand(value)) return openSettings();
      const previewUrl = previewCommand(value);
      if (previewUrl !== undefined) return openPreview(previewUrl || undefined);
      const listWords = listCommand(value);
      const serverId = manager.getSnapshot().active?.serverId;
      if (listWords !== undefined && serverId && openChannels(serverId, listWords)) return;
      // You are working in the Buffer now: Esc no longer goes back to the results.
      setHit(null);
      setSettingsOpen(false);
      if (isReloadCommand(value)) return reload();
      // Enter on the text of a buffer you just left is refused: the text stays that
      // buffer's draft and never goes to the buffer you went to.
      const result = manager.handleInput(value, shownActive.current);
      if (result === "quit") return quit();
      return result;
    },
    [manager, reload, quit, openSearch, openMentions, openChannels, openPreview, openSettings],
  );
  // A server picked on the welcome screen opens its channel list once it logs in, unless
  // it joins a channel or the omnibox is open by then.
  const omniboxOpenRef = useRef(omniboxOpen);
  omniboxOpenRef.current = omniboxOpen;
  const runFromWelcome = useCallback(
    (line: string, nick: string) =>
      manager.runFromWelcome(line, nick, (serverId) => {
        if (!omniboxOpenRef.current) openChannels(serverId, "");
      }),
    [manager, openChannels],
  );
  const runCommandOn = useCallback(
    (serverId: string, command: string, buffer?: string) => {
      if (isReloadCommand(command)) return reload();
      if (manager.runCommandOn(serverId, command, buffer) === "quit") quit();
    },
    [manager, reload, quit],
  );
  /** The nick menu's "Treat as a bridge" (#769): the change shows at once, then where it was saved. */
  const setBridges = useCallback(
    (serverId: string, list: string[]) => {
      for (const line of manager.setBridgeList(serverId, list)) manager.addNoticeHere(line.text, line.kind);
    },
    [manager],
  );
  const setPinned = useCallback(
    (serverId: string, buf: string, pinned: boolean) =>
      void (pinned ? manager.pin(serverId, buf) : manager.unpin(serverId, buf)),
    [manager],
  );
  const movePin = useCallback(
    (serverId: string, buf: string, delta: 1 | -1) => manager.movePin(serverId, buf, delta),
    [manager],
  );
  // Going to a buffer leaves a Context view, and ends a jump.
  const selectBuffer = useCallback(
    (serverId: string, buf: string) => {
      setHit(null);
      setSettingsOpen(false);
      manager.setActive(serverId, buf);
    },
    [manager],
  );
  const openDm = useCallback(
    (serverId: string, nick: string) => {
      setHit(null);
      setSettingsOpen(false);
      manager.openDm(serverId, nick);
    },
    [manager],
  );
  // A Log Line in an open Buffer shows in that Buffer; any other, in a Context view.
  const openLogHit = useCallback(
    (id: number, back: Omit<OmniboxOpen, "key">) => {
      const view = "off" in logSearch ? undefined : logSearch.context(id);
      if (!view) return;
      const line = view.lines[view.match];
      const opened = line && manager.openLogLine(view.serverId, view.buffer, line);
      setSettingsOpen(false);
      setHit(opened ? { kind: "jump", serverId: view.serverId, ...opened, back } : { kind: "context", view, back });
    },
    [logSearch, manager],
  );
  const openHit = useCallback((id: number, query: string) => openLogHit(id, { search: query, hitId: id }), [openLogHit]);
  const listMentions = useCallback(() => manager.mentions(), [manager]);
  /**
   * Enter on a Mention: a DM opens with its unread lines under the divider. A Mention
   * shows in its open Buffer when it is there, and otherwise as a search hit does.
   */
  const openMention = useCallback(
    (row: MentionRow) => {
      const back = { mentions: true, mentionId: row.id };
      if (row.kind === "dm") return selectBuffer(row.serverId, row.buffer);
      const server = manager.getSnapshot().servers.find((s) => s.id === row.serverId);
      const shown = server && row.lineId ? bufferWithLine(server, row.buffer, row.lineId) : undefined;
      if (shown && row.lineId) {
        setSettingsOpen(false);
        manager.setActive(row.serverId, shown);
        setHit({ kind: "jump", serverId: row.serverId, buffer: shown, lineId: row.lineId, back });
      } else if (row.logId !== undefined) {
        openLogHit(row.logId, back);
      } else if (findBuffer(server, row.buffer)) {
        // No Log, and the Line left memory after the list opened: its Buffer at least.
        selectBuffer(row.serverId, row.buffer);
      }
    },
    [manager, openLogHit, selectBuffer],
  );
  // Esc in a Context view or after a jump: the list again, the row still selected.
  const closeHit = useCallback(() => {
    if (!hit) return;
    setHit(null);
    setSettingsOpen(false);
    openOmnibox(hit.back);
  }, [hit, openOmnibox]);
  const typed = useCallback((text: string) => manager.typed(text), [manager]);
  const pasteLines = useCallback(
    (lines: string[]) => {
      setHit(null);
      setSettingsOpen(false);
      manager.sendLines(lines);
    },
    [manager],
  );
  // A paste of more than pasteConfirmLines lines asks first, with the messages it makes.
  const confirmPaste = useCallback(
    (lines: string[]) =>
      pasteConfirmLines > 0 && lines.length > pasteConfirmLines ? manager.pasteMessages(lines) : undefined,
    [manager, pasteConfirmLines],
  );
  // A Mac terminal that types "\u00ac" for Option+L: say why once per run, not at each press.
  const optionHintShown = useRef(false);
  const optionHint = useCallback(
    (hint: string) => {
      if (optionHintShown.current) return;
      manager.addNoticeHere(hint);
      optionHintShown.current = true;
    },
    [manager],
  );
  const closeOmnibox = useCallback(() => setOmnibox(null), []);
  const pickTheme = useCallback(() => openOmnibox({ themes: true }), [openOmnibox]);
  const settingsContext = useMemo(() => ({ themes }), [themes]);
  const toggleSidebar = useCallback(() => setSidebarOpen((v) => !v), []);
  const toggleNicklist = useCallback(() => setNicklistOpen((v) => !v), []);
  const [hideRead, setHideRead] = useState(() => {
    // The manager walks and closes Buffers in sidebar order. It gets each change at once,
    // so a key right after Alt+H, before a re-render, already sees it.
    manager.setSidebarHideRead(initialHideRead);
    return initialHideRead;
  });
  const changeHideRead = useCallback(
    (on: boolean) => {
      manager.setSidebarHideRead(on);
      setHideRead(on);
      onHideReadChanged(on);
    },
    [manager, onHideReadChanged],
  );
  // The manager has the latest value, so two presses before a re-render both count.
  const toggleHideRead = useCallback(() => changeHideRead(!manager.isHidingRead()), [manager, changeHideRead]);
  const showAllBuffers = useCallback(() => changeHideRead(false), [changeHideRead]);

  // The leader key works in the chat view only. Leaving it stops a leader that waits
  // or repeats, so the omnibox, the welcome screen and the other views never get the
  // key after it.
  const chatView = !omniboxOpen && !previewOpen && !context && !settingsOpen && snapshot.servers.length > 0;
  useEffect(() => {
    if (!chatView) stopLeader();
  }, [chatView]);
  useEffect(() => stopLeader, []);

  // What a key does, also run by a click on its hint in the status bar (hintClicks).
  const runAction = (action: Action): void => {
    const pin = PIN_ACTIONS.indexOf(action as (typeof PIN_ACTIONS)[number]);
    if (pin !== -1) return manager.selectPin(pin + 1);
    switch (action) {
      case "omnibox":
        if (omniboxOpen) setOmnibox(null);
        else openOmnibox();
        return;
      case "search":
        return openSearch("");
      case "settings":
        return openSettings();
      case "preview":
        return openPreview();
      case "toggleSidebar":
        return toggleSidebar();
      // Alt+U, not Ctrl+U: Ctrl+U clears the input line, as in a shell.
      case "toggleUserList":
        return toggleNicklist();
      case "toggleHideRead":
        return toggleHideRead();
      case "mentions":
        return openMentions();
      case "listChannels": {
        const serverId = snapshot.active?.serverId;
        if (serverId) openChannels(serverId, "");
        return;
      }
      // Alt+W, not Ctrl+W: Ctrl+W deletes a word in the input, as in a shell.
      case "closeBuffer":
        return manager.closeActive();
      case "previousBuffer":
        return manager.cycleBuffer(-1);
      case "nextBuffer":
        return manager.cycleBuffer(1);
      case "leader":
        return startLeader();
    }
  };
  // A click on a key hint in the status bar, for people without a keyboard: it does
  // what the key does, but starts no repeat after the leader (no key to repeat). Like
  // the key after the leader, it ends the leader's wait first, and "Esc cancel" does
  // only that. "^X more" waits longer than the key. In the settings and the Context
  // view, which take their own keys, only ^O and ^F work, as their keys do.
  const hintClicks: HintClicks = {
    runs: (action) => chatView || action === "omnibox" || action === "search",
    run: (action) => {
      stopLeader();
      if (action === "leader") startLeader(LEADER_CLICK_TIMEOUT_MS);
      else if (action !== "cancel") runAction(action);
    },
  };

  useKeys((key) => {
    // The key right after the leader ends the wait, whatever the key does.
    const afterLeader = cameAfterLeader(key);
    if (afterLeader) stopLeader();
    if (key.ctrl && key.name === "c") {
      // With the omnibox open, Ctrl+C closes it, as in fzf: people press it to cancel,
      // and quitting would drop every server. The image preview closes on any key itself.
      if (previewOpen) return false;
      if (omniboxOpen) setOmnibox(null);
      // With text in the input, Ctrl+C clears it, and Up brings the text back. With
      // none, it asks for a second press in a row: one stray Ctrl+C must not drop
      // every server. With no servers there is nothing to drop, and no status bar.
      // A paste puts text in with no key press, so the hint ends here too.
      else if (chatPane.current?.putAway()) setQuitPending(false);
      else if (quitPending || snapshot.servers.length === 0) quit();
      else setQuitPending(true);
      return true;
    }
    // Any other key in between: the next Ctrl+C asks again.
    if (quitPending) setQuitPending(false);
    // The image preview takes every other key: any key closes it.
    if (previewOpen) return false;
    // Right after the leader, only the keys after it count, such as "<leader>w".
    const is = (action: Action) => matches(key, action, afterLeader);
    if (is("omnibox") || is("search")) {
      runAction(is("omnibox") ? "omnibox" : "search");
      return true;
    }
    // The Context view and the settings take their own keys (Esc, scrolling).
    if (omniboxOpen || context || settingsOpen) return false;

    if (chatView && !afterLeader && is("leader")) {
      startLeader();
      return true;
    }
    const action = KEY_ACTIONS.find(is);
    if (action) {
      runAction(action);
      return true;
    }
    // The pins, in the order the sidebar shows them.
    const pin = pinFor(key, afterLeader);
    if (pin !== undefined) {
      manager.selectPin(pin);
      return true;
    }
    // Ctrl+X Up, then Up alone for a moment: see repeatAfterLeader.
    if (is("previousBuffer") || is("nextBuffer")) {
      runAction(is("previousBuffer") ? "previousBuffer" : "nextBuffer");
      if (afterLeader) repeatAfterLeader(key);
      return true;
    }
    // Ctrl+P / Ctrl+N belong to the input (sent-line history, as in readline).

    // A key after the leader is used up, also when it does nothing, such as Esc: it
    // must not type into the input. opencode does the same.
    return afterLeader;
  }, { afterLeader: true });

  const activeServer = snapshot.active
    ? snapshot.servers.find((s) => s.id === snapshot.active!.serverId)
    : snapshot.servers[0];

  const activeBuffer =
    findBuffer(activeServer, snapshot.active?.buffer ?? STATUS_BUFFER);
  activeMessages.current = activeBuffer?.messages ?? [];
  const activeId = snapshot.active?.serverId;
  const activeName = snapshot.active?.buffer;
  // The active Buffer holds a key ("#rust"), a jump the Buffer's name ("#Rust").
  const onActive = (b: { serverId: string; buffer: string }) =>
    b.serverId === activeId &&
    activeServer !== undefined &&
    activeName !== undefined &&
    bufferKey(activeServer, b.buffer) === bufferKey(activeServer, activeName);
  const jumpHere = jump !== null && onActive(jump);
  // Going to another Buffer any way (Alt+Up, a /join) ends the jump. Only on a change of
  // Buffer: the switch to the jump's own Buffer may reach the snapshot after the jump.
  useEffect(() => {
    setHit((h) => (h?.kind === "jump" && !onActive(h) ? null : h));
  }, [activeId, activeName]);
  // A new object for each jump, so the chat pane scrolls to it again.
  const jumpShown = useMemo(
    () => (jumpHere ? { lineId: jump.lineId, onBack: closeHit } : undefined),
    [jumpHere, jump, closeHit],
  );
  const activeServerId = activeServer?.id;
  // An onion Server (#512), or one set to "off" (#545): its placeholders say that previews
  // are off there. In a Context view, the Server is the one whose Log it shows.
  shownServer.current = context ? context.view.serverId : activeServerId;
  const previewsOffHere = previewsOn && manager.previewRoute(shownServer.current).kind === "off";
  const selectUser = useCallback(
    (nick: string) => {
      if (activeServerId) manager.openDm(activeServerId, nick);
    },
    [manager, activeServerId],
  );
  /**
   * A right-click on a nick in the Buffer on screen: the omnibox with its actions (#27).
   * It reads the Buffer at the click, so it stays the same function across a switch and
   * the memoized user list rows do not render again.
   */
  const nickMenu = useCallback(
    (nick: string, relay?: string) => {
      const on = manager.getSnapshot().active;
      if (on) openOmnibox({ menu: { kind: "nick", ...on, nick, ...(relay && { relay }) } });
    },
    [manager, openOmnibox],
  );
  /** A right-click on a sidebar row, a server's row being its *status: its actions (#497). */
  const bufferMenu = useCallback(
    (serverId: string, buffer: string) => openOmnibox({ menu: { kind: "buffer", serverId, buffer } }),
    [openOmnibox],
  );
  /** A right-click on a channel name in the chat on screen: its actions, or Join it (#497). */
  const channelMenu = useCallback(
    (channel: string) => {
      const on = manager.getSnapshot().active;
      if (on) openOmnibox({ menu: { kind: "channel", serverId: on.serverId, channel } });
    },
    [manager, openOmnibox],
  );
  const joinChannel = useCallback(
    (channel: string) => {
      if (activeServerId) manager.openChannel(activeServerId, channel);
    },
    [manager, activeServerId],
  );
  const loadOlder = () =>
    activeServerId && activeBuffer ? manager.loadOlder(activeServerId, activeBuffer.name) : 0;
  const completeChannel = () =>
    activeServerId ? manager.requestChannelList(activeServerId, { ifMissing: true }) : undefined;

  // The panels fit the names in them. The theme version changes when the width
  // method does, and then names are measured again.
  const wantedSidebar = useMemo(
    () => sidebarWidth(snapshot.servers, snapshot.pins),
    [snapshot.servers, snapshot.pins, themeVersion],
  );
  const users = activeBuffer?.kind === "channel" ? activeBuffer.users : undefined;
  const fittedNicklist = useMemo(() => (users ? nicklistWidth(users) : 0), [users, themeVersion]);
  // Like the nick column, the user list only grows while a buffer is on screen,
  // so the chat text does not wrap again each time someone with a long nick leaves.
  // A new theme version starts over, as the nicks were measured again.
  const wantedNicklist = useGrowingWidth(
    `${activeServerId ?? ""}:${activeBuffer?.name ?? ""}:${themeVersion}`,
    fittedNicklist,
  );
  // DMs and *status have no user list, so the panel would only show "No users".
  const nicklistWanted = nicklistOpen && users !== undefined && !context && !settingsOpen;
  const layout = panelLayout(width, {
    sidebar: sidebarOpen ? wantedSidebar : undefined,
    nicklist: nicklistWanted ? wantedNicklist : undefined,
  });
  const showSidebar = layout.sidebar > 0;
  const showNicklist = layout.nicklist > 0;
  const chatWidth = layout.chat;
  // For the status bar hints: whether a toggle would show the panel.
  // The layout shrinks a panel down to its minimum before it hides it.
  const sidebarFits = panelsFit(width, SIDEBAR_MIN);
  const nicklistFits =
    users !== undefined && panelsFit(width, NICKLIST_MIN, showSidebar ? SIDEBAR_MIN : 0);

  // With no servers, the welcome screen takes the window: no sidebar, no status bar.
  const welcomeShown = snapshot.servers.length === 0 && !context && !settingsOpen;

  return (
    <ThemeVersion.Provider value={themeVersion}>
      <Compact.Provider value={isCompact(density, height)}>
      <ImagePreviewProvider open={previewsOn ? openPreview : undefined} mouse={mouse} offHere={previewsOffHere}>
      <box
        flexDirection="column"
        width="100%"
        height="100%"
        backgroundColor={theme.bgBase}
      >
        {welcomeShown ? (
          <Welcome
            nick={manager.welcomeNick()}
            width={width}
            height={height}
            focused={!omniboxOpen && !previewOpen}
            configFile={settings.configFileShown()}
            notices={snapshot.notices}
            onRun={runFromWelcome}
            onCommand={(typed) => openOmnibox({ query: typed })}
          />
        ) : (
          <>
            <box flexDirection="row" flexGrow={1} width="100%">
              {showSidebar && (
                <Sidebar
                  width={layout.sidebar}
                  servers={snapshot.servers}
                  active={snapshot.active}
                  pins={snapshot.pins}
                  hideRead={hideRead}
                  onShowAll={showAllBuffers}
                  onSelect={selectBuffer}
                  onConnectServer={(serverId) =>
                    void manager.connectServer(serverId)
                  }
                  onClose={(serverId, buf) => void manager.closeSoftly(serverId, buf)}
                  onSetPinned={setPinned}
                  onMenu={bufferMenu}
                />
              )}

              {settingsOpen ? (
                <SettingsView
                  settings={settings}
                  context={settingsContext}
                  height={height}
                  width={chatWidth}
                  focused={!omniboxOpen && !previewOpen}
                  onClose={closeSettings}
                  onPickTheme={pickTheme}
                />
              ) : context ? (
                <ContextView
                  context={context.view}
                  focused={!omniboxOpen && !previewOpen}
                  paneWidth={chatWidth}
                  onBack={closeHit}
                  backTo={context.back.mentions ? "mentions" : "results"}
                  nickColumnMax={nickColumnMax}
                  server={snapshot.servers.find((s) => s.id === context.view.serverId)}
                />
              ) : (
              <ChatPane
                ref={chatPane}
                server={activeServer}
                buffer={activeBuffer}
                inputFocused={!omniboxOpen && !previewOpen}
                paneWidth={chatWidth}
                onSubmit={submit}
                onPasteLines={pasteLines}
                onTyped={typed}
                confirmPaste={confirmPaste}
                onSelectUser={selectUser}
                onNickMenu={nickMenu}
                onChannelMenu={channelMenu}
                onJoinChannel={joinChannel}
                onCompleteChannel={completeChannel}
                onOpenLink={openLink}
                onLoadOlder={loadOlder}
                onOptionHint={optionHint}
                nickColumnMax={nickColumnMax}
                nickColumnMemory={nickColumnMemory}
                drafts={drafts}
                joinPart={joinPart}
                colorNamesInText={colorNamesInText}
                jump={jumpShown}
              />
              )}

              {showNicklist && (
                <Nicklist
                  width={layout.nicklist}
                  users={activeBuffer!.users}
                  myNick={activeServer?.nick ?? ""}
                  myAway={activeServer?.away !== undefined}
                  casemapping={casemappingOf(activeServer)}
                  onSelectUser={selectUser}
                  onNickMenu={nickMenu}
                />
              )}
            </box>

            <StatusBar
              server={activeServer}
              width={width}
              sidebarFits={sidebarFits}
              nicklistFits={nicklistFits}
              pinCount={snapshot.pins.length}
              update={snapshot.update}
              copied={copied}
              quitPending={quitPending}
              lagThreshold={lagThreshold}
              onHint={hintClicks}
            />
          </>
        )}

        {omnibox && (
          <Omnibox
            key={omnibox.key}
            initialSearch={omnibox.search}
            initialQuery={omnibox.query}
            initialHitId={omnibox.hitId}
            initialChannels={omnibox.channels}
            initialMenu={omnibox.menu}
            initialThemes={omnibox.themes}
            initialMentions={omnibox.mentions}
            initialMentionId={omnibox.mentionId}
            mentions={listMentions}
            onOpenMention={openMention}
            dcc={dcc}
            onRequestChannels={requestChannels}
            onJoinChannel={joinListedChannel}
            logSearch={logSearch}
            onOpenHit={openHit}
            servers={snapshot.servers}
            active={snapshot.active}
            pins={snapshot.pins}
            onSetPinned={setPinned}
            onMovePin={movePin}
            recentKeys={recentKeys}
            width={width}
            height={height}
            onClose={closeOmnibox}
            onSelectBuffer={selectBuffer}
            onOpenDm={openDm}
            onRunCommand={submit}
            onRunCommandOn={runCommandOn}
            onSetBridges={setBridges}
            onToggleSidebar={toggleSidebar}
            onToggleNicklist={toggleNicklist}
            hideRead={hideRead}
            onToggleHideRead={toggleHideRead}
            themes={themes}
            themeId={themeId}
            onPreviewTheme={previewTheme}
            onChooseTheme={chooseTheme}
            onOpenSettings={openSettings}
            recentActions={recentActions}
            onActionUsed={actionUsed}
            newRelease={snapshot.update?.latest}
            onOpenReleaseNotes={openReleaseNotes}
          />
        )}

        {preview && imageProtocol && (
          <ImageOverlay
            key={preview.href}
            href={preview.href}
            ask={preview.ask}
            protocol={imageProtocol}
            load={loadImage}
            screenWidth={width}
            screenHeight={height}
            onClose={closePreview}
            proxy={preview.proxy}
          />
        )}
      </box>
      </ImagePreviewProvider>
      </Compact.Provider>
    </ThemeVersion.Provider>
  );
}
