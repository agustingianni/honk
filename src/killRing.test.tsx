import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { inputLine, oneServer, renderApp } from "./testApp.tsx";
import { glyphs } from "./ui/glyphs.ts";

// The delete keys save what they delete, and Ctrl+Y pastes it back, as in a shell.

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
});

type App = Awaited<ReturnType<typeof renderApp>>;

/** honk with one server. `kitty`: keys arrive as in a terminal with the kitty keyboard
 * protocol, where Ctrl+- and Ctrl+Shift+D reach honk as themselves. */
async function start(manager = oneServer(), kitty = false): Promise<App> {
  const app = await renderApp({ off: "no log in this test" }, manager, {}, { width: 100, height: 30, kittyKeyboard: kitty });
  destroy = () => void app.destroy();
  return app;
}

const ctrl = (app: App, name: string) => act(async () => app.mockInput.pressKey(name, { ctrl: true }));
const alt = (app: App, name: string) => act(async () => app.mockInput.pressKey(name, { meta: true }));
const type = (app: App, text: string) => act(async () => app.mockInput.typeText(text));
const left = async (app: App, times: number) => {
  for (let i = 0; i < times; i++) await act(async () => app.mockInput.pressArrow("left"));
};

/** The input once it reads `text`. */
async function inputIs(app: App, text: string): Promise<void> {
  const want = `${glyphs.prompt} ${text}`.trim();
  const s = await app.screenUntil((x) => inputLine(x) === want);
  expect(inputLine(s)).toBe(want);
}

test("Ctrl+K saves the end of the input, and Ctrl+Y pastes it at the cursor", async () => {
  const app = await start();
  await type(app, "hello there world");
  await left(app, 11);
  await ctrl(app, "k");
  await inputIs(app, "hello ");
  await ctrl(app, "a");
  await ctrl(app, "y");
  await inputIs(app, "there worldhello ");
});

test("one undo takes back a whole paste", async () => {
  const app = await start(oneServer(), true);
  await type(app, "hello there world");
  await left(app, 11);
  await ctrl(app, "k");
  await ctrl(app, "y");
  await inputIs(app, "hello there world");
  await ctrl(app, "-");
  await inputIs(app, "hello ");
});

test("Ctrl+W twice saves both words, in their order", async () => {
  const app = await start();
  await type(app, "one two three");
  await ctrl(app, "w");
  await ctrl(app, "w");
  await inputIs(app, "one");
  await ctrl(app, "y");
  await inputIs(app, "one two three");
});

test("Alt+D twice saves both words, in their order", async () => {
  const app = await start();
  await type(app, "one two three");
  await ctrl(app, "a");
  await alt(app, "d");
  await alt(app, "d");
  await inputIs(app, "three");
  await ctrl(app, "y");
  await inputIs(app, "one two three");
});

test("a typed letter ends a run of deletes: the next delete saves only its own text", async () => {
  const app = await start();
  await type(app, "one two three");
  await ctrl(app, "w");
  await type(app, "x");
  await ctrl(app, "w");
  await inputIs(app, "one two");
  await ctrl(app, "y");
  await inputIs(app, "one two x");
});

test("a key honk takes before the input, such as PageUp, also ends a run of deletes", async () => {
  const app = await start();
  await type(app, "one two three");
  await ctrl(app, "w");
  await act(async () => app.mockInput.pressKey("\x1b[5~"));
  await ctrl(app, "w");
  await inputIs(app, "one");
  await ctrl(app, "a");
  await ctrl(app, "y");
  await inputIs(app, "two one");
});

test("a delete that takes nothing keeps the run going", async () => {
  const app = await start();
  await type(app, "one two three");
  await ctrl(app, "w");
  // The cursor is at the end: Ctrl+K takes nothing.
  await ctrl(app, "k");
  await ctrl(app, "w");
  await ctrl(app, "y");
  await inputIs(app, "one two three");
});

test("a line with a password is not saved", async () => {
  const app = await start();
  await type(app, "keep");
  await ctrl(app, "u");
  await type(app, "/oper admin hunter2");
  await ctrl(app, "u");
  await ctrl(app, "y");
  await inputIs(app, "keep");
});

test("Ctrl+U and Ctrl+Shift+D save what they delete", async () => {
  const app = await start(oneServer(), true);
  await type(app, "hello world");
  await left(app, 5);
  await ctrl(app, "u");
  await inputIs(app, "world");
  await ctrl(app, "e");
  await ctrl(app, "y");
  await inputIs(app, "worldhello");
  await act(async () => app.mockInput.pressKey("d", { ctrl: true, shift: true }));
  await type(app, "z");
  await inputIs(app, "z");
  await ctrl(app, "y");
  await inputIs(app, "zworldhello");
});

test("Backspace and Ctrl+D save nothing", async () => {
  const app = await start();
  await type(app, "abc");
  await ctrl(app, "w");
  await type(app, "xy");
  await act(async () => app.mockInput.pressBackspace());
  await ctrl(app, "a");
  await ctrl(app, "d");
  await ctrl(app, "y");
  await inputIs(app, "abc");
});

test("with nothing saved, Ctrl+Y does nothing", async () => {
  const app = await start();
  await type(app, "abc");
  await ctrl(app, "y");
  await type(app, "d");
  await inputIs(app, "abcd");
});

test("text deleted in one buffer pastes in another", async () => {
  const manager = oneServer();
  manager.addServer({ id: "beta", name: "beta", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  const app = await start(manager);
  await type(app, "carry me");
  await ctrl(app, "u");
  await act(async () => app.mockInput.pressArrow("down", { meta: true }));
  await app.screenUntil((s) => s.includes("beta/*status"));
  await ctrl(app, "y");
  await inputIs(app, "carry me");
});

test("each honk screen keeps its own saved text", async () => {
  const first = await start();
  const firstDestroy = destroy;
  await type(first, "secret");
  await ctrl(first, "u");
  const second = await renderApp({ off: "no log in this test" }, oneServer());
  try {
    await ctrl(second, "y");
    await type(second, "z");
    await inputIs(second, "z");
  } finally {
    second.destroy();
    firstDestroy?.();
    destroy = undefined;
  }
});
