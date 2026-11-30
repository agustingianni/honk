import { afterEach, describe, expect, test } from "bun:test";
import { useKeyboard } from "@opentui/react";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import type { CopyResult } from "../clipboard.ts";
import { buffer, server } from "../testFixtures.ts";
import type { ChatMessage } from "../types.ts";
import { ChatPane } from "./ChatPane.tsx";
import { applyTimeFormat, DEFAULT_TIME_FORMAT } from "./timeFormat.ts";
import { useSelectionCopy } from "./useSelectionCopy.ts";

const at = (min: number) => new Date(2026, 10, 27, 14, min);

const MESSAGES: ChatMessage[] = [
  { id: "a", timestamp: at(2), kind: "message", from: "kai", text: "0.9.8 adds renderer-wide selection colors" },
  // Grouped under kai's first line: drawn with no time and no nick.
  { id: "b", timestamp: at(3), kind: "message", from: "kai", text: "café Привет 🎉 done" },
  { id: "c", timestamp: at(4), kind: "action", from: "fern", text: "waves" },
  // U+202E would make "gpj.exe" show as "exe.jpg" where the text is pasted.
  { id: "d", timestamp: at(5), kind: "message", from: "eve", text: "photo\u202Egpj.exe" },
];

let destroy: (() => void) | undefined;
afterEach(() => {
  destroy?.();
  destroy = undefined;
  applyTimeFormat(DEFAULT_TIME_FORMAT);
});

/**
 * The chat pane with useSelectionCopy, as in App. Narrow, so kai's first line
 * wraps. `keys` are the keys that got past the copy to the rest of honk.
 */
async function setup(
  options: { inputFocused?: boolean; messages?: ChatMessage[]; copyText?: (text: string) => Promise<CopyResult> } = {},
) {
  const copies: string[] = [];
  const keys: string[] = [];
  const sent: string[] = [];
  const copyText = async (text: string): Promise<CopyResult> => {
    copies.push(text);
    return options.copyText ? options.copyText(text) : "copied";
  };
  const chan = buffer("#honk", { messages: options.messages ?? MESSAGES });
  const srv = server("test", [chan], { nick: "me" });
  let notice: string | null = null;
  function Screen() {
    notice = useSelectionCopy(copyText);
    useKeyboard((key) => keys.push(key.ctrl ? `ctrl+${key.name}` : key.name));
    return (
      <ChatPane
        server={srv}
        buffer={chan}
        inputFocused={options.inputFocused ?? false}
        paneWidth={50}
        onSubmit={(line) => sent.push(line)}
        onPasteLines={() => {}}
        onSelectUser={() => {}}
        onJoinChannel={() => {}}
      />
    );
  }
  // As in src/index.tsx: honk quits on Ctrl+C itself, the renderer does not.
  const r = await testRender(<Screen />, { width: 50, height: 18, exitOnCtrlC: false });
  destroy = () => act(() => r.renderer.destroy());
  await r.renderOnce();
  const screen = r.captureCharFrame().split("\n");
  /** The cell of `text` on the screen, plus `dx` cells. */
  const cell = (text: string, dx = 0) => {
    const y = screen.findIndex((l) => l.includes(text));
    if (y === -1) throw new Error(`"${text}" is not on screen:\n${screen.join("\n")}`);
    return { x: screen[y]!.indexOf(text) + dx, y };
  };
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await act(() => r.mockMouse.drag(from.x, from.y, to.x, to.y));
    await settle();
  };
  const selected = () => r.renderer.getSelection() !== null;
  return { ...r, copies, keys, sent, screen, cell, drag, selected, notice: () => notice };
}

/** Lets the copy's promise and the notice settle. */
const settle = () => act(() => Promise.resolve());

describe("copy on release", () => {
  test("a drag from the time copies each message as the screen shows it, with the time and nick", async () => {
    const h = await setup();
    await h.drag(h.cell("14:02"), h.cell("waves", 4));
    expect(h.copies).toEqual([
      [
        "14:02 kai 0.9.8 adds renderer-wide selection colors",
        // Grouped: the screen shows no time and no nick.
        "café Привет 🎉 done",
        "14:04 * fern waves",
      ].join("\n"),
    ]);
    expect(h.notice()).toBe("copied");
  });

  test("a drag inside one message copies only the selected part", async () => {
    const h = await setup();
    await h.drag(h.cell("Привет"), h.cell("🎉", 1));
    expect(h.copies).toEqual(["Привет 🎉"]);
  });

  test("a double-click copies the word, and a triple-click the whole message, wrapped lines joined", async () => {
    const h = await setup();
    const word = h.cell("colors", 2);
    await act(() => h.mockMouse.click(word.x, word.y));
    await act(() => h.mockMouse.click(word.x, word.y));
    await settle();
    expect(h.copies).toEqual(["colors"]);
    await act(() => h.mockMouse.click(word.x, word.y));
    await settle();
    expect(h.copies).toEqual(["colors", "0.9.8 adds renderer-wide selection colors"]);
  });

  test("hidden bidi characters from the server are not copied", async () => {
    const h = await setup();
    await h.drag(h.cell("photo"), h.cell("exe", 2));
    expect(h.copies).toEqual(["photogpj.exe"]);
  });

  test("control characters hidden in a line are not copied", async () => {
    // A quit reason is drawn as it came. An ESC in a paste could end a shell's bracketed paste.
    const quit: ChatMessage = { id: "q", timestamp: at(6), kind: "part", event: { nick: "mal", move: "quit" }, text: "mal quit (bye \x1b[201~echo hi \x03" + "4red)" };
    const h = await setup({ messages: [quit] });
    await h.drag(h.cell("bye"), h.cell("red)", 3));
    expect(h.copies).toEqual(["bye [201~echo hi 4red)"]);
  });

  test("copies run in order, and the last one decides the notice", async () => {
    // The double-click's copy is slow and fails; the triple-click's copy is quick.
    let calls = 0;
    const h = await setup({
      copyText: async () => (++calls === 1 ? new Promise((r) => setTimeout(() => r("failed"), 300)) : "copied"),
    });
    const word = h.cell("colors", 2);
    for (let i = 0; i < 3; i++) await act(() => h.mockMouse.click(word.x, word.y));
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(h.copies).toEqual(["colors", "0.9.8 adds renderer-wide selection colors"]);
    expect(h.notice()).toBe("copied");
  });

  test("a plain click copies nothing", async () => {
    const h = await setup();
    const word = h.cell("waves", 1);
    await act(() => h.mockMouse.click(word.x, word.y));
    await settle();
    expect(h.copies).toEqual([]);
  });
});

describe("keys with a selection", () => {
  async function selectWord() {
    const h = await setup();
    const word = h.cell("waves", 1);
    await act(() => h.mockMouse.doubleClick(word.x, word.y));
    await settle();
    expect(h.copies).toEqual(["waves"]);
    return h;
  }

  test("Ctrl+C clears the selection and does not quit; a second Ctrl+C does its normal job", async () => {
    const h = await selectWord();
    await act(async () => h.mockInput.pressCtrlC());
    expect(h.selected()).toBe(false);
    expect(h.keys).toEqual([]);
    await act(async () => h.mockInput.pressCtrlC());
    expect(h.keys).toEqual(["ctrl+c"]);
  });

  test("Ctrl+C after a plain click does its normal job", async () => {
    const h = await setup();
    const word = h.cell("waves", 1);
    await act(() => h.mockMouse.click(word.x, word.y));
    await act(async () => h.mockInput.pressCtrlC());
    expect(h.keys).toEqual(["ctrl+c"]);
  });

  test("Esc only clears the selection", async () => {
    const h = await selectWord();
    await act(async () => h.mockInput.pressEscape());
    // A lone Esc byte may start a longer key, so the parser waits a moment for more.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(h.selected()).toBe(false);
    expect(h.keys).toEqual([]);
  });

  test("any other key clears the selection and then does its normal job", async () => {
    const h = await selectWord();
    await act(async () => h.mockInput.pressKey("x"));
    expect(h.selected()).toBe(false);
    expect(h.keys).toEqual(["x"]);
  });
});

describe("the input", () => {
  test("Shift+arrows still select text, and Backspace deletes it", async () => {
    const h = await setup({ inputFocused: true });
    await act(async () => h.mockInput.typeText("hello world"));
    for (let i = 0; i < 6; i++) await act(async () => h.mockInput.pressArrow("left", { shift: true }));
    await act(async () => h.mockInput.pressBackspace());
    await act(async () => h.mockInput.pressEnter());
    expect(h.sent).toEqual(["hello"]);
  });

  test("Ctrl+C copies the selected text and does not quit; a second Ctrl+C does its normal job", async () => {
    const h = await setup({ inputFocused: true });
    await act(async () => h.mockInput.typeText("hello world"));
    for (let i = 0; i < 5; i++) await act(async () => h.mockInput.pressArrow("left", { shift: true }));
    await act(async () => h.mockInput.pressCtrlC());
    await settle();
    expect(h.copies).toEqual(["world"]);
    expect(h.keys.filter((k) => k === "ctrl+c")).toEqual([]);
    await act(async () => h.mockInput.pressCtrlC());
    expect(h.copies).toEqual(["world"]);
    expect(h.keys.filter((k) => k === "ctrl+c")).toEqual(["ctrl+c"]);
  });
});
