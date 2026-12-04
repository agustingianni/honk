import { existsSync } from "node:fs";
import { createCliRenderer, type CliRenderer } from "@opentui/core";
import { createRoot, type Root } from "@opentui/react";
import { App } from "./App.tsx";
import { createCopyText, type CopyText } from "./clipboard.ts";
import { cliAction, HELP, unknownCommandText } from "./cli.ts";
import { configNotice, defaultConfigPath, loadConfig, saveThemeSetting, settingsOf, type LoadedConfig } from "./config.ts";
import { ConfigError } from "./configValues.ts";
import { appDisplay, SETTINGS, type SettingKey } from "./settings.ts";
import { liveSettings, reloadLiveSettings } from "./clientSettings.ts";
import { IrcManager, type OnReload } from "./irc/manager.ts";
import { fileChannelListStore } from "./irc/channelListStore.ts";
import { fileStsStore } from "./irc/protocol/index.ts";
import { DEFAULT_LOG_SETTINGS, defaultLogPath, openLog } from "./log/log.ts";
import { Notifier } from "./notify.ts";
import { startBell } from "./bell.ts";
import { chooseNotificationProtocol, parseNotificationSetting, readTmuxInfo } from "./notifyProtocol.ts";
import { imageProtocolFor } from "./images/protocol.ts";
import { startProgramStatus } from "./programStatus.ts";
import { startTerminalTitle } from "./terminalTitle.ts";
import { applyTheme } from "./theme.ts";
import { applyGlyphs, wantsAscii } from "./ui/glyphs.ts";
import { applyKeys } from "./keyConfig.ts";
import { applyBindings, applyPlatform, type KeyOverrides, resolveBindings } from "./keys.ts";
import type { LogSearch } from "./ui/logSearch.ts";
import { applyTimeFormat, selectTimeFormat, type TimeFormat } from "./ui/timeFormat.ts";
import { allThemes, loadUserThemes, selectTheme, type ThemeEntry } from "./themes/index.ts";
import {
  defaultChannelListDir,
  defaultStatePath,
  defaultStsPath,
  type HonkState,
  loadState,
  pinsOfServers,
  startedId,
  startServers,
  saveState,
  withServerEntries,
} from "./state.ts";
import { isMouseInput } from "./terminalInput.ts";
import { startUpdateCheck } from "./updateCheck.ts";
import { runUpgrade } from "./upgrade.ts";
import { say, sayError } from "./safeText.ts";
import { versionLine } from "./version.ts";
import { linkOpener } from "./openUrl.ts";
import type { AppDisplay, ImageProtocol } from "./types.ts";

// Answer before reading the config or taking over the terminal.
const action = cliAction(process.argv.slice(2));
switch (action.kind) {
  case "help":
    say(HELP);
    process.exit(0);
  case "version":
    say(versionLine());
    process.exit(0);
  case "upgrade":
    process.exit(await runUpgrade());
  case "unknown":
    // A typo such as "honk upgarde" would otherwise start the client.
    sayError(unknownCommandText(action.word));
    process.exit(2);
  case "badOpenLink":
    sayError(action.text);
    process.exit(2);
  case "run":
    break;
}
/** What the client reads: for "honk open-link <url>", the link alone. */
const { args } = action;

interface HotState {
  renderer: CliRenderer;
  root: Root;
  manager: IrcManager;
  version: number;
  themes: ThemeEntry[];
  /** The theme in use. Kept here so a hot reload, which resets src/theme.ts, keeps it. */
  themeId: string;
  /** Draw only ASCII. Kept here for the same reason, for src/ui/glyphs.ts. */
  ascii: boolean;
  /** The time format of chat lines. Kept here too, for src/ui/timeFormat.ts. */
  timeFormat: TimeFormat;
  saveTheme: (id: string) => void;
  /** One clipboard for the life of the program. See src/clipboard.ts. */
  copyText: CopyText;
  /** The omnibox actions used last (see state.ts), kept here across hot reloads too. */
  recentActions: Record<string, number>;
  saveRecentActions: (recent: Record<string, number>) => void;
  /** The sidebar shows only the Pinned and unread Buffers (see state.ts), kept here across hot reloads too. */
  sidebarHideRead?: boolean;
  saveSidebarHideRead?: (on: boolean) => void;
  /** The Log that search reads, or why there is none. */
  logSearch: LogSearch;
  /** The display keys of the config, such as "density". */
  display: AppDisplay;
  /** The "keys" of the config, as last read. Kept here, for src/keys.ts, which a hot reload resets. */
  keys: KeyOverrides;
  /** The protocol image previews draw with, chosen for tmux. Undefined when previews are off. */
  imageProtocol?: ImageProtocol;
  /** "dcc": { "enabled": true }: the nick menu offers to send a file. */
  dcc?: boolean;
  /** The "linkCommand" of the config. See linkOpener. */
  linkCommand?: string[] | false;
  /** "bell": true rings the terminal bell. /reload changes it. See src/bell.ts. */
  bell?: boolean;
  /** The "theme" of the config as written, which /reload compares. */
  theme?: string;
  /** Draws App: renderApp of the newest module, so /reload never draws an App from before a hot reload. */
  render?: (hot: HotState) => void;
}

/**
 * The client's part of /reload (see OnReload): the keys, and the settings that
 * reloadLiveSettings can change while honk runs. "ascii", "timestamps" and "theme"
 * change the text and colors of rows App keeps, so App starts over for them, as after a
 * hot reload.
 */
function applyReload(hot: HotState, reloaded: LoadedConfig, changed: SettingKey[]): ReturnType<OnReload> {
  const notes: string[] = [];
  const keys = reloaded.keys ?? {};
  if (applyKeys(hot.keys, keys)) {
    hot.keys = keys;
    notes.push("changed the keys");
  }
  const now = {
    display: appDisplay({ ...hot, ...hot.display }),
    timeFormat: hot.timeFormat,
    ascii: hot.ascii,
    linkCommand: hot.linkCommand,
    mouse: hot.renderer.useMouse,
    bell: hot.bell ?? false,
    theme: hot.theme,
  };
  const { next, later, warnings } = reloadLiveSettings(now, reloaded, changed, process.env);
  const theme = selectTheme(next.theme, hot.themes);
  if (next.theme !== now.theme && theme.warning) warnings.push(theme.warning);
  for (const warning of warnings) hot.manager.addAppNotice(warning);
  if (next.ascii !== hot.ascii || next.timeFormat !== hot.timeFormat || theme.entry.id !== hot.themeId) hot.version += 1;
  Object.assign(hot, {
    display: next.display,
    timeFormat: next.timeFormat,
    ascii: next.ascii,
    linkCommand: next.linkCommand,
    bell: next.bell,
    theme: next.theme,
    themeId: theme.entry.id,
  });
  hot.renderer.useMouse = next.mouse;
  (hot.render ?? renderApp)(hot);
  return { notes, later };
}

const g = globalThis as unknown as { __ircHot?: HotState };

/**
 * The config, or an error and exit 1: one line for a file honk can't use, the stack for
 * anything else. Both go through sayError, since the command line may be a link a web
 * page wrote, and an error such as EISDIR names the --config path.
 */
function loadConfigOrExit(): ReturnType<typeof loadConfig> {
  try {
    return loadConfig(args);
  } catch (err) {
    const text = err instanceof ConfigError ? err.message : err instanceof Error ? (err.stack ?? err.message) : String(err);
    sayError(`honk: ${text}`);
    process.exit(1);
  }
}

if (!g.__ircHot) {
  const config = loadConfigOrExit();
  const demo = args.includes("--demo");
  // The Log of your chats on disk. Not for the demo. See src/log/log.ts.
  const opened: ReturnType<typeof openLog> = demo
    ? { notices: [], off: "the demo keeps no log" }
    : openLog(defaultLogPath(), config.logs ?? DEFAULT_LOG_SETTINGS, {
        onError: (text) => manager.addAppNotice(text),
        // Before the screen is drawn, which a long upgrade would leave blank.
        onUpgrade: say,
      });
  const { log, notices: logNotices } = opened;
  // Writes the Lines still waiting, however honk exits. bun:sqlite is synchronous.
  if (log) process.on("exit", () => log.close());
  // What honk remembers between runs (see state.ts). Each change writes the whole file
  // at once, so a /quit right after it can't lose it. A failure is said once in
  // *status: honk works the same without the file.
  const statePath = defaultStatePath();
  let state: HonkState = loadState(statePath);
  let stateWarned = false;
  const saveChange = (change: Partial<HonkState>) => {
    state = { ...state, ...change };
    try {
      saveState(statePath, state);
    } catch (err) {
      if (stateWarned) return;
      stateWarned = true;
      manager.addAppNotice(`could not save honk's state in ${statePath}: ${(err as Error).message}`);
    }
  };

  // A server's STS policy outlives honk, so the next start goes straight to TLS (#158).
  // Its Channel list does too, so the first Alt+L shows it at once (#301).
  // The config file honk read, or the one it creates: /save and the theme picker write
  // it, and the servers honk remembers are kept per config file (docs/adr/0006).
  const configPath = config.path ?? defaultConfigPath();
  const manager = new IrcManager({
    log,
    ctcpReplies: config.ctcpReplies,
    ctcpTime: config.ctcpTime,
    highlights: config.highlights,
    countBotUnread: config.countBotUnread,
    sendTyping: config.sendTyping,
    dcc: config.dcc,
    proxy: config.proxy,
    configPath,
    startArgs: args,
    settings: settingsOf(config),
    onReload: (reloaded, changed) => applyReload(g.__ircHot!, reloaded, changed),
    ...(demo
      ? {}
      : {
          sts: fileStsStore(defaultStsPath()),
          channelListStore: fileChannelListStore(defaultChannelListDir()),
          // The last MOTD of each server, so an unchanged one shows as one line. Saved when
          // a MOTD arrives, not from the snapshot like the open DMs below: no snapshot holds it.
          motds: {
            get: (serverId) => state.motds[serverId],
            set: (serverId, hash) => saveChange({ motds: { ...state.motds, [serverId]: hash } }),
          },
        }),
  });

  // The servers you added with /connect or --server come back after the config's ones,
  // unless the config has them now (docs/adr/0006). Each config file has its own. A
  // server a link added is not saved: a web page can make the link.
  const start = demo ? [] : startServers(config.servers, config.addedServer, state.servers[configPath] ?? []);
  if (demo) {
    manager.startDemo();
  } else if (start.length > 0) {
    // The DMs open when honk quit open again (#130), and the Pinned buffers (#268) of the
    // servers still here. The config's renamed channels join their new names.
    const startIds = start.map((s) => s.config.id);
    manager.restorePins(pinsOfServers(state.pins, startIds));
    // The buffer on screen when honk quit opens again, if its server is still here.
    const [active] = pinsOfServers(state.active ? [state.active] : [], startIds);
    if (active) manager.restoreActive(active);
    for (const { config: server, added, link } of start) {
      manager.addServer(server, state.openDms[server.id], state.channelRenames[server.id], added, link);
    }
    // The channels of a URL on the command line wait for Enter, unless the config or the
    // remembered server joins them anyway. By the id its server got here, which may be a
    // remembered one, and before the login, so a config channel gets its key.
    const { link } = config;
    const linked = link && startedId(config.servers, start, link.serverId);
    if (linked) manager.waitToJoin(linked, link.channels, link.keys);
  }
  if (!demo) {
    // Each is saved when it changes, also for a server added with /connect later.
    manager.subscribe(() => {
      const serverIds = manager.serverIds();
      const openDms = withServerEntries(state.openDms, serverIds, manager.openDms());
      if (JSON.stringify(openDms) !== JSON.stringify(state.openDms)) saveChange({ openDms });
      // The pins of the servers of this run, then the saved ones of other servers, which
      // another config may have, as for the open DMs.
      const ours = new Set(serverIds);
      const pins = [
        ...manager.pinnedBuffers().filter((p) => ours.has(p.serverId)),
        ...state.pins.filter((p) => !ours.has(p.serverId)),
      ];
      if (JSON.stringify(pins) !== JSON.stringify(state.pins)) saveChange({ pins });
      const channelRenames = withServerEntries(state.channelRenames, serverIds, manager.renamedChannels());
      if (JSON.stringify(channelRenames) !== JSON.stringify(state.channelRenames)) saveChange({ channelRenames });
      const remembered = manager.rememberedServers();
      if (JSON.stringify(remembered) !== JSON.stringify(state.servers[configPath] ?? [])) {
        const { [configPath]: _, ...others } = state.servers;
        saveChange({ servers: remembered.length > 0 ? { ...others, [configPath]: remembered } : others });
      }
    });
    // The buffer on screen is saved once, at quit: it changes with each key that moves
    // the focus. It is kept until the focus first moves, so a quick start with another
    // config does not lose it.
    process.on("exit", () => {
      const active = manager.activeToSave() ?? state.active;
      if (JSON.stringify(active) !== JSON.stringify(state.active)) saveChange({ active });
    });
  }
  // Before the first render. Problems go to the first server's *status, or with no
  // server to the welcome screen.
  const userThemes = loadUserThemes();
  const themes = allThemes(userThemes.entries);
  const selected = selectTheme(config.theme, themes);
  // Which config file honk read. Not for the demo.
  const configLines = demo ? [] : [configNotice({ path: configPath, read: existsSync(configPath) })];
  const warnings = [...configLines, ...logNotices, ...userThemes.warnings];
  if (selected.warning) warnings.push(selected.warning);
  const timeFormat = selectTimeFormat(config.timestamps);
  if (timeFormat.warning) warnings.push(timeFormat.warning);
  // What tmux says about the outer terminal, asked at most once: notifications and
  // image previews both need it. readTmuxInfo blocks while tmux answers.
  let tmuxAnswer: ReturnType<typeof readTmuxInfo> | undefined;
  const tmuxInfo = () => (tmuxAnswer === undefined ? (tmuxAnswer = readTmuxInfo()) : tmuxAnswer);
  // Inside tmux and zellij, OpenTUI can't see the terminal and would send no
  // notifications, so honk picks the sequence. See src/notifyProtocol.ts.
  const notifications = parseNotificationSetting(config.notifications ?? SETTINGS.notifications.default);
  if (notifications.warning) warnings.push(notifications.warning);
  const protocol = notifications.enabled
    ? chooseNotificationProtocol(process.env, notifications.protocol, tmuxInfo)
    : {};
  if (protocol.warning) warnings.push(protocol.warning);
  for (const warning of warnings) manager.addAppNotice(warning);

  // In the background, at most once a day, and never with a proxy. See src/updateCheck.ts.
  const proxied = config.proxy !== undefined || config.servers.some((s) => s.proxy !== undefined);
  startUpdateCheck(args, (update, lines) => manager.showUpdate(update, lines), proxied);

  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    // A left click would otherwise focus the clicked element (the chat scrollbox), and
    // the input would stop getting keys. Focus moves only through `focused` props.
    autoFocus: false,
    // Off with "mouse": false or --no-mouse, so the terminal's own selection works.
    useMouse: config.mouse,
    ...(protocol.protocol && { environment: { OPENTUI_NOTIFICATION_PROTOCOL: protocol.protocol } }),
  });
  const root = createRoot(renderer);

  // Whether you are at the terminal: see ReadMarkerTracker.isReading. Mouse reports
  // come from the raw input (see terminalInput.ts), since a scrollbar keeps its clicks
  // to itself. These listeners run before honk handles the key or click.
  renderer.on("focus", () => manager.setFocused(true));
  renderer.on("blur", () => manager.setFocused(false));
  renderer.keyInput.on("keypress", () => manager.noteInput());
  renderer.keyInput.on("paste", () => manager.noteInput());
  renderer.stdin.prependListener("data", (data: Buffer) => {
    if (isMouseInput(data)) manager.noteInput();
  });

  // Mentions and DMs become desktop notifications, shown by the terminal. See src/notify.ts.
  if (notifications.enabled) {
    const notifier = new Notifier((message, title) =>
      renderer.triggerNotification(message, title),
    );
    manager.onMention((event) => notifier.notify(event));
    manager.onMissedMentions((events) => notifier.notifyMissed(events));
  }
  // The same mentions ring the terminal bell, with "bell": true. See src/bell.ts.
  startBell(renderer, manager, undefined, undefined, () => g.__ircHot?.bell ?? false);

  // The buffer on screen and the mentions waiting, in the terminal title, and the
  // title you had back when honk quits. See src/terminalTitle.ts.
  startTerminalTitle(renderer, manager, config.title ?? SETTINGS.title.default);
  // The same mentions as a program status, which Rex shows on the tab. See src/programStatus.ts.
  if (config.programStatus ?? SETTINGS.programStatus.default) startProgramStatus(renderer, manager);

  // Every quit ends here: /quit and Ctrl+C destroy the renderer, and on SIGTERM or
  // SIGHUP (kill, a closed terminal, a dropped SSH session) OpenTUI catches the
  // signal and destroys it. Catching it stops the normal exit, and the IRC sockets
  // and timers would keep honk running unseen. Exit once the terminal is restored.
  // The title you had comes back after the renderer has closed: see startTerminalTitle.
  renderer.on("destroy", () => {
    manager.disconnectAll();
    void renderer.closed.finally(() => process.exit(0));
  });

  // The theme picker saves to the config file honk read, or creates the
  // default one. With --theme, the flag still wins at the next start.
  const saveTheme = (id: string) => {
    hot.themeId = id;
    hot.theme = id;
    // The file says this theme now: /reload must not find it changed.
    manager.settingSaved("theme", id);
    try {
      saveThemeSetting(configPath, id);
    } catch (err) {
      manager.addAppNotice(`could not save the theme in ${configPath}: ${(err as Error).message}`);
    }
  };
  // The actions used last, saved after each use.
  const saveRecentActions = (recent: Record<string, number>) => {
    hot.recentActions = recent;
    saveChange({ recentActions: recent });
  };
  const saveSidebarHideRead = (on: boolean) => {
    hot.sidebarHideRead = on;
    saveChange({ sidebarHideRead: on });
  };
  const hot: HotState = {
    renderer,
    root,
    manager,
    version: 0,
    themes,
    themeId: selected.entry.id,
    ascii: wantsAscii(config.ascii, process.env),
    timeFormat: timeFormat.format,
    saveTheme,
    copyText: createCopyText(renderer),
    recentActions: state.recentActions,
    saveRecentActions,
    sidebarHideRead: state.sidebarHideRead,
    saveSidebarHideRead,
    logSearch: opened.log ?? { off: opened.off },
    display: config.display,
    keys: config.keys ?? {},
    imageProtocol:
      config.images.preview === "off" ? undefined : imageProtocolFor(config.images.protocol, process.env, tmuxInfo),
    dcc: config.dcc?.enabled ?? false,
    linkCommand: config.linkCommand,
    bell: liveSettings(config, process.env).bell,
    theme: config.theme,
  };
  g.__ircHot = hot;
}

const hot = g.__ircHot;
hot.version += 1;
hot.render = renderApp;
renderApp(hot);

/** Draws App with what `hot` holds. A new hot.version starts App over. */
function renderApp(hot: HotState): void {
  applyTheme(hot.themes.find((t) => t.id === hot.themeId)!.theme);
  applyGlyphs(hot.ascii);
  applyPlatform(process.platform);
  // "?? {}": a hot reload may keep a HotState from before "keys" was in it.
  applyBindings(resolveBindings(hot.keys ?? {}));
  applyTimeFormat(hot.timeFormat);
  // appDisplay below: a hot reload may keep a HotState from before "display", with its
  // keys at the top level, or from before one of its keys was in it.
  hot.root.render(
    <App
      key={hot.version}
      manager={hot.manager}
      themes={hot.themes}
      initialThemeId={hot.themeId}
      onThemeChosen={hot.saveTheme}
      initialRecentActions={hot.recentActions}
      onRecentActionsChanged={hot.saveRecentActions}
      initialHideRead={hot.sidebarHideRead ?? false}
      onHideReadChanged={hot.saveSidebarHideRead ?? (() => {})}
      logSearch={hot.logSearch}
      display={appDisplay({ ...hot, ...hot.display })}
      imageProtocol={hot.imageProtocol}
      dcc={hot.dcc}
      openLink={linkOpener(hot.linkCommand, { onFail: (text) => hot.manager.addNoticeHere(text, "error") })}
      copyText={hot.copyText}
    />,
  );
  hot.renderer.requestRender();
}
