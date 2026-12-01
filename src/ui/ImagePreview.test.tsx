import { afterAll, beforeEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { NO_IMAGE_LINK_TEXT, PREVIEWS_OFF_TEXT } from "../App.tsx";
import { PreviewError } from "../images/fetchImage.ts";
import { pngImage } from "../images/testImages.ts";
import { renderApp } from "../testApp.tsx";
import { buffer, cellOf } from "../testFixtures.ts";
import type { ChatMessage } from "../types.ts";
import { ChatPane } from "./ChatPane.tsx";
import { ImageOverlay, ImagePreviewContext, type ImagePreviewActions } from "./ImagePreview.tsx";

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

function line(text: string): ChatMessage {
  const timestamp = new Date();
  timestamp.setHours(12, 0, 0, 0);
  return { id: "m1", timestamp, kind: "message", from: "olaf", text };
}

async function renderChat(text: string, preview: ImagePreviewActions | null) {
  const { renderOnce, captureCharFrame, mockMouse, renderer } = await testRender(
    <ImagePreviewContext.Provider value={preview}>
      <ChatPane
        server={undefined}
        buffer={buffer("#honk", { messages: [line(text)] })}
        inputFocused={false}
        paneWidth={90}
        onSubmit={() => {}}
        onPasteLines={() => {}}
        onSelectUser={() => {}}
        onJoinChannel={() => {}}
      />
    </ImagePreviewContext.Provider>,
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
    expect(opened).toEqual([link()]);
    // The click only opens the overlay: the chat itself never fetches.
    expect(requests).toBe(0);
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

test("without the mouse, the placeholder names the key", async () => {
  const chat = await renderChat(`${link()}`, { open: () => {}, mouse: false });
  try {
    expect((await chat.screen()).join("\n")).toContain("[image] cat.png  (Ctrl+O shows the newest)");
  } finally {
    await chat.destroy();
  }
});

async function renderOverlay(load: (href: string) => Promise<never> | ReturnType<typeof okLoad>) {
  const closed: number[] = [];
  const { renderOnce, captureCharFrame, renderer } = await testRender(
    <ImageOverlay
      href="https://i.example.com/cat.png"
      protocol="blocks"
      screenWidth={100}
      screenHeight={24}
      onClose={() => closed.push(1)}
      load={load}
    />,
    { width: 100, height: 24 },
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
  return { screen, destroy: () => act(() => renderer.destroy()) };
}

const okLoad = async () => ({ bytes: pngImage(4, 3), header: { format: "png" as const, width: 4, height: 3 }, url: "" });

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

test('with "preview": "off", /preview and Ctrl+O make no request and say how to turn previews on', async () => {
  const app = await renderApp(noLog, undefined, { images: { preview: "off", protocol: "auto" } });
  try {
    await act(async () => app.mockInput.typeText(`/preview ${link()}`));
    await act(async () => app.mockInput.pressEnter());
    await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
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
  const app = await renderApp(noLog, undefined, { images: { preview: "click", protocol: "blocks" } });
  try {
    await act(async () => app.mockInput.typeText(`/preview ${link()}`));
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

test("Ctrl+O in a buffer with no image link says so", async () => {
  const app = await renderApp(noLog, undefined, { images: { preview: "click", protocol: "auto" } });
  try {
    await act(async () => app.mockInput.pressKey("o", { ctrl: true }));
    expect(await app.screen()).toContain(NO_IMAGE_LINK_TEXT.slice(0, 30));
  } finally {
    await app.destroy();
  }
});
