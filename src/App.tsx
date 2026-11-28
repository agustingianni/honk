import { CliRenderEvents } from "@opentui/core";
import {
  useKeyboard,
  useRenderer,
  useTerminalDimensions,
} from "@opentui/react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { searchCommand } from "./irc/commands.ts";
import type { CopyResult, CopyText } from "./clipboard.ts";
import type { IrcManager } from "./irc/manager.ts";
import { casemappingOf, STATUS_BUFFER } from "./irc/names.ts";
import { withActionUsed } from "./state.ts";
import { applyTheme, theme, ThemeVersion } from "./theme.ts";
import type { ThemeEntry } from "./themes/index.ts";
import type { LogContext } from "./log/search.ts";
import { ChatPane } from "./ui/ChatPane.tsx";
import { ContextView } from "./ui/ContextView.tsx";
import { setWidthMethod } from "./ui/display.ts";
import { Nicklist } from "./ui/Nicklist.tsx";
import { Omnibox, recentKey } from "./ui/Omnibox.tsx";
import {
  NICKLIST_MIN,
  nicklistWidth,
  panelLayout,
  panelsFit,
  SIDEBAR_MIN,
  sidebarWidth,
} from "./ui/panelWidths.ts";
import type { LogSearch } from "./ui/logSearch.ts";
import { Sidebar } from "./ui/Sidebar.tsx";
import { StatusBar } from "./ui/StatusBar.tsx";
import { useSelectionCopy } from "./ui/useSelectionCopy.ts";

/** How long the status line shows "Copied". */
const COPY_NOTICE_MS = 2000;

const COPY_NOTICES: Record<CopyResult, string> = {
  copied: "Copied",
  // Over SSH: the terminal may still ignore it, and honk cannot tell.
  sent: "Sent to the terminal clipboard",
  failed: "Could not copy",
};

interface AppProps {
  manager: IrcManager;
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
  /** The Log that search reads, or why there is none. */
  logSearch: LogSearch;
  /** The most cells the nick column in the chat takes, from the config. */
  nickColumnMax: number;
  /** Puts text on the clipboard. See src/clipboard.ts. */
  copyText: CopyText;
}

/**
 * The open omnibox. `key` changes each time it opens, so it starts fresh. `search` opens
 * it in search mode with that text; `hitId` selects that hit.
 */
interface OmniboxOpen {
  key: number;
  search?: string;
  hitId?: number;
}

/** A Context view on screen, and the search it came from, to go back to. */
interface ContextOpen {
  view: LogContext;
  query: string;
  hitId: number;
}

export function App({
  manager,
  themes,
  initialThemeId,
  onThemeChosen,
  initialRecentActions,
  onRecentActionsChanged,
  logSearch,
  nickColumnMax,
  copyText,
}: AppProps) {
  const renderer = useRenderer();
  const { width } = useTerminalDimensions();
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [nicklistOpen, setNicklistOpen] = useState(true);
  const [omnibox, setOmnibox] = useState<OmniboxOpen | null>(null);
  const omniboxOpen = omnibox !== null;
  const omniboxCount = useRef(0);
  const openOmnibox = useCallback((how: Omit<OmniboxOpen, "key"> = {}) => {
    omniboxCount.current += 1;
    setOmnibox({ key: omniboxCount.current, ...how });
  }, []);
  const [context, setContext] = useState<ContextOpen | null>(null);
  /** Ctrl+F and /search: the search mode of the omnibox, over whatever is on screen. */
  const openSearch = useCallback(
    (text: string) => {
      setContext(null);
      openOmnibox({ search: text });
    },
    [openOmnibox],
  );
  const [recentKeys, setRecentKeys] = useState<string[]>([]);
  const [themeId, setThemeId] = useState(initialThemeId);
  const [themeVersion, setThemeVersion] = useState(0);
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

  const quit = useCallback(() => {
    manager.disconnectAll();
    renderer.destroy();
    process.exit(0);
  }, [manager, renderer]);

  // A short message in the status line after a copy.
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);
  const showCopyNotice = useCallback((result: CopyResult) => {
    clearTimeout(noticeTimer.current);
    setCopyNotice(COPY_NOTICES[result]);
    noticeTimer.current = setTimeout(() => setCopyNotice(null), COPY_NOTICE_MS);
  }, []);

  const copyOnRelease = useSelectionCopy(copyText, showCopyNotice);

  // Stable handlers, so memoized children (Nicklist, the Omnibox item list) skip work.
  const submit = useCallback(
    (value: string) => {
      const words = searchCommand(value);
      if (words !== undefined) openSearch(words);
      else if (manager.handleInput(value) === "quit") quit();
    },
    [manager, quit, openSearch],
  );
  const runCommandOn = useCallback(
    (serverId: string, command: string) => {
      if (manager.runCommandOn(serverId, command) === "quit") quit();
    },
    [manager, quit],
  );
  // Going to a buffer leaves a Context view.
  const selectBuffer = useCallback(
    (serverId: string, buf: string) => {
      setContext(null);
      manager.setActive(serverId, buf);
    },
    [manager],
  );
  const openDm = useCallback(
    (serverId: string, nick: string) => {
      setContext(null);
      manager.openDm(serverId, nick);
    },
    [manager],
  );
  const openHit = useCallback(
    (id: number, query: string) => {
      const view = "off" in logSearch ? undefined : logSearch.context(id);
      if (view) setContext({ view, query, hitId: id });
    },
    [logSearch],
  );
  // Esc in a Context view: the results again, the hit still selected.
  const closeContext = useCallback(() => {
    if (!context) return;
    setContext(null);
    openOmnibox({ search: context.query, hitId: context.hitId });
  }, [context, openOmnibox]);
  const pasteLines = useCallback(
    (lines: string[]) => manager.sendLines(lines),
    [manager],
  );
  const closeOmnibox = useCallback(() => setOmnibox(null), []);
  const toggleSidebar = useCallback(() => setSidebarOpen((v) => !v), []);
  const toggleNicklist = useCallback(() => setNicklistOpen((v) => !v), []);

  useKeyboard((key) => {
    // A Ctrl+C that copied the selected text, or an Esc that cleared it. See useSelectionCopy.
    if (key.defaultPrevented) return;
    if (key.ctrl && key.name === "c") {
      quit();
      return;
    }
    if (key.ctrl && key.name === "k") {
      if (omniboxOpen) setOmnibox(null);
      else openOmnibox();
      return;
    }
    if (key.ctrl && key.name === "f") {
      openSearch("");
      return;
    }
    // The Context view takes its own keys (Esc, scrolling).
    if (omniboxOpen || context) return;

    if (key.ctrl && key.name === "b") {
      setSidebarOpen((v) => !v);
      return;
    }
    // Alt+U, not Ctrl+U: Ctrl+U clears the input line, as in a shell.
    if ((key.meta || key.option) && key.name === "u") {
      setNicklistOpen((v) => !v);
      return;
    }
    if ((key.meta || key.option) && key.name === "up") {
      manager.cycleBuffer(-1);
      return;
    }
    if ((key.meta || key.option) && key.name === "down") {
      manager.cycleBuffer(1);
    }
    // Ctrl+P / Ctrl+N belong to the input (sent-line history, as in readline).
  });

  const activeServer = snapshot.active
    ? snapshot.servers.find((s) => s.id === snapshot.active!.serverId)
    : snapshot.servers[0];

  const activeBuffer =
    activeServer?.buffers[snapshot.active?.buffer ?? STATUS_BUFFER];
  const activeServerId = activeServer?.id;
  const selectUser = useCallback(
    (nick: string) => {
      if (activeServerId) manager.openDm(activeServerId, nick);
    },
    [manager, activeServerId],
  );
  const joinChannel = useCallback(
    (channel: string) => {
      if (activeServerId) manager.openChannel(activeServerId, channel);
    },
    [manager, activeServerId],
  );
  const loadOlder = () =>
    activeServerId && activeBuffer ? manager.loadOlder(activeServerId, activeBuffer.name) : 0;

  // The panels fit the names in them. The theme version changes when the width
  // method does, and then names are measured again.
  const wantedSidebar = useMemo(() => sidebarWidth(snapshot.servers), [snapshot.servers, themeVersion]);
  const users = activeBuffer?.kind === "channel" ? activeBuffer.users : undefined;
  const wantedNicklist = useMemo(() => (users ? nicklistWidth(users) : 0), [users, themeVersion]);
  // DMs and *status have no user list, so the panel would only show "No users".
  const nicklistWanted = nicklistOpen && users !== undefined && !context;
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

  return (
    <ThemeVersion.Provider value={themeVersion}>
      <box
        flexDirection="column"
        width="100%"
        height="100%"
        backgroundColor={theme.bgBase}
        // Mouse events bubble up to here, so a selection anywhere is copied.
        onMouseUp={copyOnRelease}
      >
        <box flexDirection="row" flexGrow={1} width="100%">
          {showSidebar && (
            <Sidebar
              width={layout.sidebar}
              servers={snapshot.servers}
              active={snapshot.active}
              onSelect={selectBuffer}
              onConnectServer={(serverId) =>
                void manager.connectServer(serverId, { manual: true })
              }
            />
          )}

          {context ? (
            <ContextView
              context={context.view}
              focused={!omniboxOpen}
              paneWidth={chatWidth}
              onBack={closeContext}
              nickColumnMax={nickColumnMax}
            />
          ) : (
          <ChatPane
            server={activeServer}
            buffer={activeBuffer}
            inputFocused={!omniboxOpen}
            paneWidth={chatWidth}
            onSubmit={submit}
            onPasteLines={pasteLines}
            onSelectUser={selectUser}
            onJoinChannel={joinChannel}
            onLoadOlder={loadOlder}
            nickColumnMax={nickColumnMax}
          />
          )}

          {showNicklist && (
            <Nicklist
              width={layout.nicklist}
              users={activeBuffer!.users}
              myNick={activeServer?.nick ?? ""}
              casemapping={casemappingOf(activeServer)}
              onSelectUser={selectUser}
            />
          )}
        </box>

        <StatusBar
          server={activeServer}
          width={width}
          sidebarFits={sidebarFits}
          nicklistFits={nicklistFits}
          update={snapshot.update}
          notice={copyNotice}
        />

        {omnibox && (
          <Omnibox
            key={omnibox.key}
            initialSearch={omnibox.search}
            initialHitId={omnibox.hitId}
            logSearch={logSearch}
            onOpenHit={openHit}
            servers={snapshot.servers}
            active={snapshot.active}
            recentKeys={recentKeys}
            width={width}
            onClose={closeOmnibox}
            onSelectBuffer={selectBuffer}
            onOpenDm={openDm}
            onRunCommand={submit}
            onRunCommandOn={runCommandOn}
            onToggleSidebar={toggleSidebar}
            onToggleNicklist={toggleNicklist}
            themes={themes}
            themeId={themeId}
            onPreviewTheme={previewTheme}
            onChooseTheme={chooseTheme}
            recentActions={recentActions}
            onActionUsed={actionUsed}
          />
        )}
      </box>
    </ThemeVersion.Provider>
  );
}
