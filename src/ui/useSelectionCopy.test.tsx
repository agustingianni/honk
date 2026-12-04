import { afterEach, describe, expect, test } from "bun:test";
import { useKeyboard } from "@opentui/react";
import { testRender } from "@opentui/react/test-utils";
import { act, useMemo, useState } from "react";
import type { CopyText } from "../clipboard.ts";
import { quitText } from "../irc/eventText.ts";
import { buffer, cellOf, firstLineNumber, server } from "../testFixtures.ts";
import type { ChatMessage } from "../types.ts";
import { ChatPane } from "./ChatPane.tsx";
import { applyTimeFormat, DEFAULT_TIME_FORMAT } from "./timeFormat.ts";
import { useSelectionCopy, type Copied } from "./useSelectionCopy.ts";

const at = (min: number) => new Date(2026, 10, 27, 14, min).getTime();

/** `n` Lines from kai, "line 1" to "line n", a second apart, ids m1 to mn. */
const lines = (n: number): ChatMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i + 1}`, timestamp: at(0) + i * 1000, timeFromServer: false, kind: "message", from: "kai", text: `line ${i + 1}`,
  }));

const MESSAGES: ChatMessage[] = [
  { id: "a", timestamp: at(2), timeFromServer: false, kind: "message", from: "kai", text: "0.9.8 adds renderer-wide selection colors" },
  // Grouped under kai's first line: drawn with no time and no nick.
  { id: "b", timestamp: at(3), timeFromServer: false, kind: "message", from: "kai", text: "café Привет 🎉 done" },
  { id: "c", timestamp: at(4), timeFromServer: false, kind: "action", from: "fern", text: "waves" },
  // U+202E would make "gpj.exe" show as "exe.jpg" where the text is pasted.
  { id: "d", timestamp: at(5), timeFromServer: false, kind: "message", from: "eve", text: "photo\u202Egpj.exe" },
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
  options: { inputFocused?: boolean; messages?: ChatMessage[]; older?: ChatMessage[]; copyText?: CopyText } = {},
) {
  const copies: string[] = [];
  const keys: string[] = [];
  const sent: string[] = [];
  const copyText: CopyText = async (text) => {
    copies.push(text);
    return options.copyText ? options.copyText(text) : "copied";
  };
  let notice: Copied | null = null;
  let loads = 0;
  function Screen() {
    notice = useSelectionCopy(copyText);
    // `older` comes in front of the messages the first time ChatPane asks, as from the Log.
    const [messages, setMessages] = useState(options.messages ?? MESSAGES);
    const chan = useMemo(() => buffer("#honk", { messages }), [messages]);
    const srv = useMemo(() => server("test", [chan], { nick: "me" }), [chan]);
    const older = options.older;
    const onLoadOlder = older
      ? () => {
          if (loads++ > 0) return 0;
          setMessages((m) => [...older, ...m]);
          return older.length;
        }
      : undefined;
    useKeyboard((key) => keys.push(key.ctrl ? `ctrl+${key.name}` : key.name));
    return (
      <ChatPane
        server={srv}
        buffer={chan}
        inputFocused={options.inputFocused ?? false}
        paneWidth={50}
        onSubmit={(line) => void sent.push(line)}
        onPasteLines={() => {}}
        onSelectUser={() => {}}
        onJoinChannel={() => {}}
        onLoadOlder={onLoadOlder}
      />
    );
  }
  // As in src/index.tsx: honk quits on Ctrl+C itself, the renderer does not.
  // As in src/index.tsx: a click in the chat does not take the focus from the input.
  const r = await testRender(<Screen />, { width: 50, height: 18, exitOnCtrlC: false, autoFocus: false });
  destroy = () => act(() => r.renderer.destroy());
  await r.renderOnce();
  const screen = r.captureCharFrame().split("\n");
  /** The cell of `text` on the screen, plus `dx` cells. */
  const cell = (text: string, dx = 0) => cellOf(screen, text, 0, dx);
  const click = async ({ x, y }: { x: number; y: number }, times = 1) => {
    for (let i = 0; i < times; i++) await act(() => r.mockMouse.click(x, y));
    await settle();
  };
  /** Types "hello world" in the input, then selects its last `n` letters with Shift+Left. */
  const selectInInput = async (n: number) => {
    await act(async () => r.mockInput.typeText("hello world"));
    for (let i = 0; i < n; i++) await act(async () => r.mockInput.pressArrow("left", { shift: true }));
  };
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    await act(() => r.mockMouse.drag(from.x, from.y, to.x, to.y));
    await settle();
  };
  /** Lets up to `n` renders and the work after them run, or fewer once `done`. */
  const renders = async (n: number, done = () => false) => {
    for (let i = 0; i < n && !done(); i++) {
      await act(() => r.renderer.idle());
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    }
  };
  /**
   * Presses Shift+Up or Shift+Down, plus `mods`, and waits for its copy: a press
   * at the edge scrolls and waits for a render, maybe two. A press that copies
   * nothing waits the most.
   */
  const shiftArrow = async (dir: "up" | "down" | "left" | "right", mods: { ctrl?: boolean } = {}) => {
    const before = copies.length;
    await act(async () => r.mockInput.pressArrow(dir, { shift: true, ...mods }));
    await settle();
    await renders(3, () => copies.length !== before);
  };
  /** N in the first "line N" on the screen as it is now. */
  const topLine = async () => {
    await act(() => r.renderOnce());
    return firstLineNumber(r.captureCharFrame());
  };
  const selected = () => r.renderer.getSelection() !== null;
  return { ...r, copies, keys, sent, screen, cell, click, drag, selectInInput, shiftArrow, renders, topLine, selected, notice: () => notice, loads: () => loads };
}

/** A copy with the time and nick of each log line left out: "14:00 <kai> line 2" -> "line 2". */
const said = (copy: string | undefined) => copy?.replace(/^\d\d:\d\d <[^>]+> /gm, "") ?? "";

/** Lets the copy's promise and the notice settle. */
const settle = () => act(() => Promise.resolve());

describe("copy on release", () => {
  test("a drag over several Lines copies each one as a log line, a grouped one too", async () => {
    const h = await setup();
    await h.drag(h.cell("14:02"), h.cell("waves", 4));
    expect(h.copies).toEqual([
      [
        "14:02 <kai> 0.9.8 adds renderer-wide selection colors",
        // Grouped: the screen shows no time and no nick, the copy does.
        "14:03 <kai> café Привет 🎉 done",
        "14:04 * fern waves",
      ].join("\n"),
    ]);
    // Characters, not UTF-16 units: the emoji counts once.
    expect(h.notice()).toEqual({ result: "copied", chars: [...h.copies[0]!].length });
  });

  test("a folded run of joins copies as the one line the screen shows", async () => {
    const join = (id: string, nick: string, min: number): ChatMessage => ({
      id, timestamp: at(min), timeFromServer: false, kind: "join", event: { nick, move: "join" }, text: `${nick} joined #honk`,
    });
    const h = await setup({ messages: [MESSAGES[0]!, join("j1", "ann", 3), join("j2", "ben", 3), join("j3", "cy", 4), MESSAGES[2]!] });
    await h.drag(h.cell("0.9.8"), h.cell("waves", 4));
    expect(h.copies).toEqual([
      ["14:02 <kai> 0.9.8 adds renderer-wide selection colors", "14:03 -!- ann, ben, cy joined", "14:04 * fern waves"].join("\n"),
    ]);
  });

  test("a drag inside one message copies only the selected part", async () => {
    const h = await setup();
    await h.drag(h.cell("Привет"), h.cell("🎉", 1));
    expect(h.copies).toEqual(["Привет 🎉"]);
  });

  test("a double-click copies the word, and a triple-click the whole message, wrapped lines joined", async () => {
    const h = await setup();
    const word = h.cell("colors", 2);
    await h.click(word, 2);
    expect(h.copies).toEqual(["colors"]);
    await h.click(word);
    expect(h.copies).toEqual(["colors", "0.9.8 adds renderer-wide selection colors"]);
  });

  test("a drag over a draft/multiline message with wide text and a blank line copies its lines", async () => {
    // Halloy crashed here: it cut UTF-8 inside a character (squidowl/halloy#2391).
    const h = await setup({
      messages: [{ id: "m", timestamp: at(2), timeFromServer: false, kind: "message", from: "kai", text: "日本語です\n\n二行目 🎉\nend" }],
    });
    await h.drag(h.cell("日本語"), h.cell("end", 2));
    expect(h.copies).toEqual(["日本語です\n\n二行目 🎉\nend"]);
  });

  describe("honk's own message with a command on a line of its own", () => {
    const fp = "81:A8:20:EC:29:FD:79:2E:C5:98:64:0B:E1:9E:CF:B8:40:89:29:8B:7E:FD:2E:33:F6:01:C8:81:89:34:DC:76";
    const text = `The certificate was rejected.\nhonk stopped reconnecting.\nIf this is your own server, type:\n  /trust ${fp}\nThen it connects.`;
    const messages: ChatMessage[] = [{ id: "e", timestamp: at(2), timeFromServer: false, kind: "error", text }];

    test("a drag over the command copies only the command, though it wraps over rows", async () => {
      const h = await setup({ messages });
      await h.drag(h.cell("/trust"), h.cell("DC:76", 4));
      expect(h.copies).toEqual([`/trust ${fp}`]);
    });

    test("a drag over the whole message copies it with its line breaks and indent", async () => {
      const h = await setup({ messages });
      await h.drag(h.cell("The certificate"), h.cell("connects.", 8));
      expect(h.copies).toEqual([text]);
    });
  });

  test("hidden bidi characters from the server are not copied", async () => {
    const h = await setup();
    await h.drag(h.cell("photo"), h.cell("exe", 2));
    expect(h.copies).toEqual(["photogpj.exe"]);
  });

  test("control characters hidden in a line are not copied", async () => {
    // An ESC in a quit reason could end a shell's bracketed paste. The color code is not drawn.
    const text = quitText("mal", "bye \x1b[201~echo hi \x03" + "4red");
    const quit: ChatMessage = { id: "q", timestamp: at(6), timeFromServer: false, kind: "part", event: { nick: "mal", move: "quit" }, text };
    const h = await setup({ messages: [quit] });
    await h.drag(h.cell("bye"), h.cell("red)", 3));
    expect(h.copies).toEqual(["bye [201~echo hi red)"]);
  });

  test("copies run in order, and the last one decides the notice", async () => {
    // The double-click's copy is slow and fails; the triple-click's copy is quick.
    let calls = 0;
    const h = await setup({
      copyText: async () => (++calls === 1 ? new Promise((r) => setTimeout(() => r("failed"), 300)) : "copied"),
    });
    const word = h.cell("colors", 2);
    await h.click(word, 3);
    await act(() => new Promise((r) => setTimeout(r, 400)));
    expect(h.copies).toEqual(["colors", "0.9.8 adds renderer-wide selection colors"]);
    expect(h.notice()).toEqual({ result: "copied", chars: 41 });
  });

  test("a plain click copies nothing", async () => {
    const h = await setup();
    const word = h.cell("waves", 1);
    await h.click(word);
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
    await h.click(word);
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

  test("Shift+Down after a triple-click adds whole Lines as a log, and Shift+Up takes them away", async () => {
    const h = await setup();
    // "colors" is on the second row of kai's wrapped first message.
    await h.click(h.cell("colors", 2), 3);
    const line = "0.9.8 adds renderer-wide selection colors";
    expect(h.copies.at(-1)).toBe(line);
    await h.shiftArrow("down");
    // The grouped Line gets its own time and nick too.
    expect(h.copies.at(-1)).toBe(`14:02 <kai> ${line}\n14:03 <kai> café Привет 🎉 done`);
    await h.shiftArrow("down");
    expect(h.copies.at(-1)).toBe(`14:02 <kai> ${line}\n14:03 <kai> café Привет 🎉 done\n14:04 * fern waves`);
    await h.shiftArrow("up");
    expect(h.copies.at(-1)).toBe(`14:02 <kai> ${line}\n14:03 <kai> café Привет 🎉 done`);
    expect(h.selected()).toBe(true);
    expect(h.keys).toEqual([]);
  });

  test("a selection of several Lines is highlighted from the pane's left edge, so the time and nick show as copied", async () => {
    const h = await setup();
    await h.click(h.cell("colors", 2), 3);
    // One Line: only its text is highlighted.
    expect(h.renderer.getSelection()!.getSelectedText()).toBe("0.9.8 adds renderer-wide selection colors");
    await h.shiftArrow("down");
    await h.shiftArrow("down");
    // The highlighted cells, by row: the grouped Line has no time and nick on screen.
    const rows = h.renderer.getSelection()!.getSelectedText().split("\n");
    expect(rows.map((row) => row.replace(/ /g, ""))).toEqual([
      "14:02kai0.9.8addsrenderer-wideselectioncolors",
      "caféПривет🎉done",
      "14:04*fernwaves",
    ]);
    // Back to one Line: only its text again, and so is the copy.
    await h.shiftArrow("up");
    await h.shiftArrow("up");
    expect(h.renderer.getSelection()!.getSelectedText()).toBe("0.9.8 adds renderer-wide selection colors");
    expect(h.copies.at(-1)).toBe("0.9.8 adds renderer-wide selection colors");
  });

  test("after a triple-click on a wrapped message's first row, one Shift+Down adds the next message", async () => {
    const h = await setup();
    await h.click(h.cell("renderer-wide"), 3);
    await h.shiftArrow("down");
    expect(said(h.copies.at(-1))).toBe("0.9.8 adds renderer-wide selection colors\ncafé Привет 🎉 done");
  });

  test("Shift+Down at the bottom of the chat does nothing: no copy, and the input's text is not taken", async () => {
    const h = await setup();
    await h.click(h.cell("photo"), 3);
    const copies = h.copies.length;
    for (let i = 0; i < 12; i++) await h.shiftArrow("down");
    expect(h.copies.length).toBe(copies);
    expect(h.renderer.getSelection()?.getSelectedText()).toBe("photo\u202Egpj.exe");
    expect(h.keys).toEqual([]);
  });

  test("Ctrl+Shift+Down is not taken: it clears the selection and does its normal job", async () => {
    const h = await setup();
    await h.click(h.cell("waves", 1), 2);
    await h.shiftArrow("down", { ctrl: true });
    expect(h.selected()).toBe(false);
    expect(h.keys).toEqual(["ctrl+down"]);
  });

  test("Shift+Up at the top of the pane scrolls up and adds the older line", async () => {
    // More lines than the pane shows: it starts at the bottom, line 30.
    const many = lines(30);
    const h = await setup({ messages: many });
    const firstLine = await h.topLine();
    await h.click(h.cell(`line ${firstLine}`), 3);
    expect(said(h.copies.at(-1))).toBe(`line ${firstLine}`);
    const upTo = (n: number) => Array.from({ length: firstLine - n + 1 }, (_, i) => `line ${n + i}`).join("\n");
    await h.shiftArrow("up");
    expect(said(h.copies.at(-1))).toBe(upTo(firstLine - 1));
    // Past several screens to the first line. The start stays on its line though
    // the pane scrolled away from it.
    while (said(h.copies.at(-1)) !== upTo(1) && h.copies.length < 40) await h.shiftArrow("up");
    expect(said(h.copies.at(-1))).toBe(upTo(1));
    // Above line 1 is only the day line, which is no Line: nothing more to copy.
    // The press scrolls up to see that, and back, over several renders.
    const copies = h.copies.length;
    await h.shiftArrow("up");
    await h.renders(12);
    expect(h.copies.length).toBe(copies);
    // Back down: line 1 goes.
    await h.shiftArrow("down");
    expect(said(h.copies.at(-1))).toBe(upTo(2));
    // On down past the start and the bottom edge: the pane scrolls down again.
    const pastStart = `line ${firstLine}\nline ${firstLine + 1}`;
    while (said(h.copies.at(-1)) !== pastStart && h.copies.length < 80) await h.shiftArrow("down");
    expect(said(h.copies.at(-1))).toBe(pastStart);
  });

  test("Shift+Up past the 100 drawn rows draws more above, and the start stays on its line", async () => {
    // ChatPane draws only the last rows of a long Buffer (see feedWindow.ts).
    const many = lines(130);
    const h = await setup({ messages: many });
    const firstLine = await h.topLine();
    await h.click(h.cell(`line ${firstLine}`), 3);
    while (!said(h.copies.at(-1)).startsWith("line 1\n") && h.copies.length < 200) await h.shiftArrow("up");
    const got = said(h.copies.at(-1)).split("\n");
    expect(got).toEqual(Array.from({ length: firstLine }, (_, i) => `line ${i + 1}`));
  }, 30_000);

  test("Shift+Up at the very top loads older Lines from the Log and goes on into them", async () => {
    const say = (id: string, i: number, text: string): ChatMessage => ({
      id, timestamp: at(0) + i * 1000, timeFromServer: false, kind: "message", from: "kai", text,
    });
    const older = Array.from({ length: 10 }, (_, i) => say(`o${i}`, i, `older ${i}`));
    const newer = Array.from({ length: 20 }, (_, i) => say(`n${i}`, 100 + i, `newer ${i}`));
    const h = await setup({ messages: newer, older });
    const top = /newer \d+/.exec(h.screen.find((row) => /newer \d+/.test(row))!)![0];
    await h.click(h.cell(top), 3);
    while (!said(h.copies.at(-1)).includes("older 8") && h.copies.length < 80) await h.shiftArrow("up");
    expect(h.loads()).toBeGreaterThan(0);
    const got = said(h.copies.at(-1)).split("\n");
    expect(got[0]).toBe("older 8");
    expect(got.at(-1)).toBe(top);
    expect(got).toContain("newer 0");
  });

  test("Shift+Down from far up to the very end keeps the start of the selection drawn", async () => {
    // At the very end ChatPane draws only the last 100 rows, unless text is selected.
    const many = lines(130);
    const h = await setup({ messages: many, inputFocused: true });
    // PageUp past the 100 drawn rows: ChatPane draws more above.
    for (let i = 0; i < 30 && (await h.topLine()) >= 30; i++) {
      await act(async () => h.mockInput.pressKey("\x1b[5~"));
      await act(() => h.renderer.idle());
    }
    const startLine = await h.topLine();
    expect(startLine).toBeLessThan(30);
    await h.click(cellOf(h.captureCharFrame().split("\n"), `line ${startLine}`, 0, 0), 3);
    expect(said(h.copies.at(-1))).toBe(`line ${startLine}`);
    while (!said(h.copies.at(-1)).endsWith("line 130") && h.copies.length < 150) await h.shiftArrow("down");
    const got = said(h.copies.at(-1)).split("\n");
    expect(got[0]).toBe(`line ${startLine}`);
    expect(got).toHaveLength(130 - startLine + 1);
  }, 60_000);

  test("a drag from the header over several Lines keeps its start on the first Line while Shift+Down scrolls", async () => {
    const h = await setup({ messages: lines(30), inputFocused: true });
    // PageUp, so Shift+Down at the bottom edge has to scroll. The page slides over
    // several frames: wait until it stops.
    await act(async () => h.mockInput.pressKey("\x1b[5~"));
    let first = await h.topLine();
    for (let i = 0, last = -1; i < 50 && first !== last; i++) {
      last = first;
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      first = await h.topLine();
    }
    // From the channel name in the header down to the second Line on the screen.
    const screen = h.captureCharFrame().split("\n");
    await h.drag(cellOf(screen, "#honk", 0, 0), cellOf(screen, `line ${first + 1}`, 0, 2));
    const start = said(h.copies.at(-1)).split("\n")[0]!;
    while (!said(h.copies.at(-1)).endsWith("line 30") && h.copies.length < 40) await h.shiftArrow("down");
    const got = said(h.copies.at(-1)).split("\n");
    // More Lines than the pane shows: it scrolled.
    expect(got.length).toBeGreaterThan(15);
    expect(got[0]).toBe(start);
    expect(got.at(-1)).toBe("line 30");
  });

  test("a held Shift+Up at the edge does not pile up presses", async () => {
    const many = lines(30);
    const h = await setup({ messages: many });
    const firstLine = await h.topLine();
    await h.click(h.cell(`line ${firstLine}`), 3);
    // Ten repeats arrive before any render: one runs, one waits, the rest are dropped.
    await act(async () => {
      for (let i = 0; i < 10; i++) h.mockInput.pressArrow("up", { shift: true });
    });
    await h.renders(10);
    const got = said(h.copies.at(-1)).split("\n");
    expect(got.length).toBeLessThanOrEqual(3);
    expect(got.length).toBeGreaterThan(1);
  });

  test("Shift+Right and Shift+Left move the end one character", async () => {
    const h = await setup();
    await h.drag(h.cell("selection"), h.cell("selection", 4));
    expect(h.copies.at(-1)).toBe("selec");
    await h.shiftArrow("right");
    expect(h.copies.at(-1)).toBe("select");
    await h.shiftArrow("left");
    await h.shiftArrow("left");
    expect(h.copies.at(-1)).toBe("sele");
    expect(h.keys).toEqual([]);
  });

  test("Shift+Right takes a wide character in one press", async () => {
    const h = await setup();
    await h.drag(h.cell("Привет"), h.cell("Привет", 6));
    expect(h.copies.at(-1)).toBe("Привет ");
    await h.shiftArrow("right");
    expect(h.copies.at(-1)).toBe("Привет 🎉");
    await h.shiftArrow("right");
    expect(h.copies.at(-1)).toBe("Привет 🎉 ");
  });

  test("Shift+Right after a double-click steps by words, the space between them one step", async () => {
    const h = await setup();
    await h.click(h.cell("adds"), 2);
    expect(h.copies.at(-1)).toBe("adds");
    await h.shiftArrow("right");
    expect(h.copies.at(-1)).toBe("adds ");
    await h.shiftArrow("right");
    expect(h.copies.at(-1)).toBe("adds renderer-wide");
    await h.shiftArrow("left");
    expect(h.copies.at(-1)).toBe("adds ");
  });

  test("with text typed in the input, Shift+Left selects there and keeps the clipboard", async () => {
    const h = await setup({ inputFocused: true });
    // Typing clears a chat selection, so the reply comes first, then the copy.
    await act(async () => h.mockInput.typeText("see the commit"));
    await h.click(h.cell("adds"), 2);
    expect(h.copies).toEqual(["adds"]);
    for (let i = 0; i < 6; i++) await h.shiftArrow("left");
    // The chat selection is cleared, nothing more is copied, and the input selected "commit".
    expect(h.copies).toEqual(["adds"]);
    await act(async () => h.mockInput.pressBackspace());
    await act(async () => h.mockInput.pressEnter());
    expect(h.sent).toEqual(["see the "]);
  });

  test("with the input focused but empty, Shift+Right still extends the chat selection", async () => {
    const h = await setup({ inputFocused: true });
    await h.click(h.cell("adds"), 2);
    await h.shiftArrow("right");
    expect(h.copies.at(-1)).toBe("adds ");
  });

  test("Shift+Right and Shift+Left on a selection of several Lines do nothing: it is whole Lines", async () => {
    const h = await setup();
    await h.drag(h.cell("selection"), h.cell("café", 1));
    const log = "14:02 <kai> 0.9.8 adds renderer-wide selection colors\n14:03 <kai> café Привет 🎉 done";
    expect(h.copies).toEqual([log]);
    await h.shiftArrow("right");
    await h.shiftArrow("left");
    expect(h.copies).toEqual([log]);
    expect(h.selected()).toBe(true);
  });

  test("Shift+Right after a triple-click does nothing: the selection is whole lines", async () => {
    const h = await setup();
    await h.click(h.cell("waves"), 3);
    const copies = h.copies.length;
    await h.shiftArrow("right");
    await h.shiftArrow("left");
    expect(h.copies.length).toBe(copies);
    expect(h.selected()).toBe(true);
  });

  test("Shift+Right at the end of a row does nothing, and stays on the row", async () => {
    const h = await setup();
    await h.drag(h.cell("photo"), h.cell("exe", 2));
    const copies = h.copies.length;
    await h.shiftArrow("right");
    expect(h.copies.length).toBe(copies);
    expect(h.renderer.getSelection()?.focus.y).toBe(h.cell("exe").y);
  });

  test("Shift+Down after a drag adds the next Line, and Shift+Up puts back the start of the drag", async () => {
    const h = await setup();
    await h.drag(h.cell("selection"), h.cell("selection", 4));
    expect(h.copies.at(-1)).toBe("selec");
    await h.shiftArrow("down");
    // Now it holds two Lines: both are copied whole, as a log.
    expect(said(h.copies.at(-1))).toBe("0.9.8 adds renderer-wide selection colors\ncafé Привет 🎉 done");
    await h.shiftArrow("up");
    // One Line again: the start of the drag is back where it was.
    expect(h.copies.at(-1)).toBe("selection colors");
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
    await h.selectInInput(6);
    await act(async () => h.mockInput.pressBackspace());
    await act(async () => h.mockInput.pressEnter());
    expect(h.sent).toEqual(["hello"]);
  });

  test("Shift+Up with text selected in the input stays in the input", async () => {
    const h = await setup({ inputFocused: true });
    await h.selectInInput(5);
    await h.shiftArrow("up");
    expect(h.copies).toEqual([]);
    // The input still has a selection, so Ctrl+C copies it.
    expect(h.selected()).toBe(true);
    await act(async () => h.mockInput.pressCtrlC());
    await settle();
    expect(h.copies).toHaveLength(1);
  });

  test("Ctrl+C copies the selected text and does not quit; a second Ctrl+C does its normal job", async () => {
    const h = await setup({ inputFocused: true });
    await h.selectInInput(5);
    await act(async () => h.mockInput.pressCtrlC());
    await settle();
    expect(h.copies).toEqual(["world"]);
    expect(h.keys.filter((k) => k === "ctrl+c")).toEqual([]);
    await act(async () => h.mockInput.pressCtrlC());
    expect(h.copies).toEqual(["world"]);
    expect(h.keys.filter((k) => k === "ctrl+c")).toEqual(["ctrl+c"]);
  });
});
