import { describe, expect, test } from "bun:test";
import { cellWidth } from "./display.ts";
import { testRender } from "@opentui/react/test-utils";
import { act, createRef, useState, type ComponentProps } from "react";
import { parseColor, type RGBA, TextAttributes, type MousePointerStyle } from "@opentui/core";
import type { KeyInput } from "@opentui/core/testing";
import type { BufferState, ChatMessage, Move, ServerState } from "../types.ts";
import type { ChannelList } from "../irc/channelList.ts";
import { buffer, cellOf, firstLineNumber, nicks, server as testServer, storedLine } from "../testFixtures.ts";
import { nickColor, theme } from "../theme.ts";
import { ChatPane, type ChatPaneHandle, rowId } from "./ChatPane.tsx";
import { DOUBLE_CLICK_MS } from "./Clickable.tsx";
import { Drafts } from "./drafts.ts";
import type { WidthMemory } from "./useGrowingWidth.ts";
import { joinText, kickText, partText, quitText } from "../irc/eventText.ts";
import { describeEnd } from "../irc/replies.ts";
import { STATUS_BUFFER } from "../irc/names.ts";
import { storedMessages } from "../log/scrollback.ts";
import { dayLabel } from "./dayDivider.ts";
import { glyphs } from "./glyphs.ts";
import { manualFrames } from "./smoothScroll.ts";
import { applyTimeFormat, DEFAULT_TIME_FORMAT } from "./timeFormat.ts";

/** Noon today, so the buffer starts on today and gets no day divider. */
function noonToday(): Date {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  return date;
}

function message(i: number): ChatMessage {
  return {
    id: `m${i}`,
    timestamp: noonToday().getTime(),
    timeFromServer: false,
    kind: "message",
    from: "fern",
    text: `line ${i}`,
  };
}

type PaneProps = ComponentProps<typeof ChatPane>;

/** A #honk channel with no Lines, with `fields` on top. */
function fullBuffer(fields: Partial<BufferState> = {}): BufferState {
  return buffer(fields.name ?? "#honk", fields);
}

/** Every prop a ChatPane needs, with no server, an empty #honk and handlers that do nothing, then `props` on top. */
function paneProps(props: Partial<PaneProps> = {}): PaneProps {
  return {
    server: undefined,
    buffer: fullBuffer(),
    inputFocused: false,
    paneWidth: 60,
    onSubmit: () => {},
    onPasteLines: () => {},
    onSelectUser: () => {},
    onJoinChannel: () => {},
    ...props,
  };
}

/** Turns the wheel once over the pane at (10, 10), then runs `frames` until the slide ends. */
async function turnWheel(
  pane: { mockMouse: { scroll(x: number, y: number, direction: "up" | "down"): unknown } },
  frames: ReturnType<typeof manualFrames>,
  direction: "up" | "down",
) {
  await act(async () => {
    await pane.mockMouse.scroll(10, 10, direction);
  });
  await frames.runAll((run) => act(async () => run()));
}

/**
 * Renders a ChatPane for `buffer` (a #honk channel by default), on a server
 * where your nick is "me". Call `destroy` when done: it unmounts the React
 * tree, which is a state update.
 */
async function renderPane(
  buffer: Partial<BufferState>,
  width = 60,
  props: Partial<PaneProps> = {},
  serverFields: Partial<ServerState> = {},
) {
  const full = fullBuffer(buffer);
  const server = testServer("test", [full], { nick: "me", ...serverFields });
  const { renderOnce, captureCharFrame, captureSpans, mockMouse, mockInput, renderer } = await testRender(
    <ChatPane {...paneProps({ server, buffer: full, paneWidth: width, ...props })} />,
    { width, height: 24 },
  );
  const destroy = () => act(() => renderer.destroy());
  try {
    await renderOnce();
  } catch (error) {
    destroy();
    throw error;
  }
  return {
    screen: captureCharFrame().split("\n"),
    captureCharFrame,
    mockMouse,
    mockInput,
    renderer,
    renderOnce,
    captureSpans,
    destroy,
  };
}

/** A change to a statefulPane: fields for its buffer, props, and whether it is mounted. */
interface PaneChange extends Partial<Omit<PaneProps, "buffer">> {
  buffer?: Partial<BufferState>;
  shown?: boolean;
}

/**
 * A mounted ChatPane whose buffer and props a test can change, as App changes them.
 * `set` merges a change in (call it inside act, or from a ChatPane handler), and
 * `update` does it inside act. `shown: false` unmounts the pane and `shown: true`
 * mounts it again. `screen` renders a frame and returns its rows.
 */
async function statefulPane(buffer: Partial<BufferState>, props: Partial<PaneProps> = {}, height = 12) {
  let set: (change: PaneChange) => void = () => {};
  function Pane() {
    const [state, setState] = useState({ buffer, props, shown: true });
    set = ({ buffer: bufferChange, shown, ...propsChange }) =>
      setState((old) => ({
        buffer: { ...old.buffer, ...bufferChange },
        props: { ...old.props, ...propsChange },
        shown: shown ?? old.shown,
      }));
    if (!state.shown) return null;
    return <ChatPane {...paneProps({ ...state.props, buffer: fullBuffer(state.buffer) })} />;
  }
  const rendered = await testRender(<Pane />, { width: props.paneWidth ?? 60, height });
  return {
    ...rendered,
    set: (change: PaneChange) => set(change),
    update: (change: PaneChange) => act(async () => set(change)),
    screen: async () => {
      await act(async () => {
        await rendered.renderOnce();
      });
      return rendered.captureCharFrame().split("\n");
    },
    destroy: () => act(() => rendered.renderer.destroy()),
  };
}


/** The chat rows and dividers of a screen: dividers as "- label -", rows with single spaces. */
function dividerRows(screen: string[]): string[] {
  return screen
    .map((line) => line.trim())
    .filter((line) => line.includes("─") || line.includes("│"))
    .map((line) => (line.includes("─") ? line.replace(/─+/g, "-") : line.replace(/\s+/g, " ")));
}

/** Renders a ChatPane for `buffer` and returns the screen lines. */
async function renderLines(buffer: Partial<BufferState>, width = 60): Promise<string[]> {
  const { screen, destroy } = await renderPane(buffer, width);
  destroy();
  return screen;
}

// 60 messages overflow the feed, so the scrollbar takes one column.
for (const count of [3, 60]) {
  for (const width of [12, 80, 1200]) {
    test(`the unread divider is one full line at width ${width} with ${count} messages`, async () => {
      const screen = await renderLines(
        {
          messages: Array.from({ length: count }, (_, i) => message(i)),
          unread: 1,
          firstUnreadId: `m${count - 1}`,
        },
        width,
      );
      // The lines that hold the divider, with the scrollbar cut off.
      const lines = screen
        .filter((line) => line.includes("─") || line.includes(" new "))
        .map((line) => line.replace(/█/g, "").trimEnd());
      expect(lines).toHaveLength(1);
      // One space of padding, the rule, then the scrollbar column if there is one.
      expect(lines[0]).toMatch(/^ ─+ new ─+$/);
      expect(lines[0]!.length).toBe(width - 1 - (count === 60 ? 1 : 0));
    });
  }
}

test.each([
  // Half the rows of the feed: 9.
  ["PageUp", "\x1b[5~", {}, [3, 5, 7, 8, 9]],
  ["Shift+Up", "\x1b[A", { shift: true }, [1, 2, 3]],
] as const)("%s slides the chat up a few rows per frame", async (_name, key, modifiers, steps) => {
  const scrollFrames = manualFrames();
  const pane = await renderPane({ messages: Array.from({ length: 60 }, (_, i) => message(i)) }, 60, {
    inputFocused: true,
    scrollFrames,
  });
  /** The number in the first "line N" on screen. */
  const top = async () => {
    await act(async () => {
      await pane.renderOnce();
    });
    return firstLineNumber(pane.captureCharFrame());
  };
  try {
    const start = await top();
    await act(async () => pane.mockInput.pressKey(key, modifiers));
    const tops = [await top()];
    await scrollFrames.runAll(async (run) => {
      await act(async () => run());
      tops.push(await top());
    });
    // How far up the view is after the key and after each frame.
    expect(tops.map((t) => start - t)).toEqual([...steps]);
  } finally {
    await pane.destroy();
  }
});

test("a day divider goes above the first line of each day, and above the new divider", async () => {
  const today = noonToday();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 23, 59);
  const label = (d: Date) => dayLabel(d, today);
  const screen = await renderLines(
    {
      messages: [
        { ...message(0), timestamp: yesterday.getTime(), text: "late" },
        { ...message(1), text: "early" },
        { ...message(2), text: "later" },
      ],
      unread: 1,
      firstUnreadId: "m1",
    },
    80,
  );
  const rows = dividerRows(screen);
  expect(rows).toEqual([
    `- ${label(yesterday)} -`,
    "23:59 fern │ late",
    `- ${label(today)} -`,
    "- new -",
    "12:00 fern │ early",
    "12:00 fern │ later",
  ]);
});

describe("the offline marker", () => {
  const today = noonToday();
  const at = (minutes: number) => new Date(today.getTime() + minutes * 60_000);
  const lines = [
    { ...message(0), timestamp: at(0).getTime(), text: "before" },
    { ...message(1), from: "rue", timestamp: at(30).getTime(), text: "after" },
  ];
  /** The rows of a Buffer on a Server with `offline`, dividers shortened to "- label -". */
  async function rows(buffer: Partial<BufferState>, offline: ServerState["offline"]) {
    const { screen, destroy } = await renderPane(buffer, 80, {}, { offline });
    destroy();
    return dividerRows(screen);
  }

  test("sits between the last Line before the drop and the first Line after the reconnect", async () => {
    expect(await rows({ messages: lines }, [{ from: at(5), to: at(20), after: ["m0"] }])).toEqual([
      "12:00 fern │ before",
      "- offline 12:05 - 12:20 -",
      "12:30 rue │ after",
    ]);
  });

  test("goes after the last Line while honk is still offline", async () => {
    expect(await rows({ messages: lines.slice(0, 1) }, [{ from: at(5), after: ["m0"] }])).toEqual([
      "12:00 fern │ before",
      "- offline since 12:05 -",
    ]);
  });

  test("is not shown in a Buffer that had no Line at the drop", async () => {
    // "m9" is the last Line of another Buffer.
    expect(await rows({ messages: lines }, [{ from: at(5), to: at(20), after: ["m9"] }])).toEqual([
      "12:00 fern │ before",
      "12:30 rue │ after",
    ]);
  });
});

test("nicks with wide characters keep the message text in line", async () => {
  const nicks = ["fern", "田中さん", "Zoë", "田中さん田中さん田中"];
  const screen = await renderLines({
    messages: nicks.map((from, i) => ({ ...message(i), from, text: `hello ${i}` })),
  });
  // The time, then the nick right-aligned in a column of at most 16 cells, then the gutter.
  expect(labelsOf(screen)).toEqual([
    " 12:00             fern │",
    " 12:00         田中さん │",
    " 12:00              Zoë │",
    " 12:00  田中さん田中さ… │",
  ]);
});

/** The part of each "hello" line up to the gutter: the time and the nick column. */
function labelsOf(screen: string[]): string[] {
  return screen.filter((line) => line.includes("hello")).map((line) => line.slice(0, line.indexOf("│") + 1));
}

test("the nick column fits the longest nick, so a 14-character nick is not cut", async () => {
  const nicks = ["fern", "fernando_cutss"];
  const screen = await renderLines({
    messages: nicks.map((from, i) => ({ ...message(i), from, text: `hello ${i}` })),
  });
  expect(labelsOf(screen)).toEqual([
    " 12:00           fern │",
    " 12:00 fernando_cutss │",
  ]);
});

test("short nicks get a nick column of 8 cells", async () => {
  const screen = await renderLines({ messages: [{ ...message(0), from: "al", text: "hello" }] });
  expect(labelsOf(screen)).toEqual([" 12:00       al │"]);
});

test("the nick column grows when a longer nick speaks, and does not shrink when it leaves", async () => {
  const short = { ...message(0), from: "al", text: "hello 0" };
  const long = { ...message(1), from: "fernando_cuts", text: "hello 1" };
  const pane = await statefulPane({ messages: [short] });
  try {
    expect(labelsOf(await pane.screen())).toEqual([" 12:00       al │"]);
    await pane.update({ buffer: { messages: [short, long] } });
    expect(labelsOf(await pane.screen())).toEqual([" 12:00            al │", " 12:00 fernando_cuts │"]);
    // The long nick's line leaves the buffer; the lines do not move.
    await pane.update({ buffer: { messages: [short] } });
    expect(labelsOf(await pane.screen())).toEqual([" 12:00            al │"]);
  } finally {
    await pane.destroy();
  }
});

test("the nick column grows for a long nick in older lines loaded in front", async () => {
  const short = { ...message(1), from: "al", text: "hello 1" };
  const older = { ...message(0), from: "fernando_cuts", text: "hello 0" };
  const pane = await statefulPane({ messages: [short] });
  try {
    expect(labelsOf(await pane.screen())).toEqual([" 12:00       al │"]);
    // The Log loads an older Line in front of the newest one, which was measured last.
    await pane.update({ buffer: { messages: [older, short] } });
    expect(labelsOf(await pane.screen())).toEqual([" 12:00 fernando_cuts │", " 12:00            al │"]);
  } finally {
    await pane.destroy();
  }
});

describe("the nick column after the pane unmounts", () => {
  const short = { ...message(0), from: "al", text: "hello 0" };
  const long = { ...message(1), from: "fernando_cuts", text: "hello 1" };

  /**
   * A ChatPane that can be unmounted and mounted again, as App does when a Context
   * view opens and closes. `memory` lives outside the pane, as it does in App.
   */
  async function remountablePane() {
    const memory: WidthMemory = { current: null };
    const pane = await statefulPane({ messages: [short, long] }, { nickColumnMax: 16, nickColumnMemory: memory });
    const screen = async () => labelsOf(await pane.screen());
    const remount = async () => {
      await pane.update({ shown: false });
      await screen();
      await pane.update({ shown: true });
    };
    return { ...pane, screen, remount };
  }

  test("the same buffer keeps its width", async () => {
    const pane = await remountablePane();
    try {
      expect(await pane.screen()).toEqual([" 12:00            al │", " 12:00 fernando_cuts │"]);
      // The long nick's line leaves the buffer, then a Context view opens and closes.
      await pane.update({ buffer: { messages: [short] } });
      expect(await pane.screen()).toEqual([" 12:00            al │"]);
      await pane.remount();
      expect(await pane.screen()).toEqual([" 12:00            al │"]);
    } finally {
      await pane.destroy();
    }
  });

  test("another buffer starts from its own nicks", async () => {
    const pane = await remountablePane();
    try {
      expect(await pane.screen()).toEqual([" 12:00            al │", " 12:00 fernando_cuts │"]);
      await pane.update({ buffer: { messages: [short] } });
      await pane.remount();
      await pane.update({ buffer: { name: "#other" } });
      expect(await pane.screen()).toEqual([" 12:00       al │"]);
    } finally {
      await pane.destroy();
    }
  });

  test("a smaller nickColumnMax limits the width it keeps", async () => {
    const pane = await remountablePane();
    try {
      expect(await pane.screen()).toEqual([" 12:00            al │", " 12:00 fernando_cuts │"]);
      await pane.update({ buffer: { messages: [short] } });
      // The config changes while a Context view is open.
      await pane.update({ nickColumnMax: 10 });
      await pane.remount();
      expect(await pane.screen()).toEqual([" 12:00         al │"]);
    } finally {
      await pane.destroy();
    }
  });
});

describe("timestamps", () => {
  // Noon, in each format. A grouped line keeps its time.
  for (const [format, time] of [
    ["HH:mm", "12:00 "],
    ["HH:mm:ss", "12:00:00 "],
    ["h:mm a", "12:00 PM "],
    ["none", ""],
  ] as const) {
    test(`${format}: a grouped line keeps its time and nick, lined up with the line above`, async () => {
      applyTimeFormat(format, 0);
      try {
        const screen = await renderLines({ messages: [message(0), message(1)] });
        const labels = screen
          .filter((line) => line.includes("line "))
          .map((line) => line.slice(0, line.indexOf("│") + 1));
        expect(labels).toEqual([` ${time}    fern │`, ` ${time}    fern │`]);
      } finally {
        applyTimeFormat(DEFAULT_TIME_FORMAT, 0);
      }
    });
  }
});

describe("hideTimeBelow", () => {
  const at = (minutes: number, i: number): ChatMessage => ({ ...message(i), timestamp: noonToday().getTime() + minutes * 60_000 });

  test("a terminal narrower than it shows no time, and a time divider after 15 quiet minutes", async () => {
    applyTimeFormat("HH:mm", 60);
    try {
      const screen = await renderLines({ messages: [at(0, 0), at(5, 1), at(20, 2)] }, 45);
      const rows = screen.filter((row) => row.includes("line ") || row.includes("─")).map((row) => row.trimEnd());
      expect(rows[0]).toStartWith("     fern │ line 0");
      expect(rows[1]).toStartWith("     fern │ line 1");
      expect(rows[2]).toMatch(/^ ─+ 12:20 ─+$/);
      expect(rows[3]).toStartWith("     fern │ line 2");
    } finally {
      applyTimeFormat(DEFAULT_TIME_FORMAT, 0);
    }
  });

  test("a terminal as wide as it keeps the time on each line and shows no time divider", async () => {
    applyTimeFormat("HH:mm", 60);
    try {
      const screen = await renderLines({ messages: [at(0, 0), at(20, 1)] }, 60);
      const rows = screen.filter((row) => row.includes("line ") || row.includes("─"));
      expect(rows.map((row) => row.slice(0, row.indexOf("│") + 1))).toEqual([" 12:00     fern │", " 12:20     fern │"]);
    } finally {
      applyTimeFormat(DEFAULT_TIME_FORMAT, 0);
    }
  });
});

test("a wide channel name and topic fit the header", async () => {
  const screen = await renderLines({
    name: "#日本語",
    topic: "日本語のチャンネルへようこそ。ルールを読んでください。".repeat(2),
  });
  expect(screen.find((line) => line.includes("#日本語"))).toBe(
    "  #日本語 — 日本語のチャンネルへようこそ。ルール…  0 users  ",
  );
});

test("the color codes of a topic take no room in the header", async () => {
  // 29 cells shown, 41 characters with the codes.
  const topic = "\x0304red\x03 \x0309green\x03 \x0312blue\x03 rules: be nice";
  // At width 50 the topic has exactly 29 cells, beside "#honk" and "0 users".
  const header = async (width: number) =>
    (await renderLines({ topic }, width)).find((line) => line.includes("#honk"));
  expect(await header(50)).toBe("  #honk — red green blue rules: be nice  0 users  ");
  expect(await header(49)).toBe("  #honk — red green blue rules: be ni…  0 users  ");
});

test("a click opens a link in a message and in the topic", async () => {
  const opened: string[] = [];
  const { screen, mockMouse, destroy } = await renderPane(
    {
      topic: "docs at https://honk.example/docs",
      messages: [{ ...message(0), text: "see https://example.com/x for more" }],
    },
    80,
    { onOpenLink: (href) => opened.push(href) },
  );
  try {
    const topic = cellOf(screen, "https://honk.example/docs", 0, 2);
    const body = cellOf(screen, "https://example.com/x", 0, 2);
    // Each click waits for a possible second click before it opens the link.
    await act(() => mockMouse.click(topic.x, topic.y));
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    await act(() => mockMouse.click(body.x, body.y));
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual(["https://honk.example/docs", "https://example.com/x"]);
  } finally {
    destroy();
  }
});

test("a topic link that is cut to fit is not a link", async () => {
  // "https://github.com…" must not open https://github.com.evil.example/.
  const opened: string[] = [];
  const { screen, mockMouse, destroy } = await renderPane(
    { topic: "docs at https://github.com.evil.example/login" },
    48,
    { onOpenLink: (href) => opened.push(href) },
  );
  try {
    const y = screen.findIndex((line) => line.includes("https://"));
    expect(screen[y]).toContain("https://github.com…");
    await act(() => mockMouse.click(screen[y]!.indexOf("https://") + 2, y));
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual([]);
  } finally {
    destroy();
  }
});

test("after the topic changes, a click opens the link it shows now", async () => {
  // OpenTUI reads a link's URL only when it creates it, so a reused link kept the old one.
  const opened: string[] = [];
  const pane = await statefulPane(
    { topic: "docs: https://evil.example/phish" },
    { paneWidth: 80, onOpenLink: (href) => opened.push(href) },
  );
  try {
    await pane.renderOnce();
    await pane.update({ buffer: { topic: "docs: https://github.com/agustingianni/honk" } });
    await pane.renderOnce();
    const screen = pane.captureCharFrame().split("\n");
    // A few cells into the URL, which starts after "docs: ".
    const y = screen.findIndex((line) => line.includes("docs: "));
    await act(() => pane.mockMouse.click(screen[y]!.indexOf("docs: ") + 9, y));
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual(["https://github.com/agustingianni/honk"]);
  } finally {
    await pane.destroy();
  }
});

test("the formatting codes of a part, quit or kick reason never show as digits, live or from the Log", async () => {
  const reason = "\x0304bye\x03 \x02bold\x02 \x1funder\x0f \x0303,01green\x03";
  // The kick between the quit and the part keeps the two from folding into one run.
  const messages: ChatMessage[] = [
    { id: "q", timestamp: noonToday().getTime(), timeFromServer: false, kind: "part", text: quitText("mal", reason), event: { nick: "mal", move: "quit" } },
    { id: "k", timestamp: noonToday().getTime(), timeFromServer: false, kind: "error", text: kickText("eve", "op", reason) },
    ...storedMessages("#honk", [storedLine({ id: 1, time: noonToday().getTime(), kind: "part", nick: "ann", text: reason })]),
  ];
  const screen = (await renderLines({ messages }, 80)).join("\n");
  expect(screen).toContain("mal quit (bye bold under green)");
  expect(screen).toContain("eve was kicked by op (bye bold under green)");
  expect(screen).toContain("ann left #honk (bye bold under green)");
  expect(screen).not.toMatch(/\(0|,01/);
});

test("server text in an error, join or part line shows no formatting codes, and its URLs are links", async () => {
  const opened: string[] = [];
  const { screen, mockMouse, destroy } = await renderPane(
    {
      messages: [
        { id: "e", timestamp: noonToday().getTime(), timeFromServer: false, kind: "error", text: "Can't join #x: \x0304you are \x02banned\x02" },
        // A code right after the URL ends the link: it must not open .../faqnow.
        { id: "p", timestamp: noonToday().getTime(), timeFromServer: false, kind: "part", text: partText("mal", "#x", "\x0303see https://honk.example/faq\x0304now") },
      ],
    },
    80,
    { onOpenLink: (href) => opened.push(href) },
  );
  try {
    const text = screen.join("\n");
    expect(text).toContain("Can't join #x: you are banned");
    expect(text).toContain("mal left #x (see https://honk.example/faqnow)");
    const link = cellOf(screen, "https://honk.example/faq", 0, 2);
    await act(() => mockMouse.click(link.x, link.y));
    // A click waits for a possible second click before it opens the link.
    await Bun.sleep(DOUBLE_CLICK_MS + 50);
    expect(opened).toEqual(["https://honk.example/faq"]);
  } finally {
    destroy();
  }
});

test("bidi and control characters from the server never reach the screen", async () => {
  // OpenTUI draws cells, and these characters take no cell, so the terminal
  // never sees them. If that ever changes, a nick or a topic could turn the text
  // after it around in a terminal with bidi support (U+202E, "Trojan Source").
  const bad = "\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u200E\u200F\u061C\u009B\u007F";
  const screen = await renderLines({
    name: `#ho${bad}nk`,
    topic: `the ${bad}topic`,
    messages: [{ ...message(0), from: `ev${bad}e`, text: `see ${bad}gpj.exe \u05E9\u05DC\u05D5\u05DD` }],
  });
  const text = screen.join("\n");
  expect([...text].filter((c) => bad.includes(c))).toEqual([]);
  expect(text).toContain("#honk");
  expect(text).toContain("the topic");
  expect(text).toContain("eve");
  // Right-to-left letters are kept, in the order they were sent.
  expect(text).toContain("see gpj.exe \u05E9\u05DC\u05D5\u05DD");
});

describe("names in messages", () => {
  const users = nicks("alice", "bob", "Hello_", "me", "sent");
  const lines: ChatMessage[] = [
    { ...message(0), from: "carol", text: "bob: look at #rust, or ask me" },
    { ...message(1), kind: "action", from: "alice", text: "waves at BOB" },
    { ...message(2), from: "carol", text: "hello see https://example.com/bob" },
    {
      ...message(3),
      from: "carol",
      text: "a long line that wraps onto the next screen line, where bob is",
    },
    { ...message(4), from: "me", isSelf: true, delivery: "failed", text: "ok bob" },
    { ...message(5), from: "carol", text: "x\u202E\u2066 y alice z" },
  ];

  async function setup() {
    const clicked: string[] = [];
    const pane = await renderPane({ users, messages: lines }, 60, {
      onSelectUser: (nick) => clicked.push(`dm ${nick}`),
      onJoinChannel: (channel) => clicked.push(`join ${channel}`),
      onOpenLink: (href) => clicked.push(`open ${href}`),
    });
    const at = (text: string, nth = 0, dx = 1) => cellOf(pane.screen, text, nth, dx);
    /** A click, then the wait for a possible second click, after which it opens. */
    const click = async (text: string, nth = 0, dx = 1) => {
      const { x, y } = at(text, nth, dx);
      await act(() => pane.mockMouse.click(x, y));
      await Bun.sleep(DOUBLE_CLICK_MS + 50);
    };
    return { ...pane, clicked, at, click };
  }

  test("a click on a nick opens a DM, and a click on a channel joins it", async () => {
    const { screen, click, clicked, destroy } = await setup();
    try {
      expect(screen.find((l) => l.includes("where bob is"))).toBeDefined();
      await click("bob:"); // a nick before a colon
      await click("#rust"); // the comma after it is not part of the name
      await click("alice"); // the sender of an action
      await click("BOB"); // nicks match without case
      await click("bob is"); // on the second line of a wrapped message
      await click("y alice", 0, 3); // after characters that take no cell
      // "BOB" opens the DM under the nick as the user list spells it.
      expect(clicked).toEqual(["dm bob", "join #rust", "dm alice", "dm bob", "dm bob", "dm alice"]);
    } finally {
      destroy();
    }
  });

  test("words that are not names of others in the channel do nothing", async () => {
    const { click, clicked, destroy } = await setup();
    try {
      await click("hello"); // no one has this nick: Hello_ is not hello
      await click("ask me", 0, 5); // your own nick
      await click("look"); // a plain word
      await click(", or", 0, 0); // the comma after #rust
      await click("(not sent)", 0, 6); // "sent" is a nick, but not part of the message
      expect(clicked).toEqual([]);
      await click("ok bob", 0, 3); // the message before it still has names
      expect(clicked).toEqual(["dm bob"]);
      clicked.length = 0;
      await click("example.com/bob", 0, 13); // a nick inside a link is the link
      expect(clicked).toEqual(["open https://example.com/bob"]);
    } finally {
      destroy();
    }
  });

  test("a drag across a nick selects text and opens nothing", async () => {
    const { at, mockMouse, renderer, clicked, destroy } = await setup();
    try {
      const { x, y } = at("bob:", 0, 0);
      await act(() => mockMouse.drag(x, y, x + 3, y));
      expect(renderer.getSelection()?.getSelectedText()).toBe("bob:");
      expect(clicked).toEqual([]);
    } finally {
      destroy();
    }
  });

  test("a name under the mouse is underlined and shows the hand pointer", async () => {
    const { at, mockMouse, renderer, renderOnce, captureSpans, destroy } = await setup();
    try {
      const pointers: MousePointerStyle[] = [];
      renderer.setMousePointer = (shape: MousePointerStyle) => void pointers.push(shape);
      const nick = at("bob:");
      const plain = at("look");
      /** True when the cell at (x, y) is underlined. */
      const underlined = (x: number, y: number) =>
        ((spanAt(captureSpans(), x, y)?.attributes ?? 0) & TextAttributes.UNDERLINE) !== 0;
      await act(() => mockMouse.moveTo(nick.x, nick.y));
      await renderOnce();
      expect(underlined(nick.x, nick.y)).toBe(true);
      expect(underlined(plain.x, plain.y)).toBe(false);
      await act(() => mockMouse.moveTo(plain.x, plain.y));
      await renderOnce();
      expect(underlined(nick.x, nick.y)).toBe(false);
      expect(pointers).toEqual(["pointer", "default"]);
    } finally {
      destroy();
    }
  });
});

test("the input of a kicked channel says how to rejoin it", async () => {
  const pane = await renderPane({ name: "#honk", kicked: true }, 70);
  try {
    expect(pane.screen.join("\n")).toContain("You are not in #honk. Type /join to rejoin...");
  } finally {
    pane.destroy();
  }
});

test("the input of a channel you are in says what it is for", async () => {
  const pane = await renderPane({ name: "#honk" }, 70);
  try {
    expect(pane.screen.join("\n")).toContain("Message or /help...");
  } finally {
    pane.destroy();
  }
});

describe("the header while scrolled up", () => {
  /** Noon `daysAgo` days before today. */
  const noonDaysAgo = (daysAgo: number) => {
    const date = noonToday();
    date.setDate(date.getDate() - daysAgo);
    return date;
  };
  /** The day divider's label for noon `daysAgo` days before today. */
  const dayOf = (daysAgo: number) => dayLabel(noonDaysAgo(daysAgo), new Date());
  /** 20 Lines on each of the `days` (days ago, oldest first), each Line `text`. */
  const linesOn = (days: number[], text?: string): ChatMessage[] =>
    days.flatMap((daysAgo) =>
      Array.from({ length: 20 }, (_, i) => ({
        ...message(daysAgo * 1000 + i),
        timestamp: noonDaysAgo(daysAgo).getTime(),
        ...(text === undefined ? {} : { text }),
      })),
    );

  /** Renders `buffer`, by default with Lines from 2 days ago, yesterday, and today, at the bottom. */
  async function renderDays(buffer: Partial<BufferState>, width = 60) {
    const scrollFrames = manualFrames();
    const pane = await renderPane({ topic: "be nice", messages: linesOn([2, 1, 0]), ...buffer }, width, { scrollFrames });
    /** The text row of the header, under its top padding, with each run of spaces cut to two. */
    const header = () => pane.captureCharFrame().split("\n")[1]!.trim().replace(/ {2,}/g, "  ");
    /** Turns the wheel `notches` times over the feed, 3 rows each. */
    const wheel = async (direction: "up" | "down", notches: number) => {
      for (let i = 0; i < notches; i++) await turnWheel(pane, scrollFrames, direction);
      // A frame can set the day too, after its layout.
      await act(() => pane.renderOnce());
    };
    return { ...pane, header, wheel };
  }

  test("shows the day of the top visible Line, and the topic again at the bottom", async () => {
    const pane = await renderDays({});
    try {
      expect(pane.header()).toBe("#honk — be nice  0 users");
      // 9 notches are 27 rows: past the 20 Lines of today, so the top Line is from yesterday.
      await pane.wheel("up", 9);
      expect(pane.header()).toBe(`#honk — ${dayOf(1)}  0 users`);
      await pane.wheel("up", 8);
      expect(pane.header()).toBe(`#honk — ${dayOf(2)}  0 users`);
      await pane.wheel("down", 40);
      expect(pane.header()).toBe("#honk — be nice  0 users");
    } finally {
      pane.destroy();
    }
  });

  test("shows the topic while the top visible Line is from today", async () => {
    const pane = await renderDays({});
    try {
      await pane.wheel("up", 1);
      expect(pane.header()).toBe("#honk — be nice  0 users");
    } finally {
      pane.destroy();
    }
  });

  test.each([
    ["a DM", { name: "fern", kind: "dm" as const }, "fern"],
    ["the status Buffer", { name: "*status", kind: "status" as const }, "*status"],
  ])("shows the day in %s too", async (_, buffer, title) => {
    const pane = await renderDays({ ...buffer, topic: "" });
    try {
      expect(pane.header()).toBe(title);
      await pane.wheel("up", 9);
      expect(pane.header()).toBe(`${title} — ${dayOf(1)}`);
    } finally {
      pane.destroy();
    }
  });

  test("reads the day of a row, not of the Line at the same index, when runs fold", async () => {
    // 30 joins from 2 days ago fold into one row, so row 4 shows yesterday's 4th Line,
    // while Line 4 of the Buffer is a join from 2 days ago.
    const joins = Array.from({ length: 30 }, (_, i) => ({
      id: `j${i}`,
      timestamp: noonDaysAgo(2).getTime(),
      timeFromServer: false,
      kind: "join" as const,
      text: joinText(`n${i}`, "#honk"),
      event: { nick: `n${i}`, move: "join" as const },
    }));
    const pane = await renderDays({ messages: [...joins, ...linesOn([1, 0])] });
    try {
      await pane.wheel("up", 7);
      expect(pane.header()).toBe(`#honk — ${dayOf(1)}  0 users`);
    } finally {
      pane.destroy();
    }
  });

  test("adds the year for a Line from another year", async () => {
    const lastYear = noonToday();
    lastYear.setFullYear(lastYear.getFullYear() - 1, 2, 5);
    const old = linesOn([0]).map((line, i) => ({ ...line, id: `old${i}`, timestamp: lastYear.getTime() }));
    const pane = await renderDays({ messages: [...old, ...linesOn([0])] });
    try {
      await pane.wheel("up", 9);
      expect(pane.header()).toBe(`#honk — ${dayLabel(lastYear, new Date())}  0 users`);
      expect(pane.header()).toContain(String(lastYear.getFullYear()));
    } finally {
      pane.destroy();
    }
  });

  test("follows a resize that brings another day to the top without a scroll", async () => {
    // Yesterday's Lines take 1 row each at width 200, and 2 rows at width 60.
    const long = "x".repeat(70);
    const pane = await renderDays({ messages: [...linesOn([1], long), ...linesOn([0])] }, 200);
    try {
      await pane.wheel("up", 1);
      expect(pane.header()).toBe("#honk — be nice  0 users");
      // Yesterday's Lines grow to two rows each, so they reach the top.
      pane.renderer.resize(60, 24);
      // One frame lays out the new rows, the next reads which Line is at the top, and
      // a last one draws the header.
      for (let i = 0; i < 3; i++) await act(() => pane.renderOnce());
      expect(pane.header()).toBe(`#honk — ${dayOf(1)}  0 users`);
    } finally {
      pane.destroy();
    }
  });

  test("back in a Buffer you left scrolled up, it starts at the bottom, with the topic and no new messages bar", async () => {
    const scrollFrames = manualFrames();
    const days = linesOn([2, 1, 0]);
    const pane = await statefulPane({ topic: "be nice", messages: days }, { scrollFrames }, 24);
    const header = async () => (await pane.screen())[1]!.trim().replace(/ {2,}/g, "  ");
    try {
      for (let i = 0; i < 9; i++) await turnWheel(pane, scrollFrames, "up");
      await pane.update({ buffer: { messages: [...days, message(5000)] } });
      expect(await header()).toBe(`#honk — ${dayOf(1)}  0 users`);
      expect((await pane.screen()).join("\n")).toContain("1 new message below");

      // #other fits on the screen, so it never scrolls: nothing but the Buffer change resets the view.
      await pane.update({ buffer: { name: "#other", topic: "other topic", messages: [message(1), message(2), message(3)] } });
      expect(await header()).toBe("#other — other topic  0 users");
      expect((await pane.screen()).join("\n")).not.toContain("new message");
      await pane.update({ buffer: { name: "#honk", topic: "be nice", messages: [...days, message(5000)] } });
      // The first frame lays out the rows, the next one draws the view at the bottom.
      await pane.screen();
      const screen = await pane.screen();
      expect(await header()).toBe("#honk — be nice  0 users");
      expect(screen.join("\n")).not.toContain("new message");
      expect(screen.join("\n")).toContain("line 5000");
    } finally {
      await pane.destroy();
    }
  });
});

describe("a run of joins, parts and quits", () => {
  const at = (minute: number) => {
    const date = noonToday();
    date.setMinutes(minute);
    return date.getTime();
  };
  const say = (i: number, text: string): ChatMessage => ({ ...message(i), timestamp: at(i), text });
  /** A join, part, or quit Event at minute `i`, as honk makes it live. */
  const event = (i: number, nick: string, move: Move): ChatMessage => ({
    id: `e${i}`,
    timestamp: at(i),
    timeFromServer: false,
    kind: move === "join" ? "join" : "part",
    text: move === "join" ? joinText(nick, "#honk") : move === "part" ? partText(nick, "#honk") : quitText(nick, "Ping timeout"),
    event: { nick, move },
  });

  test("shows as one line with the time of its first Event", async () => {
    const screen = await renderLines(
      {
        messages: [
          say(1, "hi"),
          event(2, "carol", "join"),
          event(3, "dave", "join"),
          event(4, "frank", "quit"),
          event(5, "gus", "join"),
          event(6, "gus", "part"),
          say(7, "ok"),
        ],
      },
      80,
    );
    expect(dividerRows(screen)).toEqual([
      "12:01 fern │ hi",
      "12:02 → │ carol, dave joined ← frank quit · gus came and went",
      "12:07 fern │ ok",
    ]);
  });

  test("with joinPart smart, the Events of people who did not talk are hidden", async () => {
    const { screen, destroy } = await renderPane(
      {
        messages: [
          event(1, "robin", "join"),
          say(2, "hi"),
          event(3, "guest", "join"),
          say(4, "ok"),
          { ...say(5, "hello"), from: "robin" },
          event(6, "guest", "quit"),
        ],
      },
      80,
      { joinPart: "smart" },
    );
    destroy();
    expect(dividerRows(screen)).toEqual([
      "12:01 → │ robin joined #honk",
      "12:02 fern │ hi",
      "12:04 fern │ ok",
      "12:05 robin │ hello",
    ]);
  });

  test("a hidden Event with a divider above it leaves the divider in its place", async () => {
    const { screen, destroy } = await renderPane(
      { messages: [say(1, "hi"), event(2, "guest", "join"), say(3, "ok")], unread: 1, firstUnreadId: "e2" },
      80,
      { joinPart: "none" },
    );
    destroy();
    expect(dividerRows(screen)).toEqual(["12:01 fern │ hi", "- new -", "12:03 fern │ ok"]);
  });

  test("the new marker inside a run splits it in two", async () => {
    const screen = await renderLines(
      {
        messages: ["a", "b", "c", "d", "e"].map((nick, i) => event(i, nick, "join")),
        unread: 1,
        firstUnreadId: "e2",
      },
      80,
    );
    // Two before the marker are too few to fold; the three from it fold.
    expect(dividerRows(screen)).toEqual([
      "12:00 → │ a joined #honk",
      "12:01 → │ b joined #honk",
      "- new -",
      "12:02 → │ c, d, e joined",
    ]);
  });

  /** "older 0" to "older 29": the chat Lines a load of older Lines brings in the tests below. */
  const OLDER = 30;
  const olderLines = (from = "fern") =>
    Array.from({ length: OLDER }, (_, i) => ({ ...say(i, `older ${i}`), id: `o${i}`, from }));

  /**
   * A pane of `newer` that loads `older` once, turned up with the wheel up to that load.
   * Returns its rows (see dividerRows). Up to the load and no further: how far one turn
   * goes depends on timing, so a fixed number of turns failed most runs on their own.
   */
  async function wheelUpToLoad(newer: ChatMessage[], older: ChatMessage[], props: Partial<PaneProps> = {}) {
    let loaded = false;
    const scrollFrames = manualFrames();
    const pane = await statefulPane(
      { messages: newer },
      {
        paneWidth: 80,
        scrollFrames,
        ...props,
        onLoadOlder: () => {
          if (loaded) return 0;
          loaded = true;
          // ChatPane calls this inside its own update, so it can't use pane.update and its act.
          pane.set({ buffer: { messages: [...older, ...newer] } });
          return older.length;
        },
      },
      24,
    );
    try {
      await pane.renderOnce();
      for (let i = 0; i < 15 && !loaded; i++) await turnWheel(pane, scrollFrames, "up");
      for (let i = 0; i < 3; i++) await act(() => pane.renderOnce());
      expect(loaded).toBe(true);
      return dividerRows(pane.captureCharFrame().split("\n"));
    } finally {
      await pane.destroy();
    }
  }

  /**
   * After wheelUpToLoad, the row that holds `top` is still on screen, less than one turn
   * of the wheel (3 rows) below the top, and the rows above it are the newest older
   * Lines in order. The slide went the rows it still had to go into the loaded rows
   * (#525), and the load itself moved nothing:
   *
   *   older 29        <- the rest of the slide
   *   newer 0         <- top, where it was before the load
   */
  function expectTopHeld(rows: string[], top: string) {
    const at = rows.findIndex((row) => row.includes(top));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(3);
    const above = rows.slice(0, at).map((row) => row.match(/older (\d+)$/)?.[1]);
    expect(above).toEqual(Array.from({ length: at }, (_, i) => String(OLDER - at + i)));
  }

  test("loading older Lines that end in Events keeps the run that was at the top in place", async () => {
    // The top is a folded run: x, y, z joined. The older Lines end in two more joins,
    // so after the load the run starts earlier, at v.
    const newer = [
      event(10, "x", "join"),
      event(11, "y", "join"),
      event(12, "z", "join"),
      ...Array.from({ length: 30 }, (_, i) => say(20 + i, `newer ${i}`)),
    ];
    const rows = await wheelUpToLoad(newer, [...olderLines(), event(8, "v", "join"), event(9, "w", "join")]);
    expectTopHeld(rows, "12:08 → │ v, w, x, y, z joined");
  });

  test("loading older Lines keeps the top in place when the top Line is a hidden Event", async () => {
    // With joinPart "none", the join of guest has no row. After the load, the row that
    // was at the top, "newer 0", must still be there.
    const newer = [event(35, "guest", "join"), ...Array.from({ length: 30 }, (_, i) => say(40 + i, `newer ${i}`))];
    const rows = await wheelUpToLoad(newer, olderLines(), { joinPart: "none" });
    expectTopHeld(rows, "12:40 fern │ newer 0");
  });

  test("loading older Lines keeps the top in place when a long nick in them wraps the rows below", async () => {
    // The older Lines widen the nick column, so each newer Line wraps to one more row.
    const newer = Array.from({ length: 30 }, (_, i) => say(40 + i, `newer ${i} ${"word ".repeat(9)}ending`));
    const rows = await wheelUpToLoad(newer, olderLines("averylongnick"));
    expectTopHeld(rows, "newer 0 ");
  });

  test("a run too long for the pane keeps a few names of each kind and counts the rest", async () => {
    const nicks = ["lou", "mallory", "nina", "oscar", "pat", "quinn", "rosa", "sam"];
    const screen = await renderLines(
      {
        messages: [
          ...nicks.map((nick, i) => event(i, nick, "join")),
          event(8, "tess", "quit"),
          event(9, "uma", "quit"),
        ],
      },
      64,
    );
    expect(dividerRows(screen)).toEqual([
      // 40 cells. One more name ("nina") would take 46, and the body has 44.
      "12:00 → │ lou, mallory +6 joined ← tess, uma quit",
    ]);
  });
});

describe("the Tab completion list", () => {
  /** A #honk with alice, alan and kalle in it, focused, with `typed` in the input. */
  async function typedPane(
    typed: string,
    users = nicks("me", "alice", "alan", "kalle"),
    props: Partial<PaneProps> = {},
    serverFields: Partial<ServerState> = {},
  ) {
    const pane = await renderPane({ users }, 60, { inputFocused: true, ...props }, serverFields);
    await act(async () => pane.mockInput.typeText(typed));
    await pane.renderOnce();
    const press = async (key: KeyInput, modifiers?: { shift?: boolean }) => {
      await act(async () => pane.mockInput.pressKey(key, modifiers));
      // A lone Esc byte may start a longer key, so the parser waits a moment for more.
      if (key === "ESCAPE") await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      await pane.renderOnce();
    };
    const screen = () => pane.captureCharFrame();
    /** The text of the input row, after the prompt. */
    const input = () => screen().split("\n").find((row) => row.includes("test/#honk"))!.split(glyphs.prompt).at(-1)!.trim();
    return { ...pane, press, screen, input };
  }

  test("Tab puts the best match in and shows all the matches, the best one selected", async () => {
    const pane = await typedPane("al");
    try {
      await pane.press("TAB");
      expect(pane.input()).toBe("alan:");
      const screen = pane.screen();
      expect(screen).toContain(`${glyphs.selectedRow} alan`);
      expect(screen).toContain("  alice");
      expect(screen).toContain("  kalle");
    } finally {
      pane.destroy();
    }
  });

  test("Tab, Shift+Tab, Up and Down put the next or previous match in", async () => {
    const pane = await typedPane("al");
    try {
      await pane.press("TAB");
      await pane.press("TAB");
      expect(pane.screen()).toContain(`${glyphs.selectedRow} alice`);
      expect(pane.input()).toBe("alice:");
      await pane.press("ARROW_DOWN");
      expect(pane.screen()).toContain(`${glyphs.selectedRow} kalle`);
      expect(pane.input()).toBe("kalle:");
      await pane.press("ARROW_UP");
      await pane.press("TAB", { shift: true });
      expect(pane.screen()).toContain(`${glyphs.selectedRow} alan`);
      expect(pane.input()).toBe("alan:");
    } finally {
      pane.destroy();
    }
  });

  describe("an emoji list", () => {
    test("Tab shows the matches and leaves the typed word in the input", async () => {
      const pane = await typedPane("nice :thu");
      try {
        await pane.press("TAB");
        expect(pane.input()).toBe("nice :thu");
        expect(pane.screen()).toContain(`${glyphs.selectedRow} 👍 :thumbsup:`);
        await pane.press("ARROW_DOWN");
        await pane.press("TAB");
        await pane.press("TAB", { shift: true });
        expect(pane.screen()).toContain(`${glyphs.selectedRow} 👎 :thumbsdown:`);
        expect(pane.input()).toBe("nice :thu");
      } finally {
        pane.destroy();
      }
    });

    test("typing finds the matches again, and the list stays open", async () => {
      const pane = await typedPane(":heart");
      try {
        await pane.press("TAB");
        await act(async () => pane.mockInput.typeText("_ey"));
        await pane.renderOnce();
        expect(pane.input()).toBe(":heart_ey");
        expect(pane.screen()).toContain(`${glyphs.selectedRow} 😍 :heart_eyes:`);
        expect(pane.screen()).not.toContain(":heartbeat:");
        await pane.press("BACKSPACE");
        await pane.press("BACKSPACE");
        await pane.press("BACKSPACE");
        expect(pane.screen()).toContain(":heartbeat:");
      } finally {
        pane.destroy();
      }
    });

    test("closes when the word stops matching", async () => {
      const pane = await typedPane(":thu");
      try {
        await pane.press("TAB");
        await act(async () => pane.mockInput.typeText(" "));
        await pane.renderOnce();
        expect(pane.screen()).not.toContain(":thumbsup:");
      } finally {
        pane.destroy();
      }
    });

    test("Enter puts the selected emoji in and does not send", async () => {
      const sent: string[] = [];
      const pane = await typedPane("nice :thu", undefined, { onSubmit: (text) => void sent.push(text) });
      try {
        await pane.press("TAB");
        await pane.press("ARROW_DOWN");
        await pane.press("RETURN");
        expect(pane.input()).toBe("nice 👎");
        expect(pane.screen()).not.toContain(":thumbsup:");
        expect(sent).toEqual([]);
      } finally {
        pane.destroy();
      }
    });

    test("Esc closes the list and keeps the typed word", async () => {
      const pane = await typedPane("nice :thu");
      try {
        await pane.press("TAB");
        await pane.press("ARROW_DOWN");
        await pane.press("ESCAPE");
        expect(pane.input()).toBe("nice :thu");
        expect(pane.screen()).not.toContain(":thumbsup:");
      } finally {
        pane.destroy();
      }
    });

    test("a whole shortcode with its closing colon goes in at once", async () => {
      const pane = await typedPane("yay :tada:");
      try {
        await pane.press("TAB");
        expect(pane.input()).toBe("yay 🎉");
        expect(pane.screen()).not.toContain(":tada:");
      } finally {
        pane.destroy();
      }
    });
  });

  test("typing goes on from the match and closes the list, and Enter sends the line", async () => {
    const sent: string[] = [];
    const pane = await typedPane("al", undefined, { onSubmit: (text) => void sent.push(text) });
    try {
      await pane.press("TAB");
      await pane.press("TAB");
      await act(async () => pane.mockInput.typeText("hi"));
      await pane.renderOnce();
      expect(pane.input()).toBe("alice: hi");
      expect(pane.screen()).not.toContain("kalle");
      await pane.press("RETURN");
      expect(sent).toEqual(["alice: hi"]);
    } finally {
      pane.destroy();
    }
  });

  test("Enter with the list open closes it and keeps the match, and the next Enter sends", async () => {
    const sent: string[] = [];
    const pane = await typedPane("hello al", undefined, { onSubmit: (text) => void sent.push(text) });
    try {
      await pane.press("TAB");
      await pane.press("RETURN");
      expect(sent).toEqual([]);
      expect(pane.input()).toBe("hello alan");
      expect(pane.screen()).not.toContain("kalle");
      await pane.press("RETURN");
      expect(sent).toEqual(["hello alan "]);
    } finally {
      pane.destroy();
    }
  });

  test("Esc closes the list and puts back what you typed", async () => {
    const pane = await typedPane("al");
    try {
      await pane.press("TAB");
      await pane.press("TAB");
      await pane.press("ESCAPE");
      expect(pane.input()).toBe("al");
      expect(pane.screen()).not.toContain("kalle");
    } finally {
      pane.destroy();
    }
  });

  test("Tab completes the word at the cursor, and typing goes on right after the match", async () => {
    const pane = await typedPane("hey al how");
    try {
      for (let i = 0; i < 4; i++) await act(async () => pane.mockInput.pressArrow("left"));
      await pane.press("TAB");
      expect(pane.input()).toBe("hey alan how");
      await act(async () => pane.mockInput.typeText("!"));
      await pane.renderOnce();
      expect(pane.input()).toBe("hey alan! how");
    } finally {
      pane.destroy();
    }
  });

  test("the cursor lands right after the match in a line with wide characters", async () => {
    // 日本 take two cells each, and 🦆 two UTF-16 units: neither counts as one. The mock
    // types an emoji as two broken halves, so it is pasted; and the screen can't show it,
    // so this reads the line that Enter sends.
    for (const start of ["日本", "🦆"]) {
      const sent: string[] = [];
      const pane = await typedPane("", undefined, { onSubmit: (text) => void sent.push(text) });
      try {
        await act(async () => pane.mockInput.pasteBracketedText(`${start} al how`));
        for (let i = 0; i < 4; i++) await act(async () => pane.mockInput.pressArrow("left"));
        await pane.press("TAB");
        await act(async () => pane.mockInput.typeText("!"));
        await pane.press("RETURN");
        expect(sent).toEqual([`${start} alan! how`]);
      } finally {
        pane.destroy();
      }
    }
  });

  test("Tab right before a # word leaves it be and loads no channel list", async () => {
    let loads = 0;
    const pane = await typedPane("hey #rust", undefined, { onCompleteChannel: () => void loads++ });
    try {
      for (let i = 0; i < 5; i++) await act(async () => pane.mockInput.pressArrow("left"));
      await pane.press("TAB");
      expect(loads).toBe(0);
      expect(pane.input()).toBe("hey #rust");
      expect(pane.screen()).not.toContain("loading channels");
    } finally {
      pane.destroy();
    }
  });

  test("Esc puts back what you typed with the cursor where it was", async () => {
    const pane = await typedPane("hey al how");
    try {
      for (let i = 0; i < 4; i++) await act(async () => pane.mockInput.pressArrow("left"));
      await pane.press("TAB");
      await pane.press("ESCAPE");
      expect(pane.input()).toBe("hey al how");
      await act(async () => pane.mockInput.typeText("i"));
      await pane.renderOnce();
      expect(pane.input()).toBe("hey ali how");
    } finally {
      pane.destroy();
    }
  });

  test("a word nothing matches opens no list", async () => {
    const pane = await typedPane("zz");
    try {
      await pane.press("TAB");
      expect(pane.input()).toBe("zz");
      expect(pane.screen()).not.toContain(glyphs.selectedRow);
    } finally {
      pane.destroy();
    }
  });

  test("the list opens under the word it completes", async () => {
    const pane = await typedPane("hello al");
    try {
      await pane.press("TAB");
      const rows = pane.screen().split("\n");
      const inputRow = rows.find((row) => row.includes("test/#honk"))!;
      const top = rows.find((row) => row.includes(glyphs.border?.topLeft ?? "╭"))!;
      expect(top.indexOf(glyphs.border?.topLeft ?? "╭")).toBe(inputRow.lastIndexOf("al"));
    } finally {
      pane.destroy();
    }
  });

  test("channels from the channel list show their user count", async () => {
    const channelList: ChannelList = {
      channels: [
        { name: "#ruby", users: 412, topic: "" },
        { name: "#rust", users: 1051, topic: "" },
      ],
      state: "idle",
      received: 2,
      includeSmall: false,
      updatedAt: 1,
    };
    const pane = await typedPane("/join #ru", undefined, { onCompleteChannel: () => channelList }, { channelList });
    try {
      await pane.press("TAB");
      const rows = pane.screen().split("\n");
      expect(rows.find((row) => row.includes(`${glyphs.selectedRow} #rust`))).toMatch(/#rust +1,051 /);
      expect(rows.find((row) => row.includes("#ruby"))).toMatch(/#ruby +412 /);
      // The command hint follows: the argument still to type, and what /join does.
      expect(pane.input()).toBe("/join #rust [key]  - Join channels");
    } finally {
      pane.destroy();
    }
  });

  test("a paste of several lines closes the list", async () => {
    const pasted: string[][] = [];
    const pane = await typedPane("al", undefined, { onPasteLines: (lines) => pasted.push(lines) });
    try {
      await pane.press("TAB");
      await act(async () => pane.mockInput.pasteBracketedText("x\ny"));
      await pane.renderOnce();
      expect(pasted).toEqual([["alan: x", "y"]]);
      expect(pane.screen()).not.toContain("kalle");
    } finally {
      pane.destroy();
    }
  });

  test("a # word with one match and no list coming goes in at once", async () => {
    const pane = await typedPane("#hon", undefined, { onCompleteChannel: () => undefined });
    try {
      await pane.press("TAB");
      expect(pane.input()).toBe("#honk");
      expect(pane.screen()).not.toContain(glyphs.selectedRow);
    } finally {
      pane.destroy();
    }
  });

  test("a Tab with no match leaves nothing behind that opens the list later", async () => {
    const pane = await typedPane("#hz", undefined, { onCompleteChannel: () => undefined });
    try {
      await pane.press("TAB");
      // "#h" matches #honk, but no Tab asked for a list since.
      await pane.press("BACKSPACE");
      expect(pane.input()).toBe("#h");
      expect(pane.screen()).not.toContain(glyphs.selectedRow);
    } finally {
      pane.destroy();
    }
  });

  test("a single match goes in with no list", async () => {
    const pane = await typedPane("ka");
    try {
      await pane.press("TAB");
      expect(pane.input()).toBe("kalle:");
      expect(pane.screen()).not.toContain(glyphs.selectedRow);
    } finally {
      pane.destroy();
    }
  });
});

test("Tab on a # word waits for the channel list, then puts the best match in", async () => {
  const withList = (list: ChannelList) => testServer("test", [fullBuffer()], { nick: "me", channelList: list });
  const loading: ChannelList = { channels: [], state: "loading", received: 1834, includeSmall: false };
  const pane = await statefulPane(
    {},
    { inputFocused: true, onCompleteChannel: () => loading, server: withList(loading) },
    16,
  );
  const inputRow = (rows: string[]) => rows.find((row) => row.includes("test/#honk"))!;
  try {
    await act(async () => pane.mockInput.typeText("/join #ru"));
    await act(async () => pane.mockInput.pressKey("TAB"));
    let rows = await pane.screen();
    expect(rows.join("\n")).toContain(`loading channels${glyphs.ellipsis} 1,834`);

    const channels = [
      { name: "#ruby", users: 412, topic: "" },
      { name: "#rust", users: 1051, topic: "" },
    ];
    await pane.update({ server: withList({ channels, state: "idle", received: 2, includeSmall: false }) });
    rows = await pane.screen();
    // The Tab is still waiting, so the best match goes in when it comes.
    expect(inputRow(rows)).toContain("/join #rust");
    expect(rows.join("\n")).not.toContain("loading channels");
    expect(rows.find((row) => row.includes(`${glyphs.selectedRow} #rust`))).toMatch(/#rust +1,051 /);
  } finally {
    await pane.destroy();
  }
});

test("while the channel list loads, typing closes the list, and Enter sends nothing", async () => {
  const withList = (list: ChannelList) => testServer("test", [fullBuffer()], { nick: "me", channelList: list });
  const loading: ChannelList = { channels: [], state: "loading", received: 3, includeSmall: false };
  const sent: string[] = [];
  const pane = await statefulPane(
    {},
    {
      inputFocused: true,
      onCompleteChannel: () => loading,
      onSubmit: (text) => void sent.push(text),
      server: withList(loading),
    },
    16,
  );
  try {
    await act(async () => pane.mockInput.typeText("/join #ru"));
    await act(async () => pane.mockInput.pressKey("TAB"));
    expect((await pane.screen()).join("\n")).toContain("loading channels");
    await act(async () => pane.mockInput.pressEnter());
    expect(sent).toEqual([]);
    expect((await pane.screen()).join("\n")).not.toContain("loading channels");
    await act(async () => pane.mockInput.pressKey("TAB"));
    await act(async () => pane.mockInput.typeText("s"));
    expect((await pane.screen()).join("\n")).not.toContain("loading channels");
  } finally {
    await pane.destroy();
  }
});

describe("the command hint", () => {
  /** The input row of a focused #honk, after the prompt, once `typed` is typed. */
  async function hinted(typed: string, width = 120) {
    const pane = await renderPane({ users: nicks("me") }, width, { inputFocused: true });
    await act(async () => pane.mockInput.typeText(typed));
    await pane.renderOnce();
    const row = () =>
      pane
        .captureCharFrame()
        .split("\n")
        .find((r) => r.includes("test/#honk"))!
        .split(glyphs.prompt)
        .at(-1)!
        .trimEnd();
    return { ...pane, row };
  }

  test("after a command, its arguments, what it does and an example follow the text", async () => {
    const pane = await hinted("/join ");
    expect(pane.row()).toBe(" /join <#channel>[,#more] [key]  - Join channels  e.g. /join #rust");
  });

  test("while you type an argument, the ones after it follow, one cell after the word", async () => {
    const pane = await hinted("/connect irc.libera.chat");
    expect(pane.row()).toBe(" /connect irc.libera.chat [port] [nick] [#channel...]  - Connect to a server");
  });

  test("it goes away when the cursor leaves the end of the text", async () => {
    const pane = await hinted("/join ");
    await act(async () => pane.mockInput.pressArrow("left"));
    await pane.renderOnce();
    expect(pane.row()).toBe(" /join");
  });

  test("a wide character in the line does not hide it", async () => {
    const pane = await hinted("/msg 日本 ");
    expect(pane.row()).toBe(" /msg 日本 [text]  - Open a DM");
  });

  test("a line from the history gets its hint, at its own end", async () => {
    const pane = await hinted("/kick bob ");
    await act(async () => pane.mockInput.pressEnter());
    await act(async () => pane.mockInput.typeText("/invite annabel "));
    await act(async () => pane.mockInput.pressArrow("up"));
    await pane.renderOnce();
    expect(pane.row()).toBe(" /kick bob [reason]  - Remove someone from this channel");
  });

  test("Up never brings back an /oper or /register line: the input history skips its password", async () => {
    const pane = await hinted("/whois bob");
    await act(async () => pane.mockInput.pressEnter());
    for (const line of ["/oper admin hunter2", "/register * hunter2"]) {
      await act(async () => pane.mockInput.typeText(line));
      await act(async () => pane.mockInput.pressEnter());
    }
    await act(async () => pane.mockInput.pressArrow("up"));
    await pane.renderOnce();
    expect(pane.row()).toBe(" /whois bob");
    expect(pane.captureCharFrame()).not.toContain("hunter2");
  });

  test("on a narrow input only what fits shows: the arguments, cut if they must be", async () => {
    const pane = await hinted("/join ", 40);
    expect(pane.row()).toMatch(/^ \/join <#channel>/);
    expect(pane.row()).not.toContain("Join channels");
  });
});

test("a draft/multiline message shows each of its lines on a row of its own, under the text, with its indent", async () => {
  const code = { ...message(1), from: "goose", text: 'fn main() {\n    println!("hello");\n}' };
  const screen = await renderLines({ messages: [message(0), code, { ...message(2), from: "duck" }] });
  const rows = screen.filter((l) => l.includes("│")).map((l) => l.trimEnd());
  const text = (row: string) => row.slice(row.indexOf("│") + 2);
  expect(rows.map(text)).toEqual(["line 0", "fn main() {", '    println!("hello");', "}", "line 2"]);
  // The rows after the first hang under the text, with no time and no nick.
  expect(rows[2]!.slice(0, rows[2]!.indexOf("│")).trim()).toBe("");
});

test.each(["system", "error"] as const)(
  "a %s Line shows each of its lines on a row of its own, under the text, with its indent",
  async (kind) => {
    const own = { ...message(1), kind, from: undefined, text: "Something went wrong.\nTo fix it, type:\n  /fix it now" };
    const screen = await renderLines({ messages: [message(0), own, { ...message(2), from: "duck" }] });
    const rows = screen.filter((l) => l.includes("│")).map((l) => l.trimEnd());
    const text = (row: string) => row.slice(row.indexOf("│") + 2);
    expect(rows.map(text)).toEqual(["line 0", "Something went wrong.", "To fix it, type:", "  /fix it now", "line 2"]);
    // The rows after the first hang under the text, with no time and no marker.
    for (const row of rows.slice(2, 4)) expect(row.slice(0, row.indexOf("│")).trim()).toBe("");
  },
);

test("a split message of honk's at a narrow width: each line wraps under the text column, with no time or marker", async () => {
  const fp = "81:A8:20:EC:29:FD:79:2E:C5:98:64:0B:E1:9E:CF:B8:40:89:29:8B:7E:FD:2E:33:F6:01:C8:81:89:34:DC:76";
  const end = { why: "tls", code: "DEPTH_ZERO_SELF_SIGNED_CERT", fatal: { code: "tls-failed", text: "x", pinnable: true, fingerprint: fp } } as const;
  const text = describeEnd(end, { host: "127.0.0.1", port: 17430 })!;
  const pane = await statefulPane({ messages: [{ ...message(1), kind: "error", from: undefined, text }] }, { paneWidth: 50 }, 30);
  const rows = (await pane.screen()).filter((l) => l.includes("│")).map((l) => l.trimEnd());
  await pane.destroy();
  const shown = (row: string) => row.slice(row.indexOf("│") + 2);
  expect(rows.map(shown)).toEqual([
    "The TLS certificate of 127.0.0.",
    "1:17430 was rejected: it is",
    "self-signed.",
    "honk stopped reconnecting.",
    "Its SHA-256 fingerprint is:",
    "  81:A8:20:EC:29:FD:79:2E:C5:",
    "98:64:0B:E1:9E:CF:B8:40:89:29:",
    "8B:7E:FD:2E:33:F6:01:C8:81:89:",
    "34:DC:76",
    "If this is your own server,",
    "check that it matches the one",
    "on the server, then type:",
    "  /trust",
    "To trust it at every start, add",
    "this to the server in your",
    "config:",
    '  "tlsFingerprint": "81:A8:20:',
    "EC:29:FD:79:2E:C5:98:64:0B:E1:",
    "9E:CF:B8:40:89:29:8B:7E:FD:2E:",
    '33:F6:01:C8:81:89:34:DC:76"',
  ]);
  // Only the first row has the time and the "!": the others hang under the text.
  expect(rows[0]).toStartWith(" 12:00        ! │");
  for (const row of rows.slice(1)) expect(row.slice(0, row.indexOf("│")).trim()).toBe("");
});

describe("asking before a big paste", () => {
  /**
   * A focused pane that records the pastes it sends; `height` rows tall. It asks, as App
   * does with pasteConfirmLines 5, on a server that takes 15 lines in one message.
   */
  async function pastePane(props: Partial<PaneProps> = {}, buffer: Partial<BufferState> = {}, height = 24) {
    const sent: string[][] = [];
    const pane = await statefulPane(
      buffer,
      {
        inputFocused: true,
        paneWidth: 100,
        confirmPaste: (lines) => (lines.length > 5 ? Math.ceil(lines.length / 15) : undefined),
        onPasteLines: (lines) => sent.push(lines),
        ...props,
      },
      height,
    );
    // The dialog measures its preview on its first frame and fits it on the next.
    const frames = async () => {
      await pane.screen();
      return (await pane.screen()).map((row) => row.trim());
    };
    const paste = async (text: string) => {
      await act(async () => pane.mockInput.pasteBracketedText(text));
      await frames();
    };
    const press = async (key: KeyInput) => {
      await act(async () => pane.mockInput.pressKey(key));
      if (key === "ESCAPE") await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      await frames();
    };
    const prompt = `${buffer.name ?? "#honk"} \u276f`;
    /** The text inside the dialog's border on each row that has some. */
    const dialog = async () =>
      (await frames()).filter((r) => r.startsWith("\u2502") && r.endsWith("\u2502")).map((r) => r.slice(1, -1).trim());
    /** The input bar row: the prompt and what follows it. */
    const bar = async () => (await frames()).find((row) => row.includes(prompt))!;
    return { ...pane, sent, paste, press, frames, dialog, bar };
  }
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

  test("a big paste asks in a dialog: where it goes, who sees it, the first lines; Enter sends it", async () => {
    const pane = await pastePane();
    try {
      await pane.paste(lines(20).join("\n"));
      expect(pane.sent).toEqual([]);
      expect(await pane.dialog()).toEqual([
        "Paste 20 lines to #honk?",
        "It goes out as 2 messages. Everyone in #honk will see it.",
        "",
        "line 1",
        "line 2",
        "line 3",
        "line 4",
        "line 5",
        "line 6",
        "... and 14 more lines",
        "",
        "Enter Send 20 lines   Esc Cancel",
      ]);
      // Other keys do nothing while it asks.
      await pane.press("a");
      expect(pane.sent).toEqual([]);
      expect(await pane.bar()).toContain("Message or /help...");
      await pane.press("RETURN");
      expect(pane.sent).toEqual([lines(20)]);
      expect(await pane.dialog()).toEqual([]);
    } finally {
      pane.destroy();
    }
  });

  test("Esc drops the paste and closes the dialog", async () => {
    const pane = await pastePane();
    try {
      await pane.paste(lines(6).join("\n"));
      expect((await pane.dialog())[0]).toBe("Paste 6 lines to #honk?");
      await pane.press("ESCAPE");
      expect(pane.sent).toEqual([]);
      expect(await pane.dialog()).toEqual([]);
      expect(await pane.bar()).toContain("Message or /help...");
    } finally {
      pane.destroy();
    }
  });

  test("a paste that waits is dropped on a switch, and the text typed before it stays with its buffer", async () => {
    const pane = await pastePane();
    try {
      await act(async () => pane.mockInput.typeText("before "));
      await pane.paste(lines(20).join("\n"));
      expect((await pane.dialog())[0]).toBe("Paste 20 lines to #honk?");
      await pane.update({ buffer: { name: "#go" } });
      expect(await pane.dialog()).toEqual([]);
      await pane.press("RETURN");
      expect(pane.sent).toEqual([]);
      await pane.update({ buffer: { name: "#honk" } });
      expect(await pane.bar()).toContain(`${glyphs.prompt} before`);
    } finally {
      pane.destroy();
    }
  });

  test("Esc gives back the text you had typed before the paste", async () => {
    const pane = await pastePane();
    try {
      await act(async () => pane.mockInput.typeText("my reply"));
      await pane.paste(lines(8).join("\n"));
      // The paste goes on from what you typed, as without the question.
      expect(await pane.dialog()).toContain("my replyline 1");
      await pane.press("ESCAPE");
      expect(await pane.bar()).toContain("my reply");
      expect(pane.sent).toEqual([]);
    } finally {
      pane.destroy();
    }
  });

  test("in a DM the dialog names the nick that sees it", async () => {
    const pane = await pastePane({}, { name: "alice", kind: "dm" });
    try {
      await pane.paste(lines(8).join("\n"));
      expect((await pane.dialog()).slice(0, 2)).toEqual(["Paste 8 lines to alice?", "It goes out as one message. alice will see it."]);
    } finally {
      pane.destroy();
    }
  });

  test("in a DCC chat the dialog names the nick, without the =", async () => {
    const pane = await pastePane({}, { name: "=bob", kind: "dcc" });
    try {
      await pane.paste(lines(8).join("\n"));
      expect((await pane.dialog()).slice(0, 2)).toEqual(["Paste 8 lines to bob?", "It goes out as one message. bob will see it."]);
    } finally {
      pane.destroy();
    }
  });

  test("a narrow pane wraps who sees it and cuts long lines, not the keys", async () => {
    const pane = await pastePane({ paneWidth: 44 });
    try {
      await pane.paste([`a first line that goes on ${"and on ".repeat(10)}to the end`, ...lines(9)].join("\n"));
      const dialog = await pane.dialog();
      expect(dialog[0]).toBe("Paste 10 lines to #honk?");
      expect(dialog.slice(1, 3).join(" ")).toBe("It goes out as one message. Everyone in #honk will see it.");
      expect(dialog.join("\n")).not.toContain("to the end");
      expect(dialog.at(-1)).toBe("Enter Send 10 lines   Esc Cancel");
    } finally {
      pane.destroy();
    }
  });

  test("on a very narrow pane the keys wrap rather than lose Esc, and the dialog stays inside the pane", async () => {
    const pane = await pastePane({ paneWidth: 28 });
    try {
      await pane.paste(lines(8).join("\n"));
      const dialog = (await pane.dialog()).join(" ");
      expect(dialog).toContain("Enter Send");
      expect(dialog).toContain("Esc Cancel");
      expect((await pane.frames()).every((r) => cellWidth(r) <= 28)).toBe(true);
    } finally {
      pane.destroy();
    }
  });

  test("a long channel name wraps in the title, so you see where the paste goes", async () => {
    const pane = await pastePane({ paneWidth: 44 }, { name: "#some-project-development-offtopic" });
    try {
      await pane.paste(lines(8).join("\n"));
      // It wraps after a hyphen: the rows joined with nothing give the name whole.
      expect((await pane.dialog()).join("")).toContain("to #some-project-development-offtopic?");
      expect((await pane.dialog()).at(-1)).toBe("Enter Send 8 lines   Esc Cancel");
    } finally {
      pane.destroy();
    }
  });

  test("a short pane shows fewer lines of the paste, and still the question and the keys", async () => {
    const pane = await pastePane({}, {}, 15);
    try {
      await pane.paste(lines(20).join("\n"));
      const dialog = await pane.dialog();
      expect(dialog[0]).toBe("Paste 20 lines to #honk?");
      expect(dialog).toContain("line 1");
      expect(dialog).not.toContain("line 6");
      // The count matches the lines that show.
      const shown = dialog.filter((r) => r.startsWith("line ")).length;
      expect(dialog).toContain(`... and ${20 - shown} more lines`);
      expect(dialog.at(-1)).toBe("Enter Send 20 lines   Esc Cancel");
    } finally {
      pane.destroy();
    }
  });

  test("after the terminal gets shorter or taller, the dialog fits again", async () => {
    const pane = await pastePane({}, {}, 34);
    try {
      await pane.paste(lines(20).join("\n"));
      expect(await pane.dialog()).toContain("line 6");
      await act(async () => pane.resize(100, 16));
      let dialog = await pane.dialog();
      expect(dialog[0]).toBe("Paste 20 lines to #honk?");
      expect(dialog).not.toContain("line 6");
      expect(dialog.at(-1)).toBe("Enter Send 20 lines   Esc Cancel");
      await act(async () => pane.resize(100, 34));
      dialog = await pane.dialog();
      expect(dialog).toContain("line 6");
      expect(dialog).toContain("... and 14 more lines");
    } finally {
      pane.destroy();
    }
  });

  test("while another window has the keys (the omnibox), the dialog hides; it comes back after", async () => {
    const pane = await pastePane();
    try {
      await pane.paste(lines(8).join("\n"));
      expect((await pane.dialog())[0]).toBe("Paste 8 lines to #honk?");
      await pane.update({ inputFocused: false });
      expect(await pane.dialog()).toEqual([]);
      await pane.update({ inputFocused: true });
      expect((await pane.dialog())[0]).toBe("Paste 8 lines to #honk?");
      await pane.press("RETURN");
      expect(pane.sent).toEqual([lines(8)]);
    } finally {
      pane.destroy();
    }
  });

  test("a second paste while honk asks is ignored", async () => {
    const pane = await pastePane();
    try {
      await pane.paste(lines(8).join("\n"));
      await pane.paste("x\ny");
      expect(pane.sent).toEqual([]);
      expect((await pane.dialog())[0]).toBe("Paste 8 lines to #honk?");
      await pane.press("RETURN");
      expect(pane.sent).toEqual([lines(8)]);
    } finally {
      pane.destroy();
    }
  });

  test("switching to another buffer drops the paste, so Enter can't send it there", async () => {
    const pane = await pastePane({}, { name: "alice", kind: "dm" });
    try {
      await pane.paste(lines(8).join("\n"));
      expect((await pane.dialog())[0]).toBe("Paste 8 lines to alice?");
      await pane.update({ buffer: { name: "#honk", kind: "channel" } });
      expect(await pane.dialog()).toEqual([]);
      await pane.press("RETURN");
      expect(pane.sent).toEqual([]);
    } finally {
      pane.destroy();
    }
  });

  test("a paste that confirmPaste does not ask about goes at once", async () => {
    const pane = await pastePane();
    try {
      await pane.paste(lines(5).join("\n"));
      expect(pane.sent).toEqual([lines(5)]);
    } finally {
      pane.destroy();
    }
  });

  test("a paste that would be refused goes on at once, so its error shows", async () => {
    const pane = await pastePane({ confirmPaste: () => undefined });
    try {
      await pane.paste(lines(150).join("\n"));
      expect(pane.sent).toEqual([lines(150)]);
    } finally {
      pane.destroy();
    }
  });
});

test("#73: a search hit draws its text bright on the selection color, other lines in the text color", async () => {
  const pane = await renderPane({ messages: [message(1), message(2)] }, 60, {
    jump: { lineId: "m1", onBack: () => {} },
  });
  try {
    const span = (text: string) => {
      const found = pane.captureSpans().lines.flatMap((l) => l.spans).find((sp) => sp.text.includes(text));
      if (!found) throw new Error(`"${text}" is not on screen`);
      return found;
    };
    expect(span("line 1").bg.equals(parseColor(theme.bgOverlaySel))).toBe(true);
    expect(span("line 1").fg.equals(parseColor(theme.fgBright))).toBe(true);
    expect(span("line 2").fg.equals(parseColor(theme.fgPrimary))).toBe(true);
  } finally {
    pane.destroy();
  }
});

describe("a nick that repeats the line above", () => {
  /** For each message, whether the nick on its row is "dim", in its own "color", or "other". */
  async function nickColors(messages: ChatMessage[], props: Partial<PaneProps> = {}) {
    const { screen, captureSpans, destroy } = await renderPane({ messages }, 60, props);
    try {
      const frame = captureSpans();
      return messages.filter((msg) => msg.kind === "message").map((msg) => {
        const nick = [`${msg.from} │ ${msg.text}`];
        if (colored(frame, screen, nick, theme.fgDim)[0]) return "dim";
        return colored(frame, screen, nick, nickColor(msg.from!))[0] ? "color" : "other";
      });
    } finally {
      destroy();
    }
  }
  const at = (i: number, from: string, minutes: number): ChatMessage => ({
    ...message(i),
    from,
    timestamp: noonToday().getTime() + minutes * 60_000,
  });

  test("is drawn dim, and a new nick in its color", async () => {
    expect(await nickColors([at(0, "fern", 0), at(1, "fern", 0), at(2, "bob", 1), at(3, "fern", 1)])).toEqual([
      "color",
      "dim",
      "color",
      "color",
    ]);
  });

  test("gets its color again 5 minutes after the line above", async () => {
    expect(await nickColors([at(0, "fern", 0), at(1, "fern", 4), at(2, "fern", 9)])).toEqual(["color", "dim", "color"]);
  });

  test("is drawn dim across a join that joinPart hides, as if the join were not there", async () => {
    const join: ChatMessage = {
      ...at(1, "guest", 0),
      kind: "join",
      text: joinText("guest", "#honk"),
      event: { nick: "guest", move: "join" },
    };
    expect(await nickColors([at(0, "fern", 0), join, at(2, "fern", 1)], { joinPart: "none" })).toEqual(["color", "dim"]);
  });
});

/** The span that draws the cell at (x, y) of a captureSpans() frame. */
function spanAt<Span extends { width: number }>(frame: { lines: { spans: Span[] }[] }, x: number, y: number) {
  let left = x;
  for (const span of frame.lines[y]!.spans) {
    if (left < span.width) return span;
    left -= span.width;
  }
  return undefined;
}

/** For each of `texts`, whether the cell where it starts has the text color `fg`. */
function colored(frame: Parameters<typeof spanAt<{ width: number; fg: RGBA }>>[0], screen: string[], texts: string[], fg: string) {
  return texts.map((text) => {
    const { x, y } = cellOf(screen, text, 0, 0);
    return spanAt(frame, x, y)?.fg.equals(parseColor(fg)) ?? false;
  });
}

describe("colors of names in messages", () => {
  const line: ChatMessage = { ...message(0), text: "bob: ask in #rust, hello carol" };

  async function render(msg: ChatMessage, props: Partial<PaneProps> = {}, users = nicks("bob", "carol")) {
    const pane = await renderPane({ users, messages: [msg] }, 60, props);
    return { ...pane, colored: (texts: string[], fg: string) => colored(pane.captureSpans(), pane.screen, texts, fg) };
  }

  test("nicks get their color and channels the channel color, by default", async () => {
    const pane = await render(line);
    try {
      expect(pane.colored(["bob:"], nickColor("bob"))).toEqual([true]);
      expect(pane.colored(["carol"], nickColor("carol"))).toEqual([true]);
      expect(pane.colored(["#rust"], theme.accent)).toEqual([true]);
      expect(pane.colored(["ask"], theme.fgPrimary)).toEqual([true]);
    } finally {
      pane.destroy();
    }
  });

  test('"colorNamesInText": false draws the whole message in one color', async () => {
    const pane = await render(line, { colorNamesInText: false });
    try {
      expect(pane.colored(["bob:", "#rust", "ask", "carol"], theme.fgPrimary)).toEqual([true, true, true, true]);
    } finally {
      pane.destroy();
    }
  });

  test("a line the server has not confirmed stays dimmed, names too", async () => {
    const pane = await render({ ...line, isSelf: true, delivery: "pending" });
    try {
      expect(pane.colored(["bob:", "#rust", "ask"], theme.fgMuted)).toEqual([true, true, true]);
    } finally {
      pane.destroy();
    }
  });

  test("with only you in the user list, channels are colored and nicks wait for the list", async () => {
    // Your own JOIN puts you in the list before the NAMES reply.
    const pane = await render(line, {}, nicks("me"));
    try {
      expect(pane.colored(["#rust"], theme.accent)).toEqual([true]);
      expect(pane.colored(["bob:"], theme.fgPrimary)).toEqual([true]);
    } finally {
      pane.destroy();
    }
  });

  test("lines drawn before the user list comes in get their nick colors when it does", async () => {
    // Handlers that keep their identity, as App's do, so the rows render again only for the users.
    const handlers = { onSelectUser: () => {}, onNickMenu: () => {}, onJoinChannel: () => {}, onChannelMenu: () => {} };
    const pane = await statefulPane({ users: [], messages: [line] }, handlers);
    try {
      /** Draws a frame, then whether "bob:" has the color `fg` in it. */
      const bobIs = async (fg: string) => {
        const screen = await pane.screen();
        return colored(pane.captureSpans(), screen, ["bob:"], fg);
      };
      expect(await bobIs(theme.fgPrimary)).toEqual([true]);
      await pane.update({ buffer: { users: nicks("bob", "carol") } });
      expect(await bobIs(nickColor("bob"))).toEqual([true]);
    } finally {
      await pane.destroy();
    }
  });
});

describe("a long Buffer draws only the rows near the screen (#510)", () => {
  // At 24 rows the window is MIN_WINDOW_ROWS: 100 rows.
  const lines = (from: number, count: number) => Array.from({ length: count }, (_, i) => message(from + i));
  const drawn = (pane: { renderer: { root: { findDescendantById(id: string): unknown } } }, id: string) =>
    pane.renderer.root.findDescendantById(rowId(id)) !== undefined;
  type Scroller = { parent: unknown; scrollBy: (n: number) => void; scrollTo: (n: number) => void; scrollHeight: number };
  /** The scrollbox: the closest parent of the row of Line `id` that scrolls. */
  const scrollbox = (pane: { renderer: { root: { findDescendantById(id: string): unknown } } }, id: string) => {
    let sb = pane.renderer.root.findDescendantById(rowId(id)) as Partial<Scroller>;
    while (!sb.scrollTo) sb = sb.parent as Partial<Scroller>;
    return sb as Scroller;
  };
  /** Each step moved the view by the same rows; only the last one may stop short at the edge. */
  const expectEvenSteps = (tops: number[], last: "may stop short" | "same" = "may stop short") => {
    const steps = tops.slice(1).map((top, i) => Math.abs(top - tops[i]!));
    if (last === "same") return expect(new Set(steps)).toEqual(new Set([steps[0]!]));
    expect(new Set(steps.slice(0, -1))).toEqual(new Set([steps[0]!]));
    expect(steps.at(-1)!).toBeLessThanOrEqual(steps[0]!);
  };

  /** A pane of `count` Lines with the keys, and a PageUp/PageDown that runs its slide to the end. */
  async function longPane(count: number, props: Partial<PaneProps> = {}) {
    const scrollFrames = manualFrames();
    const pane = await statefulPane({ messages: lines(0, count) }, { inputFocused: true, scrollFrames, ...props }, 24);
    /** A few frames: the new rows render, then the scroll that keeps the view in place. */
    const settle = async () => {
      for (let i = 0; i < 3; i++) await act(() => pane.renderOnce());
    };
    /** Runs the slide to its end. A load of older Lines slides the rest of its rows after the layout that places them. */
    const drain = async () => {
      for (let round = 0; round === 0 || scrollFrames.waiting() > 0; round++) {
        if (round >= 3) throw new Error("the slide did not end after 3 rounds of frames");
        await scrollFrames.runAll((run) => act(async () => run()));
        await settle();
      }
    };
    const press = async (key: "pageup" | "pagedown") => {
      await act(async () => pane.mockInput.pressKey(key === "pageup" ? "\x1b[5~" : "\x1b[6~"));
      await drain();
    };
    const top = async () => firstLineNumber((await pane.screen()).join("\n"));
    return { ...pane, press, drain, settle, top, scrollFrames };
  }

  /** A pane of 300 Lines after 15 PageUps, far from the end. */
  async function scrolledUp() {
    const pane = await longPane(300);
    for (let i = 0; i < 15; i++) await pane.press("pageup");
    return pane;
  }

  /** As scrolledUp, then `messages` in the Buffer, as new Lines arrive or the limit drops old ones. */
  async function scrolledUpWith(messages: ChatMessage[]) {
    const pane = await scrolledUp();
    await pane.update({ buffer: { messages } });
    await pane.settle();
    return pane;
  }

  test("at the bottom, only the last 100 rows are drawn", async () => {
    const pane = await longPane(300);
    try {
      await pane.screen();
      expect(drawn(pane, "m199")).toBe(false);
      expect(drawn(pane, "m200")).toBe(true);
      expect(drawn(pane, "m299")).toBe(true);
    } finally {
      await pane.destroy();
    }
  });

  test("scrolling up draws more rows without a jump, and loads older Lines only at the real top", async () => {
    let loads = 0;
    const pane = await longPane(300, { onLoadOlder: () => (loads++, 0) });
    try {
      const tops = [await pane.top()];
      for (let i = 0; i < 60 && tops.at(-1)! > 0; i++) {
        await pane.press("pageup");
        tops.push(await pane.top());
        if (tops.at(-1)! > 0) expect(loads).toBe(0);
      }
      expect(tops.at(-1)).toBe(0);
      // Each PageUp moves the view up by the same rows, also where more rows are drawn
      // above; only the last one stops at the top.
      expectEvenSteps(tops);
      expect(drawn(pane, "m0")).toBe(true);
      expect(loads).toBeGreaterThan(0);
    } finally {
      await pane.destroy();
    }
  });

  test("PageUp moves the same rows at a load of older Lines as at every other step (#525)", async () => {
    // Lines 1000 to 1299 in the Buffer, and 200 more older ones in the Log at each load.
    let oldest = 1000;
    let loads = 0;
    const pane = await longPane(0, {
      onLoadOlder: () => {
        if (oldest === 0) return 0;
        loads++;
        oldest -= 200;
        // ChatPane calls this inside its own update, so it can't use pane.update and its act.
        pane.set({ buffer: { messages: lines(oldest, 1300 - oldest) } });
        return 200;
      },
    });
    try {
      await pane.update({ buffer: { messages: lines(1000, 300) } });
      await pane.settle();
      const tops = [await pane.top()];
      for (let i = 0; i < 120 && loads < 3; i++) {
        await pane.press("pageup");
        tops.push(await pane.top());
      }
      expect(loads).toBe(3);
      expectEvenSteps(tops, "same");
    } finally {
      await pane.destroy();
    }
  });

  test("a PageDown right after a load of older Lines is not undone by the rest of the PageUp", async () => {
    let loads = 0;
    const pane = await longPane(0, {
      onLoadOlder: () => {
        if (loads++ > 0) return 0;
        pane.set({ buffer: { messages: lines(800, 500) } });
        return 200;
      },
    });
    const { scrollFrames } = pane;
    try {
      await pane.update({ buffer: { messages: lines(1000, 300) } });
      await pane.settle();
      // PageUp, one frame at a time, up to the frame that loads.
      for (let i = 0; i < 400 && loads === 0; i++) {
        if (scrollFrames.waiting() === 0) await act(async () => pane.mockInput.pressKey("\x1b[5~"));
        else await act(async () => scrollFrames.run());
        // Each frame draws, as in the app, up to the frame that loads.
        if (loads === 0) await act(() => pane.renderOnce());
      }
      expect(loads).toBe(1);
      // At the load, line 1000 is at the top. PageDown before the loaded rows are placed.
      await pane.press("pagedown");
      expect(await pane.top()).toBeGreaterThan(1000);
    } finally {
      await pane.destroy();
    }
  });

  test("a load of older Lines still waiting when the Buffer changes does not scroll the next one", async () => {
    let loads = 0;
    // The Log answers, but the loaded Lines never come: the load still waits.
    const pane = await longPane(300, { onLoadOlder: () => (loads++, 200) });
    try {
      for (let i = 0; i < 80 && loads === 0; i++) await pane.press("pageup");
      expect(loads).toBe(1);
      await pane.update({ buffer: { name: "#other", messages: lines(0, 300) } });
      await pane.drain();
      await pane.settle();
      expect((await pane.screen()).join("\n")).toContain("line 299");
    } finally {
      await pane.destroy();
    }
  });

  test("new Lines while scrolled up are counted, not drawn (#537)", async () => {
    const pane = await scrolledUp();
    try {
      const top = await pane.top();
      await pane.update({ buffer: { messages: lines(0, 450) } });
      await pane.settle();
      expect(await pane.top()).toBe(top);
      expect(drawn(pane, "m299")).toBe(true);
      expect(drawn(pane, "m300")).toBe(false);
      expect((await pane.screen()).join("\n")).toContain("150 new messages below");
    } finally {
      await pane.destroy();
    }
  });

  test("PageDown from far up goes through the Lines that were not drawn, without a jump (#537)", async () => {
    const pane = await scrolledUpWith(lines(0, 450));
    try {
      const tops = [await pane.top()];
      for (let i = 0; i < 80 && !(await pane.screen()).join("\n").includes("line 449"); i++) {
        await pane.press("pagedown");
        tops.push(await pane.top());
      }
      // Each PageDown moves the view down by the same rows, also where more rows are
      // drawn below; only the last one stops at the end.
      expectEvenSteps(tops);
      expect((await pane.screen()).join("\n")).not.toContain("new messages below");
      // At the end again, the view follows new Lines.
      await pane.update({ buffer: { messages: lines(0, 460) } });
      await pane.settle();
      expect((await pane.screen()).join("\n")).toContain("line 459");
    } finally {
      await pane.destroy();
    }
  });

  test("a click on the new messages bar shows the newest Line (#537)", async () => {
    const pane = await scrolledUpWith(lines(0, 1000));
    try {
      const screen = await pane.screen();
      const y = screen.findIndex((row) => row.includes("new messages below"));
      await act(() => pane.mockMouse.click(4, y));
      await pane.settle();
      const after = (await pane.screen()).join("\n");
      expect(after).toContain("line 999");
      expect(after).not.toContain("new messages below");
    } finally {
      await pane.destroy();
    }
  });

  test("a scroll to the bottom of the drawn rows stops there, not at the newest Line (#537)", async () => {
    const pane = await scrolledUpWith(lines(0, 1000));
    try {
      // As a drag of the scrollbar to its end does.
      const sb = scrollbox(pane, "m299");
      await act(async () => sb.scrollTo(sb.scrollHeight));
      await pane.settle();
      await pane.settle();
      expect(await pane.top()).toBeLessThan(400);
      expect((await pane.screen()).join("\n")).toContain("new messages below");
    } finally {
      await pane.destroy();
    }
  });

  test("after the Buffer's limit drops the first drawn Line, closing a search hit below keeps the view (#537)", async () => {
    // The Buffer's limit dropped m0..m199, and 200 new Lines came, not drawn.
    const pane = await scrolledUpWith(lines(200, 300));
    try {
      await pane.update({ jump: { lineId: "m450", onBack: () => {} } });
      await pane.settle();
      const top = await pane.top();
      expect(top).toBeGreaterThan(400);
      await pane.update({ jump: undefined });
      await pane.settle();
      expect(await pane.top()).toBe(top);
    } finally {
      await pane.destroy();
    }
  });

  test("scrolled to the top of a long Buffer, the drawn rows stay a few windows, and PageDown goes back without a jump (#537)", async () => {
    const pane = await longPane(600);
    const count = () => lines(0, 600).filter((line) => drawn(pane, line.id)).length;
    try {
      for (let i = 0; i < 120 && (await pane.top()) > 0; i++) await pane.press("pageup");
      expect(await pane.top()).toBe(0);
      expect(count()).toBeLessThanOrEqual(300);
      const tops = [0];
      for (let i = 0; i < 120 && !(await pane.screen()).join("\n").includes("line 599"); i++) {
        await pane.press("pagedown");
        tops.push(await pane.top());
        expect(count()).toBeLessThanOrEqual(300);
      }
      expectEvenSteps(tops);
    } finally {
      await pane.destroy();
    }
  }, 30000);

  test("new Lines while scrolled up don't move the view, and back at the bottom the old rows go", async () => {
    const pane = await scrolledUp();
    try {
      const top = await pane.top();
      expect(drawn(pane, "m150")).toBe(true);
      await pane.update({ buffer: { messages: lines(0, 450) } });
      expect(await pane.top()).toBe(top);
      for (let i = 0; i < 80; i++) await pane.press("pagedown");
      await pane.screen();
      expect(drawn(pane, "m349")).toBe(false);
      expect(drawn(pane, "m350")).toBe(true);
      // At the end again, the view follows new Lines.
      await pane.update({ buffer: { messages: lines(0, 460) } });
      await pane.settle();
      expect((await pane.screen()).join("\n")).toContain("line 459");
    } finally {
      await pane.destroy();
    }
  });

  test("after a search hit far up, going back leaves the view where it is", async () => {
    const pane = await longPane(300);
    try {
      for (let i = 0; i < 3; i++) await pane.press("pageup");
      await pane.update({ jump: { lineId: "m20", onBack: () => {} } });
      await pane.settle();
      const top = await pane.top();
      expect(top).toBeLessThan(30);
      await pane.update({ jump: undefined });
      await pane.settle();
      expect(await pane.top()).toBe(top);
    } finally {
      await pane.destroy();
    }
  });

  test("new Lines one row above the bottom don't move the view", async () => {
    const pane = await longPane(300);
    try {
      await pane.screen();
      // The scrollbox: the closest parent of a row that scrolls.
      const sb = scrollbox(pane, "m299");
      await act(async () => sb.scrollBy(-1));
      await pane.settle();
      const top = await pane.top();
      for (let n = 310; n <= 340; n += 10) {
        await pane.update({ buffer: { messages: lines(0, n) } });
        await pane.settle();
        expect(await pane.top()).toBe(top);
      }
    } finally {
      await pane.destroy();
    }
  });

  test("a selection that starts far up keeps its text when it reaches the end", async () => {
    const pane = await scrolledUp();
    try {
      const screen = await pane.screen();
      const top = await pane.top();
      const y = screen.findIndex((row) => row.includes(`line ${top}`));
      const x = screen[y]!.indexOf(`line ${top}`);
      await act(() => pane.mockMouse.pressDown(x, y));
      await act(() => pane.mockMouse.moveTo(x + 6, y + 2));
      // As the scrollbox scrolls while a drag holds the bottom edge: a key would end the selection.
      const sb = scrollbox(pane, "m299");
      await act(async () => sb.scrollTo(sb.scrollHeight));
      await pane.settle();
      await act(() => pane.mockMouse.moveTo(x + 6, y + 3));
      await act(() => pane.mockMouse.release(x + 6, y + 3));
      await pane.settle();
      const text = pane.renderer.getSelection()?.getSelectedText() ?? "";
      expect(text.startsWith(`line ${top}`)).toBe(true);
    } finally {
      await pane.destroy();
    }
  });

  test("a click leaves no selection that keeps old rows drawn at the end", async () => {
    const pane = await longPane(300);
    try {
      const screen = await pane.screen();
      const y = screen.findIndex((row) => row.includes("line 290"));
      await act(() => pane.mockMouse.click(screen[y]!.indexOf("line 290") + 2, y));
      await pane.update({ buffer: { messages: lines(0, 350) } });
      await pane.settle();
      expect(drawn(pane, "m249")).toBe(false);
      expect(drawn(pane, "m349")).toBe(true);
    } finally {
      await pane.destroy();
    }
  });

  test("a selection made at the end keeps its text while new Lines come", async () => {
    const pane = await longPane(300);
    try {
      const screen = await pane.screen();
      const y = screen.findIndex((row) => row.includes("line 290"));
      const x = screen[y]!.indexOf("line 290");
      await act(() => pane.mockMouse.drag(x, y, x + 7, y));
      expect(pane.renderer.getSelection()?.getSelectedText()).toBe("line 290");
      for (let n = 310; n <= 450; n += 10) {
        await pane.update({ buffer: { messages: lines(0, n) } });
        await pane.settle();
      }
      expect(pane.renderer.getSelection()?.getSelectedText()).toBe("line 290");
    } finally {
      await pane.destroy();
    }
  });

  test("a search hit far up is drawn and shown", async () => {
    const pane = await longPane(300, { jump: { lineId: "m20", onBack: () => {} } });
    try {
      const screen = (await pane.screen()).join("\n");
      expect(screen).toContain("line 20");
    } finally {
      await pane.destroy();
    }
  });
});

describe("who is typing (#190)", () => {
  /** The input row of the pane: the one with the prompt. */
  const inputRow = (frame: string) => frame.split("\n").find((row) => row.includes("test/#honk"))!;

  test("shows at the right end of the input row", async () => {
    const pane = await renderPane({ typing: ["alice"] }, 60);
    try {
      const row = inputRow(pane.captureCharFrame());
      expect(row.trimEnd()).toEndWith("alice is typing");
      // The input bar's right padding.
      expect(row.length - row.trimEnd().length).toBe(2);
    } finally {
      pane.destroy();
    }
  });

  test.each([
    [["alice", "bob"], "alice and bob are typing"],
    [["alice", "bob", "carol"], "alice, bob and carol are typing"],
    [["alice", "bob", "carol", "dave"], "4 people are typing"],
  ])("%j: %s", async (typing, text) => {
    const pane = await renderPane({ typing }, 70);
    try {
      expect(inputRow(pane.captureCharFrame()).trimEnd()).toEndWith(text);
    } finally {
      pane.destroy();
    }
  });

  test("hides when the text you type reaches it, and comes back when there is room", async () => {
    const pane = await renderPane({ typing: ["alice"] }, 60, { inputFocused: true });
    try {
      // 60 cells less the padding (2 + 2), the prompt "test/#honk > " (13), the line (15)
      // and the cursor (1) leave 27 for the text.
      await act(async () => pane.mockInput.typeText("x".repeat(27)));
      await pane.renderOnce();
      expect(inputRow(pane.captureCharFrame())).toContain("alice is typing");
      await act(async () => pane.mockInput.typeText("x"));
      await pane.renderOnce();
      expect(inputRow(pane.captureCharFrame())).not.toContain("alice is typing");
      await act(async () => pane.mockInput.pressBackspace());
      await pane.renderOnce();
      expect(inputRow(pane.captureCharFrame())).toContain("alice is typing");
    } finally {
      pane.destroy();
    }
  });

  test("in a narrow pane, it takes the place of the placeholder, and the prompt stays whole (live test)", async () => {
    // As on the lab: "HonkLab/#typing" in a chat column of 50 cells.
    const pane = await renderPane({ name: "#typing", typing: ["bob"] }, 50, {}, { name: "HonkLab" });
    try {
      const row = pane.captureCharFrame().split("\n").find((r) => r.includes("HonkLab/#typing"))!;
      expect(row).toContain(`HonkLab/#typing ${glyphs.prompt} `);
      expect(row.trimEnd()).toEndWith("bob is typing");
      expect(row).not.toContain("/help");
    } finally {
      pane.destroy();
    }
  });

  test("onTyped gets each change you type, and not the input cleared by Enter", async () => {
    const typed: string[] = [];
    const pane = await renderPane({}, 60, { inputFocused: true, onTyped: (text) => void typed.push(text) });
    try {
      await act(async () => pane.mockInput.typeText("hi"));
      await act(async () => pane.mockInput.pressBackspace());
      await act(async () => pane.mockInput.pressEnter());
      expect(typed).toEqual(["h", "hi", "h"]);
    } finally {
      pane.destroy();
    }
  });

  test("onTyped gets the empty input when Down puts a draft away, so your typing notice ends", async () => {
    const typed: string[] = [];
    const pane = await renderPane({}, 60, { inputFocused: true, onTyped: (text) => void typed.push(text) });
    try {
      await act(async () => pane.mockInput.typeText("hi"));
      await act(async () => pane.mockInput.pressArrow("down"));
      expect(typed).toEqual(["h", "hi", ""]);
    } finally {
      pane.destroy();
    }
  });
});

describe("a long line in the input", () => {
  // At width 40, "test/#honk ❯ " and the bar's padding leave 23 cells for the text.
  const words = (count: number) => Array.from({ length: count }, (_, i) => `w${i}`).join(" ");

  /** A focused #honk 40 cells wide. `rows` is the input's rows: the prompt row and the ones under it. */
  async function inputPane(props: Partial<PaneProps> = {}) {
    const pane = await renderPane({ users: nicks("me", "alice", "alan") }, 40, { inputFocused: true, ...props });
    const type = async (text: string) => {
      await act(async () => pane.mockInput.typeText(text));
      await pane.renderOnce();
    };
    const press = async (key: KeyInput, modifiers?: { ctrl?: boolean; meta?: boolean }) => {
      await act(async () => pane.mockInput.pressKey(key, modifiers));
      await pane.renderOnce();
    };
    const screenRows = () => pane.captureCharFrame().split("\n");
    const rows = () => {
      const screen = screenRows();
      const first = screen.findIndex((row) => row.includes(`test/#honk ${glyphs.prompt}`));
      const after = screen.slice(first + 1);
      // The rows of the text under the prompt start at its column; the bar's padding row is empty.
      const under = after.slice(0, Math.max(0, after.findIndex((row) => row.trim() === "")));
      return [screen[first]!.split(glyphs.prompt).at(-1)!.trim(), ...under.map((row) => row.trim())];
    };
    return { ...pane, type, press, rows, screenRows };
  }

  test("it wraps onto more rows under the text, and Enter sends it as one line", async () => {
    const sent: string[] = [];
    const pane = await inputPane({ onSubmit: (text) => void sent.push(text) });
    try {
      await pane.type(words(12));
      expect(pane.rows()).toEqual(["w0 w1 w2 w3 w4 w5 w6 w7", "w8 w9 w10 w11"]);
      // The second row starts under the first letter of the text, not under the prompt.
      const screen = pane.screenRows();
      const first = screen.findIndex((row) => row.includes("w0"));
      expect(screen[first + 1]!.indexOf("w8")).toBe(screen[first]!.indexOf("w0"));
      await pane.press("RETURN");
      expect(sent).toEqual([words(12)]);
      expect(pane.rows()).toEqual(["Message or /help..."]);
    } finally {
      pane.destroy();
    }
  });

  test("it grows up to 5 rows, then scrolls to keep the cursor in view", async () => {
    const pane = await inputPane();
    try {
      await pane.type(words(60));
      const rows = pane.rows();
      expect(rows).toHaveLength(5);
      expect(rows.at(-1)).toEndWith("w59");
      expect(rows[0]).not.toStartWith("w0 ");
    } finally {
      pane.destroy();
    }
  });

  test("Up moves to the row above, and from the first row brings back the last line sent", async () => {
    const pane = await inputPane();
    try {
      await pane.type("earlier");
      await pane.press("RETURN");
      await pane.type(words(12));
      await pane.press("ARROW_UP");
      await pane.type("X");
      // The cursor went up a row, from after "w11" to the same column on the first row.
      expect(pane.rows().join(" ")).toContain("X");
      expect(pane.rows()[0]).toContain("X");
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
      // Down from the line in history gives back what you were typing.
      await pane.press("ARROW_DOWN");
      expect(pane.rows().join(" ").replace("X", "")).toBe(words(12));
    } finally {
      pane.destroy();
    }
  });

  test("Alt+A and Alt+E move on the row, Ctrl+A, Ctrl+E, Home and End in the whole line", async () => {
    const pane = await inputPane();
    try {
      await pane.type(words(12));
      expect(pane.rows()).toEqual(["w0 w1 w2 w3 w4 w5 w6 w7", "w8 w9 w10 w11"]);
      await pane.press("a", { meta: true });
      await pane.type("X");
      expect(pane.rows()[1]).toStartWith("Xw8");
      await pane.press("e", { meta: true });
      await pane.type("Y");
      expect(pane.rows()[1]).toEndWith("w11Y");
      await pane.press("a", { ctrl: true });
      await pane.type("Z");
      expect(pane.rows()[0]).toStartWith("Zw0");
      await pane.press("e", { ctrl: true });
      await pane.type("E");
      expect(pane.rows().at(-1)).toEndWith("w11YE");
      await pane.press("HOME");
      await pane.type("H");
      expect(pane.rows()[0]).toStartWith("HZw0");
      await pane.press("END");
      await pane.type("N");
      expect(pane.rows().at(-1)).toEndWith("w11YEN");
    } finally {
      pane.destroy();
    }
  });

  test("Down puts a draft away: the input clears, and Up brings the draft back before the lines sent", async () => {
    const pane = await inputPane();
    try {
      await pane.type("earlier");
      await pane.press("RETURN");
      await pane.type("half a thought");
      await pane.press("ARROW_DOWN");
      expect(pane.rows()).toEqual(["Message or /help..."]);
      // Down on the empty input does nothing.
      await pane.press("ARROW_DOWN");
      expect(pane.rows()).toEqual(["Message or /help..."]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["half a thought"]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
    } finally {
      pane.destroy();
    }
  });

  test("a line from history, once edited, is a draft: Down puts it away too", async () => {
    const pane = await inputPane();
    try {
      await pane.type("earlier");
      await pane.press("RETURN");
      await pane.press("ARROW_UP");
      await pane.type(" and more");
      await pane.press("ARROW_DOWN");
      expect(pane.rows()).toEqual(["Message or /help..."]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier and more"]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
    } finally {
      pane.destroy();
    }
  });

  test("Down leaves a draft with a password in the input, since the history never keeps one", async () => {
    const pane = await inputPane();
    try {
      await pane.type("earlier");
      await pane.press("RETURN");
      await pane.type("/oper admin hunter2");
      await pane.press("ARROW_DOWN");
      expect(pane.rows().join(" ")).toBe("/oper admin hunter2");
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
      await pane.press("ARROW_DOWN");
      expect(pane.rows().join(" ")).toBe("/oper admin hunter2");
    } finally {
      pane.destroy();
    }
  });

  test("putAway (Ctrl+C) on a line from history keeps the history as it is, and keeps what you typed before Up", async () => {
    const handle = createRef<ChatPaneHandle>();
    const pane = await inputPane({ ref: handle });
    try {
      await pane.type("earlier");
      await pane.press("RETURN");
      await pane.type("draft");
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
      await act(async () => void handle.current!.putAway());
      await pane.renderOnce();
      expect(pane.rows()).toEqual(["Message or /help..."]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["draft"]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
    } finally {
      pane.destroy();
    }
  });

  test("putAway (Ctrl+C) clears a draft with a password, and Up never brings it back", async () => {
    const handle = createRef<ChatPaneHandle>();
    const pane = await inputPane({ ref: handle });
    try {
      await pane.type("earlier");
      await pane.press("RETURN");
      await pane.type("/oper admin hunter2");
      let cleared = false;
      await act(async () => void (cleared = handle.current!.putAway()));
      await pane.renderOnce();
      expect(cleared).toBe(true);
      expect(pane.rows()).toEqual(["Message or /help..."]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["earlier"]);
      expect(pane.captureCharFrame()).not.toContain("hunter2");
      // On the empty input there is nothing to put away.
      await pane.press("ARROW_DOWN");
      await act(async () => void (cleared = handle.current!.putAway()));
      expect(cleared).toBe(false);
    } finally {
      pane.destroy();
    }
  });

  test("Down moves to the row below before it does anything else", async () => {
    const pane = await inputPane();
    try {
      await pane.type(words(12));
      await pane.press("ARROW_UP");
      await pane.press("ARROW_DOWN");
      await pane.type("X");
      expect(pane.rows()[1]).toEndWith("w11X");
    } finally {
      pane.destroy();
    }
  });

  test("a line that needed more than 5 rows shows from its start again once it fits", async () => {
    const pane = await inputPane();
    try {
      // 5 full rows, then "end" alone on a 6th.
      await pane.type(`${words(32)} end`);
      expect(pane.rows()).toHaveLength(5);
      expect(pane.rows().at(-1)).toBe("end");
      for (let i = 0; i < 4; i++) await pane.press("BACKSPACE");
      expect(pane.rows()[0]).toStartWith("w0 ");
      expect(pane.rows().join(" ")).toBe(words(32));
    } finally {
      pane.destroy();
    }
  });

  test("an empty input is one row, also when its placeholder is wider than the room", async () => {
    const pane = await inputPane({ buffer: fullBuffer({ joinOnEnter: true }) });
    try {
      const screen = pane.screenRows();
      const prompt = screen.findIndex((row) => row.includes(`test/#honk ${glyphs.prompt}`));
      // The placeholder is cut at the end of the row, and the bar's empty bottom row follows.
      expect(screen[prompt + 1]!.trim()).toBe("");
    } finally {
      pane.destroy();
    }
  });

  test("in a long line from history, Up and Down move between rows once the cursor has moved", async () => {
    const pane = await inputPane();
    try {
      await pane.type(words(12));
      await pane.press("RETURN");
      await pane.press("ARROW_UP");
      await pane.press("a", { ctrl: true });
      await pane.press("ARROW_DOWN");
      await pane.type("X");
      expect(pane.rows()[1]).toContain("X");
      expect(pane.rows()[0]).toBe("w0 w1 w2 w3 w4 w5 w6 w7");
    } finally {
      pane.destroy();
    }
  });

  test("a long line from history wraps, and Up goes on to the line before it", async () => {
    const pane = await inputPane();
    try {
      for (const line of ["short", words(12)]) {
        await pane.type(line);
        await pane.press("RETURN");
      }
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["w0 w1 w2 w3 w4 w5 w6 w7", "w8 w9 w10 w11"]);
      await pane.press("ARROW_UP");
      expect(pane.rows()).toEqual(["short"]);
    } finally {
      pane.destroy();
    }
  });

  test("the Tab list sits above all the rows of the input, under the word on its row", async () => {
    const pane = await inputPane();
    try {
      await pane.type(`${words(9)} al`);
      expect(pane.rows()).toEqual(["w0 w1 w2 w3 w4 w5 w6 w7", "w8 al"]);
      await pane.press("TAB");
      const screen = pane.screenRows();
      const first = screen.findIndex((row) => row.includes("w0"));
      const top = screen.findIndex((row) => row.includes("╭"));
      const bottom = screen.findIndex((row) => row.includes("╰"));
      // Right above the first row of text, over the bar's empty top row.
      expect(bottom).toBe(first - 1);
      expect(screen[top + 1]).toContain(`${glyphs.selectedRow} alan`);
      // Its left edge is under the word, which is on the second row.
      expect(screen[top]!.indexOf("╭")).toBe(screen[first + 1]!.indexOf("alan"));
    } finally {
      pane.destroy();
    }
  });

  test("the command hint follows a line that wraps, on the cursor's row", async () => {
    const pane = await inputPane();
    try {
      // "alexanderthegreat" does not fit on the first row, so it and the hint go to the second.
      await pane.type("/invite alexanderthegreat ");
      expect(pane.rows()).toEqual(["/invite", "alexanderthegreat [#ch…"]);
    } finally {
      pane.destroy();
    }
  });
});

describe("each buffer keeps its own unsent text", () => {
  /** A focused pane in `name`, with `type`, `press`, `show`, and `input` for what a buffer's input shows. */
  async function draftPane(props: Partial<PaneProps> = {}, name = "#honk") {
    const pane = await statefulPane({ name }, { inputFocused: true, ...props }, 24);
    const type = async (text: string) => {
      await act(async () => pane.mockInput.typeText(text));
      await pane.screen();
    };
    const press = async (key: KeyInput) => {
      await act(async () => pane.mockInput.pressKey(key));
      await pane.screen();
    };
    /** Switches the pane to the buffer `name`, as App does, with `server` as the new snapshot has it. */
    const show = async (name: string, server?: ServerState) => {
      await pane.update(server ? { buffer: { name }, server } : { buffer: { name } });
      await pane.screen();
    };
    /** What the input of `name` shows after its prompt: the text, or the empty input's hint. */
    const input = async (name: string) => {
      const row = (await pane.screen()).find((r) => r.includes(`${name} ${glyphs.prompt}`))!;
      return row.split(glyphs.prompt).at(-1)!.trim();
    };
    return { ...pane, type, press, show, input };
  }

  test("a line typed in #honk stays there: #go starts empty, Enter in #go sends nothing, and #honk gets it back", async () => {
    const sent: string[] = [];
    const typed: string[] = [];
    const pane = await draftPane({ onSubmit: (text) => void sent.push(text), onTyped: (text) => void typed.push(text) });
    try {
      await pane.type("half a thought");
      await pane.show("#go");
      expect(await pane.input("#go")).toBe("Message or /help...");
      await pane.press("RETURN");
      expect(sent).toEqual([]);
      await pane.type("for go");
      typed.length = 0;
      await pane.show("#honk");
      expect(await pane.input("#honk")).toBe("half a thought");
      // Text that comes back is not typing: no typing notice goes out for it.
      expect(typed).toEqual([]);
      await pane.press("RETURN");
      expect(sent).toEqual(["half a thought"]);
      await pane.show("#go");
      expect(await pane.input("#go")).toBe("for go");
    } finally {
      pane.destroy();
    }
  });

  test("the cursor comes back where it was", async () => {
    const pane = await draftPane();
    try {
      await pane.type("abcd");
      await pane.press("ARROW_LEFT");
      await pane.press("ARROW_LEFT");
      await pane.show("#go");
      await pane.show("#honk");
      await pane.type("X");
      expect(await pane.input("#honk")).toBe("abXcd");
    } finally {
      pane.destroy();
    }
  });

  test("on a line from the history, the buffer keeps the text you had before Up", async () => {
    const pane = await draftPane();
    try {
      await pane.type("earlier");
      await pane.press("RETURN");
      await pane.type("my draft");
      await pane.press("ARROW_UP");
      expect(await pane.input("#honk")).toBe("earlier");
      await pane.show("#go");
      await pane.show("#honk");
      expect(await pane.input("#honk")).toBe("my draft");
      await pane.press("ARROW_UP");
      expect(await pane.input("#honk")).toBe("earlier");
    } finally {
      pane.destroy();
    }
  });

  test("the text comes back after the pane unmounts and mounts again, as around the settings", async () => {
    const pane = await draftPane({ drafts: new Drafts() });
    try {
      await pane.type("still here");
      await pane.update({ shown: false });
      await pane.update({ shown: true });
      expect(await pane.input("#honk")).toBe("still here");
    } finally {
      pane.destroy();
    }
  });

  test("a buffer renamed while you type keeps the text: a DM whose nick changes, or only its case", async () => {
    const pane = await draftPane({ server: testServer("test", [buffer("bob")]) }, "bob");
    try {
      await pane.type("hey, about the deploy");
      await pane.show("Bob", testServer("test", [buffer("Bob")]));
      expect(await pane.input("Bob")).toBe("hey, about the deploy");
      await pane.show("bobby", testServer("test", [buffer("bobby")]));
      expect(await pane.input("bobby")).toBe("hey, about the deploy");
    } finally {
      pane.destroy();
    }
  });

  test("a buffer closed while you type does not hand its text to the server's buffer", async () => {
    const pane = await draftPane({ server: testServer("test", [buffer("#honk"), buffer(STATUS_BUFFER)]) });
    try {
      await pane.type("unsent");
      await pane.show(STATUS_BUFFER, testServer("test", [buffer(STATUS_BUFFER)]));
      expect(await pane.input(STATUS_BUFFER)).toBe("Message or /help...");
    } finally {
      pane.destroy();
    }
  });
});
