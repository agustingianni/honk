/**
 * Renders the whole App for a test, as App.test.tsx and channelPicker.test.tsx do.
 *
 *   const app = await renderApp(log);
 *   await act(async () => app.mockInput.pressKey("f", { ctrl: true }));
 *   expect(await app.screen()).toContain("from:alice");
 */

import { SEARCH_PAUSE_MS } from "./ui/Omnibox.tsx";
import { testRender } from "@opentui/react/test-utils";
import { act, type ComponentProps } from "react";
import { join } from "node:path";
import { App } from "./App.tsx";
import { type ClientSettings, type CoreSettings, type SettingsAccess, settingsAccess, startClientSettings } from "./clientSettings.ts";
import { defaultConfigPath, loadConfig } from "./config.ts";
import { shownPath } from "./shownPath.ts";
import { tempDir } from "./testTempDir.ts";
import { DEFAULT_APP_DISPLAY } from "./settings.ts";
import { IrcManager } from "./irc/manager.ts";
import { allThemes } from "./themes/index.ts";
import { glyphs } from "./ui/glyphs.ts";
import type { LogSearch } from "./ui/logSearch.ts";

const themes = allThemes([]);

/** The input line on screen, from the prompt on, such as "❯ hello". */
export function inputLine(screen: string): string {
  const line = screen.split("\n").find((l) => l.includes(` ${glyphs.prompt} `)) ?? "";
  return line.slice(line.indexOf(glyphs.prompt)).trim();
}

/** A manager with only the welcome screen: no servers. */
export function welcome(): IrcManager {
  return new IrcManager();
}

/** A manager with one server, "alpha", that it never connects to. */
export function oneServer(): IrcManager {
  const manager = new IrcManager();
  manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  return manager;
}

/**
 * The client's settings for a test, reading the config file `configPath`, which need not
 * exist, as index.tsx keeps them. `now()` is what they hold after a save or a /reload.
 * `core` stands in for the manager, and `onUse` sees each put in use.
 */
export function testSettings(
  manager: IrcManager,
  configPath = join(tempDir("app"), "config.json"),
  options: { startArgs?: string[]; core?: CoreSettings; onUse?: (next: ClientSettings) => void } = {},
): SettingsAccess & { now(): ClientSettings } {
  const startArgs = options.startArgs ?? [];
  let now = startClientSettings(loadConfig([...startArgs, "--config", configPath]), {});
  const use = (next: ClientSettings) => {
    now = next;
    options.onUse?.(next);
  };
  const access = settingsAccess({ configPath, startArgs, env: {}, core: options.core ?? manager, now: () => now, use });
  return { ...access, now: () => now };
}

/**
 * Renders App, with no servers unless `manager` has some. Returns the screen as text after
 * each step. Without `props.settings`, the settings use a temp file, but the screens name
 * the usual config file, so the layout is the one you see.
 */
export async function renderApp(
  logSearch: LogSearch,
  manager = welcome(),
  props: Partial<ComponentProps<typeof App>> = {},
  size: { width: number; height: number; kittyKeyboard?: boolean } = { width: 100, height: 30 },
) {
  const { renderOnce, captureCharFrame, mockInput, mockMouse, renderer, resize } = await testRender(
    <App
      manager={manager}
      settings={props.settings ?? { ...testSettings(manager), configFileShown: () => shownPath(defaultConfigPath()) }}
      themes={themes}
      initialThemeId={themes[0]!.id}
      onThemeChosen={() => {}}
      initialRecentActions={{}}
      onRecentActionsChanged={() => {}}
      initialHideRead={false}
      onHideReadChanged={() => {}}
      logSearch={logSearch}
      copyText={async () => "copied"}
      display={DEFAULT_APP_DISPLAY}
      {...props}
    />,
    // As in index.tsx: honk's own key handler decides what Ctrl+C does.
    { ...size, exitOnCtrlC: false },
  );
  const screen = async () => {
    await act(async () => {
      await renderOnce();
    });
    return captureCharFrame();
  };
  const destroy = () => act(() => renderer.destroy());
  // A lone ESC byte could start an escape sequence, so the key comes after a short wait.
  const escape = () =>
    act(async () => {
      mockInput.pressEscape();
      await Bun.sleep(50);
    });
  /** Types `text` in the omnibox's search, and waits as a person does for the results. */
  const typeSearch = async (text: string) => {
    await act(async () => mockInput.typeText(text));
    // In its own act: React starts the pause's timer only when the typing's act ends.
    await act(async () => Bun.sleep(SEARCH_PAUSE_MS + 20));
  };
  /** Renders until `check` passes on the screen, while the IRC side catches up. */
  const screenUntil = async (check: (s: string) => boolean) => {
    let last = "";
    for (let i = 0; i < 100; i++) {
      last = await screen();
      if (check(last)) return last;
      await act(async () => {
        await Bun.sleep(20);
      });
    }
    throw new Error(`screen never matched; last:\n${last}`);
  };
  return {
    screen,
    screenUntil,
    mockInput,
    mockMouse,
    escape,
    typeSearch,
    destroy,
    manager,
    /** The test renderer: App's quit destroys it. */
    renderer,
    /** Resizes the screen, as a terminal window does. */
    resize: (width: number, height: number) => act(() => resize(width, height)),
  };
}

/** Clicks the middle of the last row of `screen` that holds `words`, such as "Esc: close". */
export async function clickText(app: Awaited<ReturnType<typeof renderApp>>, words: string): Promise<void> {
  const rows = (await app.screen()).split("\n");
  const y = rows.findLastIndex((row) => row.includes(words));
  if (y < 0) throw new Error(`no "${words}" on the screen:\n${rows.join("\n")}`);
  await act(() => app.mockMouse.click(rows[y]!.indexOf(words) + Math.floor(words.length / 2), y));
}
