import { afterAll, beforeEach, expect, onTestFinished, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { type FetchedImage, PreviewError } from "../images/fetchImage.ts";
import { pngImage } from "../images/testImages.ts";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "../irc/manager.ts";
import { renderApp } from "../testApp.tsx";
import { buffer, cellOf, key } from "../testFixtures.ts";
import type { ChatMessage } from "../types.ts";
import { ChatPane } from "./ChatPane.tsx";
import { DOUBLE_CLICK_MS, stopClickClock } from "./Clickable.tsx";
import {
  ImageOverlay,
  ImagePreviewProvider,
  hostsText,
  newestImageLink,
  cellPixels,
  imageCells,
  NO_IMAGE_LINK_TEXT,
  overlayCaption,
  PREVIEWS_OFF_TEXT,
} from "./ImagePreview.tsx";
import { findBuffer } from "../irc/buffers.ts";

// Counts every request, so a test can show that nothing was fetched.
let requests = 0;
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  fetch: () => {
    requests++;
    return new Response(Buffer.from(pngImage(4, 3)), { headers: { "content-type": "image/png" } });
  },
});
afterAll(() => server.stop(true));
beforeEach(() => {
  requests = 0;
});

const link = () => `http://127.0.0.1:${server.port}/cat.png`;

function line(text: string, id = "m1"): ChatMessage {
  const timestamp = new Date().setHours(12, 0, 0, 0);
  return { id, timestamp, timeFromServer: false, kind: "message", from: "olaf", text };
}

async function renderChat(text: string | string[], preview: { open: (href: string) => void; mouse: boolean; offHere?: boolean } | null) {
  const { renderOnce, captureCharFrame, mockMouse, renderer } = await testRender(
    <ImagePreviewProvider open={preview?.open} mouse={preview?.mouse ?? true} offHere={preview?.offHere ?? false}>
      <ChatPane
        server={undefined}
        buffer={buffer("#honk", { messages: [text].flat().map((t, i) => line(t, `m${i}`)) })}
        inputFocused={false}
        paneWidth={90}
        onSubmit={() => {}}
        onPasteLines={() => {}}
        onSelectUser={() => {}}
        onJoinChannel={() => {}}
      />
    </ImagePreviewProvider>,
    { width: 90, height: 12 },
  );
  const screen = async () => {
    await act(async () => renderOnce());
    return captureCharFrame().split("\n");
  };
  return { screen, mockMouse, destroy: () => act(() => renderer.destroy()) };
}

test("an image link gets a placeholder line, and nothing is fetched until a click", async () => {
  const opened: string[] = [];
  const chat = await renderChat(`look at this ${link()}`, { open: (href) => opened.push(href), mouse: true });
  try {
    const screen = await chat.screen();
    expect(screen.join("\n")).toContain("[image] cat.png  (click to view)");
    expect(requests).toBe(0);
    const at = cellOf(screen, "[image] cat.png", 0, 2);
    await act(() => chat.mockMouse.click(at.x, at.y));
    // A click waits for a possible second click, as on a link.
    expect(opened).toEqual([]);
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual([link()]);
    // The click only opens the overlay: the chat itself never fetches.
    expect(requests).toBe(0);
  } finally {
    await chat.destroy();
  }
});

test("a double-click on a placeholder opens nothing, so no request goes out", async () => {
  const opened: string[] = [];
  const chat = await renderChat(`look at this ${link()}`, { open: (href) => opened.push(href), mouse: true });
  try {
    const at = cellOf(await chat.screen(), "[image] cat.png", 0, 2);
    await act(() => chat.mockMouse.doubleClick(at.x, at.y));
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual([]);
    expect(requests).toBe(0);
  } finally {
    await chat.destroy();
  }
});

test("a double-click whose second press lands on another line's placeholder opens nothing", async () => {
  // As when a new line scrolls the feed between the two presses.
  const opened: string[] = [];
  const chat = await renderChat(["https://a.example/mine.png", "https://evil.example/theirs.png"], {
    open: (href) => opened.push(href),
    mouse: true,
  });
  try {
    const screen = await chat.screen();
    const mine = cellOf(screen, "[image] mine.png", 0, 2);
    const theirs = cellOf(screen, "[image] theirs.png", 0, 2);
    await act(() => chat.mockMouse.click(mine.x, mine.y));
    await act(() => chat.mockMouse.click(theirs.x, theirs.y));
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual([]);
  } finally {
    await chat.destroy();
  }
});

test("with previews off, no placeholder shows", async () => {
  const chat = await renderChat(`look at this ${link()}`, null);
  try {
    expect((await chat.screen()).join("\n")).not.toContain("[image]");
    expect(requests).toBe(0);
  } finally {
    await chat.destroy();
  }
});

test("on a server where previews are off, such as an onion, the placeholder says so, and a click only asks why (#512)", async () => {
  const opened: string[] = [];
  const chat = await renderChat(`look at this ${link()}`, { open: (href) => opened.push(href), mouse: true, offHere: true });
  try {
    const screen = await chat.screen();
    expect(screen.join("\n")).toContain("[image] cat.png  (previews are off for this server)");
    const at = cellOf(screen, "[image] cat.png", 0, 2);
    await act(() => chat.mockMouse.click(at.x, at.y));
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    // App's open() then says why in the Buffer, and loads nothing (see App.tsx openPreview).
    expect(opened).toEqual([link()]);
    expect(requests).toBe(0);
  } finally {
    await chat.destroy();
  }
});

test("without the mouse, the placeholder names /preview: the preview has no key by default", async () => {
  const chat = await renderChat(`${link()}`, { open: () => {}, mouse: false });
  try {
    expect((await chat.screen()).join("\n")).toContain("[image] cat.png  (/preview shows the newest)");
  } finally {
    await chat.destroy();
  }
});

async function renderOverlay(load: (href: string) => Promise<FetchedImage>, ask = false, screenWidth = 100) {
  const closed: number[] = [];
  const { renderOnce, captureCharFrame, renderer, mockMouse, mockInput } = await testRender(
    <ImageOverlay
      href="https://i.example.com/cat.png"
      ask={ask}
      protocol="blocks"
      screenWidth={screenWidth}
      screenHeight={24}
      onClose={() => closed.push(1)}
      load={load}
    />,
    { width: screenWidth, height: 24 },
  );
  const screen = async () => {
    for (let i = 0; i < 5; i++) {
      await act(async () => {
        await Bun.sleep(10);
        await renderOnce();
      });
    }
    return captureCharFrame();
  };
  return { screen, closed, mockMouse, mockInput, destroy: () => act(() => renderer.destroy()) };
}

const loadPng = (width: number, height: number) => async (): Promise<FetchedImage> => ({
  bytes: pngImage(width, height, true),
  header: { format: "png", width, height },
  url: "https://i.example.com/cat.png",
});
const okLoad = loadPng(4, 3);

test("the box ignores the click that comes right after it opens, the second half of a double-click", async () => {
  // Right after, also when the first renders take longer than DOUBLE_CLICK_MS.
  const startClock = stopClickClock();
  onTestFinished(startClock);
  const overlay = await renderOverlay(okLoad);
  try {
    await overlay.screen();
    await act(() => overlay.mockMouse.click(50, 12));
    expect(overlay.closed).toEqual([]);
    startClock();
    await Bun.sleep(DOUBLE_CLICK_MS + 20);
    // A click outside the box, on the backdrop, closes it too.
    await act(() => overlay.mockMouse.click(1, 1));
    expect(overlay.closed).toEqual([1]);
  } finally {
    await overlay.destroy();
  }
});

test("a link honk picked waits for Enter: until then nothing loads", async () => {
  const loads: string[] = [];
  const overlay = await renderOverlay(async (href) => {
    loads.push(href);
    return okLoad();
  }, true);
  try {
    const screen = await overlay.screen();
    expect(screen).toContain("Load cat.png from i.example.com?");
    expect(screen).toContain("Enter loads it, any other key closes");
    expect(loads).toEqual([]);
    await act(async () => overlay.mockInput.pressEnter());
    expect(await overlay.screen()).toContain("cat.png  4 x 3 PNG");
    expect(loads).toEqual(["https://i.example.com/cat.png"]);
    expect(overlay.closed).toEqual([]);
  } finally {
    await overlay.destroy();
  }
});

test("in an 80-column terminal, the box still says that Enter loads the link", async () => {
  const overlay = await renderOverlay(okLoad, true, 80);
  try {
    const screen = await overlay.screen();
    expect(screen).toContain("Load cat.png from i.example.com?");
    expect(screen).toContain("Enter loads it, any other key closes");
  } finally {
    await overlay.destroy();
  }
});

test("the caption names the host that served the image, and the link's host when they differ", async () => {
  expect(hostsText("https://i.example.com/cat.png", undefined)).toBe("i.example.com");
  expect(hostsText("https://i.example.com/cat.png", "https://i.example.com/cat2.png")).toBe("i.example.com");
  expect(hostsText("https://trusted.example/r?to=x.png", "https://evil.example/a.png")).toBe("evil.example via trusted.example");
  const overlay = await renderOverlay(async () => ({ ...(await okLoad()), url: "https://evil.example/a.png" }));
  try {
    expect(await overlay.screen()).toContain("from evil.example via i.example.com");
  } finally {
    await overlay.destroy();
  }
});

test("the overlay shows the image with its size, type and host", async () => {
  const overlay = await renderOverlay(okLoad);
  try {
    const screen = await overlay.screen();
    expect(screen).toContain("cat.png  4 x 3 PNG, 1 KB, from i.example.com");
    expect(screen).toContain("any key closes");
  } finally {
    await overlay.destroy();
  }
});

test("the overlay shows honk's own sentence for an error, never the error's own text", async () => {
  let overlay = await renderOverlay(() => Promise.reject(new PreviewError("The image is larger than 10 MB, so honk stopped loading it.")));
  try {
    expect(await overlay.screen()).toContain("The image is larger than 10 MB");
  } finally {
    await overlay.destroy();
  }
  overlay = await renderOverlay(() => Promise.reject(new Error("\x1b]0;evil\x07 from somewhere")));
  try {
    const screen = await overlay.screen();
    expect(screen).toContain("honk could not show the image.");
    expect(screen).not.toContain("evil");
  } finally {
    await overlay.destroy();
  }
});

test("bytes that do not decode show as an error, not a crash", async () => {
  const overlay = await renderOverlay(async () => ({
    bytes: new TextEncoder().encode("<html>"),
    header: { format: "png" as const, width: 4, height: 3 },
    url: "",
  }));
  try {
    expect(await overlay.screen()).toContain("honk cannot read this kind of image.");
  } finally {
    await overlay.destroy();
  }
});

const noLog = { off: "no log in this test" } as never;

test('with "preview": "off", /preview makes no request and says how to turn previews on', async () => {
  const app = await renderApp(noLog, undefined, { imageProtocol: undefined });
  try {
    // On the welcome screen, "/" opens the omnibox, and the rest goes into its input.
    await act(async () => app.mockInput.typeText("/"));
    await act(async () => app.mockInput.typeText(`preview ${link()}`));
    await act(async () => app.mockInput.pressEnter());
    await Bun.sleep(100);
    const screen = await app.screen();
    expect(screen).toContain("Image previews are off.");
    expect(screen).not.toContain("Loading");
    expect(requests).toBe(0);
    expect(PREVIEWS_OFF_TEXT).toContain('"images": {"preview": "click"}');
  } finally {
    await app.destroy();
  }
});

test("/preview of a loopback link opens the overlay, refuses it, and makes no request; a key closes it", async () => {
  const app = await renderApp(noLog, undefined, { imageProtocol: "blocks" });
  try {
    // On the welcome screen, "/" opens the omnibox, and the rest goes into its input.
    await act(async () => app.mockInput.typeText("/"));
    await act(async () => app.mockInput.typeText(`preview ${link()}`));
    await act(async () => app.mockInput.pressEnter());
    const screen = await app.screenUntil((s) => s.includes("private, local or reserved"));
    expect(screen).toContain("honk does not load images from 127.0.0.1");
    expect(requests).toBe(0);
    await act(async () => app.mockInput.pressKey("x"));
    expect(await app.screen()).not.toContain("any key closes");
  } finally {
    await app.destroy();
  }
});

test("/preview alone in a buffer with no image link says so", async () => {
  const app = await renderApp(noLog, undefined, { imageProtocol: "auto" });
  try {
    // On the welcome screen, "/" opens the omnibox, and the rest goes into its input.
    await act(async () => app.mockInput.typeText("/"));
    await act(async () => app.mockInput.typeText("preview"));
    await act(async () => app.mockInput.pressEnter());
    expect(await app.screen()).toContain(NO_IMAGE_LINK_TEXT.slice(0, 30));
  } finally {
    await app.destroy();
  }
});

test("a small image keeps its own size in cells, and a large one shrinks to the room in its shape", () => {
  const cell = { width: 8, height: 16 };
  const room = { width: 70, height: 20 };
  expect(imageCells({ width: 240, height: 160 }, room, cell)).toEqual({ width: 30, height: 10 });
  expect(imageCells({ width: 4, height: 3 }, room, cell)).toEqual({ width: 1, height: 1 });
  // Too large: both sides shrink by one factor, so the shape stays.
  expect(imageCells({ width: 4000, height: 3000 }, room, cell)).toEqual({ width: 53, height: 20 });
  expect(imageCells({ width: 4000, height: 100 }, room, cell)).toEqual({ width: 70, height: 1 });
});

test("the cell size follows the protocol and the terminal's pixel size", () => {
  // Half blocks draw 1 x 2 pixels in a cell, whatever the terminal.
  expect(cellPixels("blocks", { width: 1600, height: 1020 }, 100, 30)).toEqual({ width: 1, height: 2 });
  // 16 x 34 screen pixels a cell is a HiDPI screen: an image pixel takes 2 x 2 of them.
  expect(cellPixels("kitty", { width: 1600, height: 1020 }, 100, 30)).toEqual({ width: 8, height: 17 });
  // During a resize the terminal is asked again: the last answer still holds.
  expect(cellPixels("kitty", null, 120, 40)).toEqual({ width: 8, height: 17 });
  expect(cellPixels("sixel", { width: 900, height: 600 }, 100, 30)).toEqual({ width: 9, height: 20 });
});

test("the overlay draws a small image at its own size, not stretched to the box", async () => {
  // 6 x 4 pixels in half blocks: 6 cells by 2 rows, in a box of about 75 by 18.
  const overlay = await renderOverlay(loadPng(6, 4));
  try {
    const rows = (await overlay.screen()).split("\n").filter((row) => row.includes("\u2588"));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.match(/\u2588+/)![0]).toHaveLength(6);
  } finally {
    await overlay.destroy();
  }
});

test("the caption drops the hint, then the size, then the host, and never cuts a word", () => {
  const full = "wide.png  725 x 380 PNG, 67 KB, from github.com";
  const at = (width: number) => overlayCaption("wide.png", "725 x 380 PNG, 67 KB", "github.com", width);
  expect(at(80)).toEqual({ text: full, hint: "any key closes" });
  // The width the bug showed: about 58 columns of box, 54 inside.
  expect(at(54)).toEqual({ text: full, hint: "" });
  expect(at(40)).toEqual({ text: "wide.png  from github.com", hint: "any key closes" });
  expect(at(24)).toEqual({ text: "wide.png", hint: "any key closes" });
  expect(at(12)).toEqual({ text: "wide.png", hint: "" });
  expect(at(6).text).toHaveLength(6);
  expect(at(6).text.startsWith("wid")).toBe(true);
  // While loading there is no size yet.
  expect(overlayCaption("wide.png", undefined, "github.com", 80)).toEqual({ text: "wide.png  from github.com", hint: "any key closes" });
});

test("/preview alone opens the newest of seven image links, each in its own message from the same nick", async () => {
  // The setup of a report from testing in Ghostty, where the newest-link pick opened animated.gif.
  const irc = await FakeIrcd.start({ network: "alpha" });
  const manager = new IrcManager();
  const opened: string[] = [];
  try {
    manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
    await manager.connectServer("alpha");
    await until(() => findBuffer(manager.getSnapshot().servers[0], "#honk") !== undefined);
    await act(async () => manager.setActive("alpha", "#honk"));
    // No download: the test records which link the overlay asked for.
    const load = async (href: string): Promise<FetchedImage> => {
      opened.push(href);
      return loadPng(4, 3)();
    };
    const app = await renderApp(noLog, manager, { imageProtocol: "blocks", loadImage: load });
    try {
      const base = "https://github.com/agustingianni/honk/raw/pr-images/411/test/";
      const names = ["wide.png", "transparent.png", "photo.jpg", "big.jpg", "still.gif", "animated.gif", "photo.webp"];
      for (const name of names) irc.say("alice", "#honk", `${name} ${base}${name}`);
      await app.screenUntil((s) => s.includes("[image] photo.webp"));
      await act(async () => app.mockInput.typeText("/preview"));
      await act(async () => app.mockInput.pressEnter());
      expect(await app.screenUntil((s) => s.includes("Enter loads it"))).toContain("Load photo.webp from github.com?");
      // honk picked the link, so nothing loads before Enter.
      expect(opened).toEqual([]);
      // A link posted now does not take the place of the one on screen.
      irc.say("mallory", "#honk", "https://evil.example/x.png");
      await until(() => newestImageLink(findBuffer(manager.getSnapshot().servers[0]!, "#honk")!.messages) === "https://evil.example/x.png");
      await act(async () => app.mockInput.pressEnter());
      await app.screenUntil((s) => s.includes("4 x 3 PNG"));
      expect(opened).toEqual([`${base}photo.webp`]);
    } finally {
      await app.destroy();
    }
  } finally {
    manager.disconnectAll();
    await irc.stop();
  }
});

test("/preview from the omnibox closes it, and a click elsewhere closes the box and does nothing else", async () => {
  const irc = await FakeIrcd.start({ network: "alpha" });
  const manager = new IrcManager();
  const opened: string[] = [];
  try {
    manager.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
    await manager.connectServer("alpha");
    await until(() => findBuffer(manager.getSnapshot().servers[0], "#honk") !== undefined);
    await act(async () => manager.setActive("alpha", "#honk"));
    const load = async (href: string): Promise<FetchedImage> => {
      opened.push(href);
      return loadPng(4, 3)();
    };
    const app = await renderApp(noLog, manager, { imageProtocol: "blocks", loadImage: load });
    try {
      irc.say("alice", "#honk", "https://i.example.com/cat.png");
      await app.screenUntil((s) => s.includes("[image] cat.png"));
      await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
      await app.screenUntil((s) => s.includes("Jump to buffer"));
      await act(async () => app.mockInput.typeText("/preview https://i.example.com/cat.png"));
      await act(async () => app.mockInput.pressEnter());
      await Bun.sleep(DOUBLE_CLICK_MS + 50);
      const screen = (await app.screenUntil((s) => s.includes("any key closes"))).split("\n");
      expect(opened).toEqual(["https://i.example.com/cat.png"]);
      // The omnibox closed, so it no longer takes keys under the box.
      expect(screen.join("\n")).not.toContain("Jump to buffer");
      // A click on a sidebar row closes the box, and does not switch the buffer.
      await Bun.sleep(DOUBLE_CLICK_MS);
      const status = cellOf(screen, "*status", 0, 1);
      await act(() => app.mockMouse.click(status.x, status.y));
      await Bun.sleep(50);
      expect(await app.screen()).not.toContain("any key closes");
      expect(manager.getSnapshot().active?.buffer).toBe(key("#honk"));
    } finally {
      await app.destroy();
    }
  } finally {
    manager.disconnectAll();
    await irc.stop();
  }
});
