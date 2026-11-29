import { describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import { act, useState } from "react";
import { TextAttributes, type MousePointerStyle } from "@opentui/core";
import type { BufferState, ChatMessage, Move, ServerState } from "../types.ts";
import { ChatPane, type NickColumnMemory } from "./ChatPane.tsx";
import { joinText, partText, quitText } from "../irc/eventText.ts";
import { dayLabel } from "./dayDivider.ts";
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
    timestamp: noonToday(),
    kind: "message",
    from: "fern",
    text: `line ${i}`,
  };
}

interface Handlers {
  onOpenLink?: (href: string) => void;
  onSelectUser?: (nick: string) => void;
  onJoinChannel?: (channel: string) => void;
}

/**
 * Renders a ChatPane for `buffer` (a #honk channel by default), on a server
 * where your nick is "me". Call `destroy` when done: it unmounts the React
 * tree, which is a state update.
 */
async function renderPane(
  buffer: Partial<BufferState>,
  width = 60,
  handlers: Handlers = {},
  serverFields: Partial<ServerState> = {},
) {
  const full: BufferState = {
    name: "#honk",
    kind: "channel",
    topic: "",
    messages: [],
    users: [],
    unread: 0,
    hasMention: false,
    ...buffer,
  };
  const server: ServerState = {
    id: "test",
    name: "test",
    config: { id: "test", host: "127.0.0.1", nick: "me" },
    status: "connected",
    nick: "me",
    casemapping: "rfc1459",
    tls: false,
    buffers: { [full.name]: full },
    bufferOrder: [full.name],
    ...serverFields,
  };
  const { renderOnce, captureCharFrame, captureSpans, mockMouse, renderer } = await testRender(
    <ChatPane
      server={server}
      buffer={full}
      inputFocused={false}
      paneWidth={width}
      onSubmit={() => {}}
      onPasteLines={() => {}}
      onSelectUser={handlers.onSelectUser ?? (() => {})}
      onJoinChannel={handlers.onJoinChannel ?? (() => {})}
      onOpenLink={handlers.onOpenLink}
    />,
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
    renderer,
    renderOnce,
    captureSpans,
    destroy,
  };
}

/** The cell of the `nth` (from 0) `text` on `screen`, plus `dx` cells. */
function cellOf(screen: string[], text: string, nth = 0, dx = 1) {
  let seen = 0;
  for (let y = 0; y < screen.length; y++) {
    for (let x = screen[y]!.indexOf(text); x !== -1; x = screen[y]!.indexOf(text, x + 1)) {
      if (seen++ === nth) return { x: x + dx, y };
    }
  }
  throw new Error(`"${text}" is not on screen`);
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

test("a day divider goes above the first line of each day, and above the new divider", async () => {
  const today = noonToday();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1, 23, 59);
  const label = (d: Date) => dayLabel(d, today);
  const screen = await renderLines(
    {
      messages: [
        { ...message(0), timestamp: yesterday, text: "late" },
        { ...message(1), text: "early" },
        { ...message(2), text: "later" },
      ],
      unread: 1,
      firstUnreadId: "m1",
    },
    80,
  );
  const rows = dividerRows(screen);
  // The day change ends grouping, so "early" shows its time and nick.
  expect(rows).toEqual([
    `- ${label(yesterday)} -`,
    "23:59 fern │ late",
    `- ${label(today)} -`,
    "- new -",
    "12:00 fern │ early",
    "│ later",
  ]);
});

describe("the offline marker", () => {
  const today = noonToday();
  const at = (minutes: number) => new Date(today.getTime() + minutes * 60_000);
  const lines = [
    { ...message(0), timestamp: at(0), text: "before" },
    { ...message(1), from: "rue", timestamp: at(30), text: "after" },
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
  let setMessages: (messages: ChatMessage[]) => void = () => {};
  const short = { ...message(0), from: "al", text: "hello 0" };
  const long = { ...message(1), from: "fernando_cuts", text: "hello 1" };
  function Pane() {
    const [messages, set] = useState<ChatMessage[]>([short]);
    setMessages = set;
    const buffer: BufferState = {
      name: "#honk",
      kind: "channel",
      topic: "",
      messages,
      users: [],
      unread: 0,
      hasMention: false,
    };
    return (
      <ChatPane
        server={undefined}
        buffer={buffer}
        inputFocused={false}
        paneWidth={60}
        onSubmit={() => {}}
        onPasteLines={() => {}}
        onSelectUser={() => {}}
        onJoinChannel={() => {}}
      />
    );
  }
  const { renderOnce, captureCharFrame, renderer } = await testRender(<Pane />, { width: 60, height: 12 });
  const screen = async () => {
    await act(async () => {
      await renderOnce();
    });
    return captureCharFrame().split("\n");
  };
  try {
    expect(labelsOf(await screen())).toEqual([" 12:00       al │"]);
    await act(async () => setMessages([short, long]));
    expect(labelsOf(await screen())).toEqual([" 12:00            al │", " 12:00 fernando_cuts │"]);
    // The long nick's line leaves the buffer; the lines do not move.
    await act(async () => setMessages([short]));
    expect(labelsOf(await screen())).toEqual([" 12:00            al │"]);
  } finally {
    act(() => renderer.destroy());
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
    let setMessages: (messages: ChatMessage[]) => void = () => {};
    let setShown: (shown: boolean) => void = () => {};
    let setName: (name: string) => void = () => {};
    let setMax: (max: number) => void = () => {};
    const memory: NickColumnMemory = { current: null };
    function Pane() {
      const [messages, set] = useState<ChatMessage[]>([short, long]);
      const [shown, show] = useState(true);
      const [name, rename] = useState("#honk");
      const [max, changeMax] = useState(16);
      setMax = changeMax;
      setMessages = set;
      setShown = show;
      setName = rename;
      const buffer: BufferState = {
        name,
        kind: "channel",
        topic: "",
        messages,
        users: [],
        unread: 0,
        hasMention: false,
      };
      if (!shown) return null;
      return (
        <ChatPane
          server={undefined}
          buffer={buffer}
          inputFocused={false}
          paneWidth={60}
          onSubmit={() => {}}
          onPasteLines={() => {}}
          onSelectUser={() => {}}
          onJoinChannel={() => {}}
          nickColumnMax={max}
          nickColumnMemory={memory}
        />
      );
    }
    const { renderOnce, captureCharFrame, renderer } = await testRender(<Pane />, { width: 60, height: 12 });
    const screen = async () => {
      await act(async () => {
        await renderOnce();
      });
      return labelsOf(captureCharFrame().split("\n"));
    };
    const remount = async () => {
      await act(async () => setShown(false));
      await screen();
      await act(async () => setShown(true));
    };
    return {
      screen,
      remount,
      setMessages: (messages: ChatMessage[]) => act(async () => setMessages(messages)),
      setName: (name: string) => act(async () => setName(name)),
      setMax: (max: number) => act(async () => setMax(max)),
      destroy: () => act(() => renderer.destroy()),
    };
  }

  test("the same buffer keeps its width", async () => {
    const pane = await remountablePane();
    try {
      expect(await pane.screen()).toEqual([" 12:00            al │", " 12:00 fernando_cuts │"]);
      // The long nick's line leaves the buffer, then a Context view opens and closes.
      await pane.setMessages([short]);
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
      await pane.setMessages([short]);
      await pane.remount();
      await pane.setName("#other");
      expect(await pane.screen()).toEqual([" 12:00       al │"]);
    } finally {
      await pane.destroy();
    }
  });

  test("a smaller nickColumnMax limits the width it keeps", async () => {
    const pane = await remountablePane();
    try {
      expect(await pane.screen()).toEqual([" 12:00            al │", " 12:00 fernando_cuts │"]);
      await pane.setMessages([short]);
      // The config changes while a Context view is open.
      await pane.setMax(10);
      await pane.remount();
      expect(await pane.screen()).toEqual([" 12:00         al │"]);
    } finally {
      await pane.destroy();
    }
  });
});

describe("timestamps", () => {
  // Noon, in each format. A grouped line shows a blank time as wide as the time.
  for (const [format, time] of [
    ["HH:mm", "12:00 "],
    ["HH:mm:ss", "12:00:00 "],
    ["h:mm a", "12:00 PM "],
    ["none", ""],
  ] as const) {
    test(`${format}: grouped lines line up with the line above`, async () => {
      applyTimeFormat(format);
      try {
        const screen = await renderLines({ messages: [message(0), message(1)] });
        const labels = screen
          .filter((line) => line.includes("line "))
          .map((line) => line.slice(0, line.indexOf("│") + 1));
        const blank = " ".repeat(time.length);
        expect(labels).toEqual([` ${time}    fern │`, ` ${blank}         │`]);
      } finally {
        applyTimeFormat(DEFAULT_TIME_FORMAT);
      }
    });
  }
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
    await Bun.sleep(400);
    await act(() => mockMouse.click(body.x, body.y));
    await Bun.sleep(400);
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
    await Bun.sleep(400);
    expect(opened).toEqual([]);
  } finally {
    destroy();
  }
});

test("after the topic changes, a click opens the link it shows now", async () => {
  // OpenTUI reads a link's URL only when it creates it, so a reused link kept the old one.
  const opened: string[] = [];
  let setTopic: (topic: string) => void = () => {};
  function Pane() {
    const [topic, set] = useState("docs: https://evil.example/phish");
    setTopic = set;
    const buffer: BufferState = {
      name: "#honk",
      kind: "channel",
      topic,
      messages: [],
      users: [],
      unread: 0,
      hasMention: false,
    };
    return (
      <ChatPane
        server={undefined}
        buffer={buffer}
        inputFocused={false}
        paneWidth={80}
        onSubmit={() => {}}
        onPasteLines={() => {}}
        onSelectUser={() => {}}
        onJoinChannel={() => {}}
        onOpenLink={(href) => opened.push(href)}
      />
    );
  }
  const { renderOnce, captureCharFrame, mockMouse, renderer } = await testRender(<Pane />, {
    width: 80,
    height: 12,
  });
  try {
    await renderOnce();
    await act(async () => setTopic("docs: https://github.com/agustingianni/honk"));
    await renderOnce();
    const screen = captureCharFrame().split("\n");
    // A few cells into the URL, which starts after "docs: ".
    const y = screen.findIndex((line) => line.includes("docs: "));
    await act(() => mockMouse.click(screen[y]!.indexOf("docs: ") + 9, y));
    await Bun.sleep(400);
    expect(opened).toEqual(["https://github.com/agustingianni/honk"]);
  } finally {
    act(() => renderer.destroy());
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
  const users = ["alice", "bob", "Hello_", "me", "sent"].map((nick) => ({ prefix: "", nick }));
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
      await Bun.sleep(400);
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
      const underlined = (x: number, y: number) => {
        let left = x;
        for (const span of captureSpans().lines[y]!.spans) {
          if (left < span.width) return (span.attributes & TextAttributes.UNDERLINE) !== 0;
          left -= span.width;
        }
        return false;
      };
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
        timestamp: noonDaysAgo(daysAgo),
        ...(text === undefined ? {} : { text }),
      })),
    );

  /** Renders `buffer`, by default with Lines from 2 days ago, yesterday, and today, at the bottom. */
  async function renderDays(buffer: Partial<BufferState>, width = 60) {
    const pane = await renderPane({ topic: "be nice", messages: linesOn([2, 1, 0]), ...buffer }, width);
    /** The text row of the header, under its top padding, with each run of spaces cut to two. */
    const header = () => pane.captureCharFrame().split("\n")[1]!.trim().replace(/ {2,}/g, "  ");
    /** Turns the wheel `notches` times over the feed, 3 rows each. */
    const wheel = async (direction: "up" | "down", notches: number) => {
      for (let i = 0; i < notches; i++) await act(() => pane.mockMouse.scroll(10, 10, direction));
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
      timestamp: noonDaysAgo(2),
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
    const old = linesOn([0]).map((line, i) => ({ ...line, id: `old${i}`, timestamp: lastYear }));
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
});

describe("a run of joins, parts and quits", () => {
  const at = (minute: number) => {
    const date = noonToday();
    date.setMinutes(minute);
    return date;
  };
  const say = (i: number, text: string): ChatMessage => ({ ...message(i), timestamp: at(i), text });
  /** A join, part, or quit Event at minute `i`, as honk makes it live. */
  const event = (i: number, nick: string, move: Move): ChatMessage => ({
    id: `e${i}`,
    timestamp: at(i),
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

  test("loading older Lines that end in Events keeps the run that was at the top in place", async () => {
    // The top is a folded run: x, y, z joined. The older Lines end in two more joins,
    // so after the load the run starts earlier, at v.
    const newer = [
      event(10, "x", "join"),
      event(11, "y", "join"),
      event(12, "z", "join"),
      ...Array.from({ length: 30 }, (_, i) => say(20 + i, `newer ${i}`)),
    ];
    const older = [
      ...Array.from({ length: 30 }, (_, i) => ({ ...say(i, `older ${i}`), id: `o${i}` })),
      event(8, "v", "join"),
      event(9, "w", "join"),
    ];
    let loaded = false;
    let load: () => void = () => {};
    function Pane() {
      const [messages, setMessages] = useState(newer);
      load = () => setMessages([...older, ...newer]);
      const buffer: BufferState = { name: "#honk", kind: "channel", topic: "", messages, users: [], unread: 0, hasMention: false };
      return (
        <ChatPane
          server={undefined}
          buffer={buffer}
          inputFocused={false}
          paneWidth={80}
          onSubmit={() => {}}
          onPasteLines={() => {}}
          onSelectUser={() => {}}
          onJoinChannel={() => {}}
          onLoadOlder={() => {
            if (loaded) return 0;
            loaded = true;
            load();
            return older.length;
          }}
        />
      );
    }
    const { renderOnce, captureCharFrame, mockMouse, renderer } = await testRender(<Pane />, { width: 80, height: 24 });
    try {
      await renderOnce();
      // Up to the load, and no further: a turn of the wheel after it scrolls the older
      // Lines into view. How far one turn goes depends on timing, so the old fixed 15
      // turns failed most runs on their own.
      for (let i = 0; i < 15 && !loaded; i++) await act(() => mockMouse.scroll(10, 10, "up"));
      for (let i = 0; i < 3; i++) await act(() => renderOnce());
      expect(loaded).toBe(true);
      // The first chat row under the header is the run, now with v and w in it.
      const rows = dividerRows(captureCharFrame().split("\n"));
      expect(rows[0]).toBe("12:08 → │ v, w, x, y, z joined");
    } finally {
      act(() => renderer.destroy());
    }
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
