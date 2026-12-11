import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { applyBindings, LEADER_TIMEOUT_MS, REPEAT_TIMEOUT_MS, resolveBindings } from "./keys.ts";
import { inputLine, oneServer, renderApp } from "./testApp.tsx";
import { isLeaderWaiting, isRepeating } from "./ui/leader.ts";
import { glyphs } from "./ui/glyphs.ts";
import { key } from "./testFixtures.ts";

let destroy: (() => void) | undefined;

afterEach(() => {
  destroy?.();
  destroy = undefined;
});

type Press = (app: Awaited<ReturnType<typeof renderApp>>) => void;

// The input has keys of its own: Ctrl+B and Ctrl+F move the cursor, Shift+Up selects. A
// key that runs one of honk's actions must not also do those.
test.each<[string, Press, (screen: string) => boolean, boolean]>([
  ["Ctrl+B hides the sidebar", (app) => app.mockInput.pressKey("b", { ctrl: true }), (s) => !s.includes("CHATS"), false],
  ["Ctrl+F opens the log search", (app) => app.mockInput.pressKey("f", { ctrl: true }), (s) => s.includes("Search your chat logs"), true],
  ["Shift+Up scrolls the chat", (app) => app.mockInput.pressArrow("up", { shift: true }), () => true, false],
])("%s, and leaves the input as it was", async (_, press, ran, closeAfter) => {
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  destroy = () => void app.destroy();
  await act(async () => app.mockInput.typeText("abcdef"));
  for (let i = 0; i < 3; i++) await act(async () => app.mockInput.pressArrow("left"));
  await act(async () => press(app));
  await app.screenUntil(ran);
  if (closeAfter) await app.escape();
  await act(async () => app.mockInput.typeText("X"));
  const s = await app.screenUntil((x) => inputLine(x).includes("X"));
  expect(inputLine(s)).toBe(`${glyphs.prompt} abcXdef`);
});

test("Ctrl+K deletes the input from the cursor to the end, and opens nothing", async () => {
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  destroy = () => void app.destroy();
  await act(async () => app.mockInput.typeText("abcdef"));
  for (let i = 0; i < 3; i++) await act(async () => app.mockInput.pressArrow("left"));
  await act(async () => app.mockInput.pressKey("k", { ctrl: true }));
  const s = await app.screenUntil((x) => !inputLine(x).includes("def"));
  expect(inputLine(s)).toBe(`${glyphs.prompt} abc`);
  expect(s).not.toContain("Jump to buffer");
});

describe("the leader key", () => {
  afterEach(() => applyBindings());

  /** honk with "abcdef" typed and the cursor after "abc", and Ctrl+X B to hide the sidebar. */
  async function typed() {
    applyBindings(resolveBindings({ toggleSidebar: ["ctrl+b", "<leader>b"] }));
    const app = await renderApp({ off: "no log in this test" }, oneServer());
    destroy = () => void app.destroy();
    await act(async () => app.mockInput.typeText("abcdef"));
    for (let i = 0; i < 3; i++) await act(async () => app.mockInput.pressArrow("left"));
    return app;
  }
  const ctrlX = (app: Awaited<ReturnType<typeof renderApp>>) => act(async () => app.mockInput.pressKey("x", { ctrl: true }));
  const typeX = async (app: Awaited<ReturnType<typeof renderApp>>) => {
    await act(async () => app.mockInput.typeText("X"));
    return inputLine(await app.screenUntil((x) => inputLine(x).includes("X")));
  };

  test("Ctrl+X, then a key, runs its action, and the input gets neither key", async () => {
    const app = await typed();
    await ctrlX(app);
    // The status bar lists what can come next.
    await app.screenUntil((s) => s.includes("Esc cancel") && s.includes("B sidebar"));
    await act(async () => app.mockInput.typeText("b"));
    const s = await app.screenUntil((x) => !x.includes("CHATS"));
    expect(s).not.toContain("Esc cancel");
    expect(await typeX(app)).toBe(`${glyphs.prompt} abcXdef`);
  });

  test("a key after Ctrl+X that does nothing is used up too, and a plain B again types", async () => {
    const app = await typed();
    await ctrlX(app);
    await app.screenUntil((s) => s.includes("Esc cancel"));
    await act(async () => app.mockInput.typeText("q"));
    await app.screenUntil((s) => !s.includes("Esc cancel"));
    // Only right after the leader: now B is a letter again.
    await act(async () => app.mockInput.typeText("b"));
    expect(await typeX(app)).toBe(`${glyphs.prompt} abcbXdef`);
    expect(await app.screen()).toContain("CHATS");
  });

  test("the key after Ctrl+X reaches no other handler, also one mounted after App's", async () => {
    // The welcome screen first, so the chat pane mounts after App and its key handler
    // runs after App's, which stops the leader.
    const app = await renderApp({ off: "no log in this test" });
    destroy = () => void app.destroy();
    await act(async () => {
      app.manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
    });
    await app.screenUntil((s) => s.includes("CHATS"));
    // A command that works, so the input empties: a refused one would stay (#420).
    await act(async () => app.mockInput.typeText("/clear sent before"));
    await act(async () => app.mockInput.pressEnter());
    await app.screenUntil((s) => inputLine(s) === glyphs.prompt || !inputLine(s).includes("sent before"));
    // Up alone brings the sent line back. After Ctrl+X it switches the buffer only.
    await ctrlX(app);
    await act(async () => app.mockInput.pressArrow("up"));
    await act(async () => Bun.sleep(100));
    expect(inputLine(await app.screen())).not.toContain("sent before");
    // Up alone again, once the repeat of Ctrl+X Up is over.
    await act(async () => Bun.sleep(REPEAT_TIMEOUT_MS + 100));
    await act(async () => app.mockInput.pressArrow("up"));
    await app.screenUntil((s) => inputLine(s).includes("sent before"));
  });

  test("Ctrl+X does not start the leader on the welcome screen, which has no status bar to say so", async () => {
    const app = await renderApp({ off: "no log in this test" });
    destroy = () => void app.destroy();
    await ctrlX(app);
    expect(isLeaderWaiting()).toBe(false);
  });

  test("the leader key stops waiting after 2 seconds", async () => {
    const app = await typed();
    await ctrlX(app);
    await app.screenUntil((s) => s.includes("Esc cancel"));
    await act(async () => Bun.sleep(LEADER_TIMEOUT_MS + 100));
    expect(await app.screen()).not.toContain("Esc cancel");
    await act(async () => app.mockInput.typeText("b"));
    expect(await typeX(app)).toBe(`${glyphs.prompt} abcbXdef`);
  });

  describe("Ctrl+X Up and Ctrl+X Down repeat", () => {
    /** honk with "abc" typed in *status, with the DMs erin and zed below it. */
    /** The sidebar's column of the screen: its first 20 cells of each row. */
    const sidebar = (screen: string) => screen.split("\n").map((row) => row.slice(0, 20)).join("\n");
    async function threeBuffers() {
      const manager = oneServer();
      manager.openDm("alpha", "erin");
      manager.openDm("alpha", "zed");
      manager.setActive("alpha", "*status");
      const app = await renderApp({ off: "no log in this test" }, manager);
      destroy = () => void app.destroy();
      await app.screenUntil((s) => sidebar(s).includes(" zed"));
      await act(async () => app.mockInput.typeText("abc"));
      return app;
    }
    const active = (app: Awaited<ReturnType<typeof renderApp>>) => app.manager.getSnapshot().active?.buffer;
    const arrow = (app: Awaited<ReturnType<typeof renderApp>>, dir: "up" | "down") =>
      act(async () => app.mockInput.pressArrow(dir));

    test("Down and Up alone switch again, the input gets none of them, and the status bar says so", async () => {
      const app = await threeBuffers();
      await ctrlX(app);
      await arrow(app, "down");
      expect(active(app)).toBe(key("erin"));
      await app.screenUntil((s) => s.includes("switch again"));
      await arrow(app, "down");
      expect(active(app)).toBe(key("zed"));
      await arrow(app, "up");
      await arrow(app, "up");
      expect(active(app)).toBe(key("*status"));
      // *status kept its "abc": no arrow reached the input.
      expect(await typeX(app)).toBe(`${glyphs.prompt} abcX`);
    });

    test("each press restarts the wait, and the repeat ends after it", async () => {
      const app = await threeBuffers();
      await ctrlX(app);
      await arrow(app, "down");
      await act(async () => Bun.sleep(REPEAT_TIMEOUT_MS / 2));
      await arrow(app, "down");
      expect(active(app)).toBe(key("zed"));
      // A whole wait after the first Down, but only half of one after the second.
      await act(async () => Bun.sleep(REPEAT_TIMEOUT_MS / 2));
      expect(isRepeating()).toBe(true);
      await act(async () => Bun.sleep(REPEAT_TIMEOUT_MS / 2 + 200));
      expect(isRepeating()).toBe(false);
      expect(await app.screen()).not.toContain("switch again");
      // Down alone is the input's again: the buffer stays.
      await arrow(app, "down");
      expect(active(app)).toBe(key("zed"));
    });

    test("any other key ends the repeat and does what it always does", async () => {
      const app = await threeBuffers();
      await ctrlX(app);
      await arrow(app, "down");
      expect(active(app)).toBe(key("erin"));
      await act(async () => app.mockInput.typeText("h"));
      expect(isRepeating()).toBe(false);
      expect(await typeX(app)).toBe(`${glyphs.prompt} hX`);
    });

    test("Ctrl+X W does not repeat: W alone types", async () => {
      const app = await threeBuffers();
      await act(async () => app.mockInput.pressArrow("down", { meta: true }));
      expect(active(app)).toBe(key("erin"));
      await ctrlX(app);
      await act(async () => app.mockInput.typeText("w"));
      await app.screenUntil((s) => !sidebar(s).includes(" erin"));
      expect(isRepeating()).toBe(false);
      await act(async () => app.mockInput.typeText("w"));
      expect(await typeX(app)).toEndWith("wX");
      expect(sidebar(await app.screen())).toContain(" zed");
    });

    test("a letter bound after the leader does not repeat: it types", async () => {
      applyBindings(resolveBindings({ nextBuffer: ["alt+down", "<leader>n"] }));
      const app = await threeBuffers();
      await ctrlX(app);
      await act(async () => app.mockInput.typeText("n"));
      expect(active(app)).toBe(key("erin"));
      expect(isRepeating()).toBe(false);
      // A second N right away types, in erin.
      await act(async () => app.mockInput.typeText("n"));
      expect(active(app)).toBe(key("erin"));
      expect(await typeX(app)).toBe(`${glyphs.prompt} nX`);
    });
  });
});
