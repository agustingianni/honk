/**
 * The settings screen in App: it opens with /settings, saves each change to the config
 * file, and goes back to the chat with Esc or a jump to a buffer.
 */
import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { IrcManager } from "./irc/manager.ts";
import { clickText, renderApp, testSettings } from "./testApp.tsx";
import { tempDir } from "./testTempDir.ts";
import { glyphs } from "./ui/glyphs.ts";
import { DOUBLE_CLICK_MS, stopClickClock } from "./ui/Clickable.tsx";

let destroy: (() => void) | undefined;
afterEach(() => {
  destroy?.();
  destroy = undefined;
});

/** honk with one server, reading the config file `config`, with the settings open. */
async function openSettings(config: object) {
  const path = join(tempDir("settings-screen"), "config.json");
  writeFileSync(path, JSON.stringify(config, null, 2));
  const manager = new IrcManager({ configPath: path });
  manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  const app = await renderApp({ off: "no log in this test" }, manager, { settings: testSettings(manager, path) });
  destroy = () => void app.destroy();
  await act(async () => app.mockInput.typeText("/settings"));
  await act(async () => app.mockInput.pressEnter());
  await app.screenUntil((s) => s.includes("Search settings"));
  const file = () => JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;
  const press = async (...keys: ("up" | "down" | "left" | "right" | "enter")[]) => {
    for (const key of keys) await act(async () => (key === "enter" ? app.mockInput.pressEnter() : app.mockInput.pressArrow(key)));
  };
  return { app, file, press, manager };
}

test("Right changes a value, saves it, and the row shows it with a *", async () => {
  const { app, file, press } = await openSettings({ servers: [] });
  await press("down", "right");
  expect(file()).toEqual({ density: "comfortable", servers: [] });
  expect(await app.screenUntil((s) => /\* Density\s+comfortable/.test(s))).toContain('"density" is set in your config file');
});

test("Enter on a number opens a field with its value; a bad one is refused and named", async () => {
  const { app, file, press } = await openSettings({ servers: [] });
  await press("down", "down", "down", "right");
  // The field must be its own input: the filter's would take "17" as a search.
  await press("enter");
  await app.screenUntil((s) => s.includes(`Nick column max ${glyphs.prompt} 17`));
  await act(async () => {
    app.mockInput.pressBackspace();
    app.mockInput.pressBackspace();
    app.mockInput.typeText("40");
  });
  await press("enter");
  await app.screenUntil((s) => s.includes('"nickColumnMax" must be a whole number from 8 to 32, not 40'));
  expect(file().nickColumnMax).toBe(17);
});

test("typing filters, Esc clears the filter, then goes back to the chat", async () => {
  const { app } = await openSettings({ servers: [] });
  await act(async () => app.mockInput.typeText("join"));
  const s = await app.screenUntil((x) => x.includes("Join part"));
  expect(s).not.toContain("Density");
  await app.escape();
  await app.screenUntil((x) => x.includes("Density"));
  await app.escape();
  await app.screenUntil((x) => !x.includes("Search settings"));
});

test("a jump to a buffer goes back to the chat", async () => {
  const { app, manager } = await openSettings({ servers: [] });
  await act(async () => manager.setActive("alpha", "*status"));
  await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
  await act(async () => app.mockInput.typeText("status"));
  await app.screenUntil((s) => s.includes("*status"));
  await act(async () => app.mockInput.pressEnter());
  await app.screenUntil((s) => !s.includes("Search settings"));
});

test("a list of choices saves the one you pick, and Enter on the value in use writes nothing", async () => {
  const { app, file, press } = await openSettings({ servers: [] });
  await act(async () => app.mockInput.typeText("join"));
  // The cursor starts on "all", the default, which the file does not have.
  await press("enter");
  await app.screenUntil((s) => s.includes("every join, part and quit line"));
  await press("enter");
  await app.screenUntil((s) => !s.includes("every join, part and quit line"));
  expect(file()).toEqual({ servers: [] });
  await press("enter", "down", "enter");
  await app.screenUntil((s) => /\* Join part\s+smart/.test(s));
  expect(file().joinPart).toBe("smart");
});

test("a paste while a list is open does not reach the filter", async () => {
  const { app, file, press } = await openSettings({ servers: [] });
  await act(async () => app.mockInput.typeText("notif"));
  await press("enter", "down", "down", "down", "down");
  await act(async () => app.mockInput.pasteBracketedText("join"));
  await press("enter");
  // The paste did not change the setting under the list: Enter chose osc99 for notifications.
  await app.screenUntil((s) => s.includes("on, with osc99"));
  expect(file().notifications).toBe("osc99");
});

test("a click on another row while a field is open closes the field", async () => {
  const { app, file, press } = await openSettings({ servers: [] });
  await press("down", "down", "down", "enter");
  const screen = await app.screenUntil((s) => s.includes(`Nick column max ${glyphs.prompt}`));
  const y = screen.split("\n").findIndex((l) => l.includes("Density"));
  await act(() => app.mockMouse.click(screen.split("\n")[y]!.indexOf("Density"), y));
  // The filter is back, and the field did not move to Density.
  await app.screenUntil((s) => s.includes("Search settings") && !s.includes(`Density ${glyphs.prompt}`));
  await act(async () => app.mockInput.typeText("join"));
  await app.screenUntil((s) => s.includes("Join part") && !s.includes("Nick column"));
  expect(file()).toEqual({ servers: [] });
});

test("Esc closes an open list first, then the screen", async () => {
  const { app, file, press } = await openSettings({ servers: [] });
  await act(async () => app.mockInput.typeText("join"));
  await press("enter");
  await app.screenUntil((s) => s.includes("every join, part and quit line"));
  await app.escape();
  const s = await app.screenUntil((x) => !x.includes("every join, part and quit line"));
  // Only the list closed: the filter still has "join".
  expect(s).toContain(`${glyphs.prompt} join`);
  // With a filter typed, Esc clears it first.
  expect(s).toContain("Esc: clear");
  expect(s).not.toContain("Density");
  await app.escape();
  await app.screenUntil((x) => x.includes("Density"));
  await app.escape();
  await app.screenUntil((x) => !x.includes("Search settings"));
  expect(file()).toEqual({ servers: [] });
});

test("the key hint says what Enter does for each kind of setting, and Enter on the theme opens the picker", async () => {
  const { app, press } = await openSettings({ servers: [] });
  // Theme, Density, Timestamps, Nick column max, Color names in text.
  await app.screenUntil((s) => s.includes("Enter: pick"));
  await press("down");
  await app.screenUntil((s) => s.includes("Enter: list"));
  await press("down", "down");
  await app.screenUntil((s) => s.includes("Enter: edit"));
  await press("down");
  await app.screenUntil((s) => s.includes("Enter or a click: toggle"));
  await press("up", "up", "up", "up", "enter");
  await app.screenUntil((s) => s.includes("Color theme (Up/Down to preview"));
});

test("/reload typed in the input applies the client's settings and says one line for both sides", async () => {
  const path = join(tempDir("settings-screen"), "config.json");
  writeFileSync(path, JSON.stringify({ servers: [] }));
  const manager = new IrcManager({ configPath: path });
  manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  const settings = testSettings(manager, path);
  const app = await renderApp({ off: "no log in this test" }, manager, { settings });
  destroy = () => void app.destroy();
  writeFileSync(path, JSON.stringify({ servers: [], joinPart: "smart", ctcpTime: "local" }));
  await act(async () => app.mockInput.typeText("/reload"));
  await act(async () => app.mockInput.pressEnter());
  expect(await app.screenUntil((s) => s.includes("Reloaded"))).toContain('changed "joinPart" and "ctcpTime".');
  expect(settings.now().live.display.joinPart).toBe("smart");
});

// A phone keyboard has no Esc key: each "Esc: ..." hint does what Esc does on a click.
// The hints sit in one place, so a click right after another is taken as the second
// press of a double-click and does nothing: a double-click on "Esc: back" must not also
// close the screen. The click guards' clock stands still to keep "right after".
test("a click on Esc: back closes an open list, Esc: cancel a field, Esc: clear the filter and Esc: close the screen", async () => {
  const { app, file, press } = await openSettings({ servers: [] });
  await act(async () => app.mockInput.typeText("join"));
  await press("enter");
  await app.screenUntil((s) => s.includes("Esc: back"));
  const startClock = stopClickClock();
  await clickText(app, "Esc: back");
  await app.screenUntil((s) => s.includes("Esc: clear") && !s.includes("every join, part and quit line"));
  // The second press of a double-click: nothing.
  await clickText(app, "Esc: clear");
  expect(await app.screen()).toContain(`${glyphs.prompt} join`);
  startClock();
  await act(() => Bun.sleep(DOUBLE_CLICK_MS));

  await clickText(app, "Esc: clear");
  await app.screenUntil((s) => s.includes("Search settings") && s.includes("Esc: close"));
  await press("down", "down", "down", "enter");
  await app.screenUntil((s) => s.includes(`Nick column max ${glyphs.prompt}`) && s.includes("Esc: cancel"));
  await act(() => Bun.sleep(DOUBLE_CLICK_MS));
  await clickText(app, "Esc: cancel");
  await app.screenUntil((s) => s.includes("Search settings"));
  await act(() => Bun.sleep(DOUBLE_CLICK_MS));
  await clickText(app, "Esc: close");
  await app.screenUntil((s) => !s.includes("Search settings"));
  expect(file()).toEqual({ servers: [] });
});

test("on a narrow screen, the Esc hint stays and the other hints drop", async () => {
  const { app } = await openSettings({ servers: [] });
  await app.resize(44, 30);
  const s = await app.screenUntil((x) => x.includes("Esc: close"));
  expect(s).not.toContain("Ctrl+R: default");
});
