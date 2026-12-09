import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

// #178: a paste goes out in draft/multiline batches when the server offers the cap.

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const mine = () => findBuffer(server(), "#honk")?.messages.filter((x) => x.from === "goose" && x.kind === "message") ?? [];
const errors = () => findBuffer(server(), "#honk")?.messages.filter((x) => x.kind === "error").map((x) => x.text) ?? [];
/** What goose sent after joining, without PINGs and PONGs. */
const wire = () =>
  irc.received
    .map((l) => l.raw)
    .filter((raw) => /PRIVMSG|NOTICE|BATCH/.test(raw));

async function start(setup: (irc: FakeIrcd) => void = () => {}): Promise<void> {
  irc = await FakeIrcd.start({ network: "alpha" });
  setup(irc);
  // The next batch of a paste waits for the PONG and then this, not 5 s.
  m = new IrcManager({ protocol: { batchPauseMs: 200 } });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  await m.connectServer("alpha");
  await until(() => Boolean(findBuffer(server(), "#honk")));
  m.setActive("alpha", "#honk");
}

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("a paste goes out as one batch and shows as one Line, which its Echo confirms", async () => {
  await start();
  m.sendLines(["one", "two", "three"]);
  await until(() => mine()[0]?.msgid !== undefined);
  expect(wire()).toEqual([
    expect.stringMatching(/^BATCH \+(\S+) draft\/multiline #honk$/),
    expect.stringMatching(/^@batch=\S+ PRIVMSG #honk one$/),
    expect.stringMatching(/^@batch=\S+ PRIVMSG #honk two$/),
    expect.stringMatching(/^@batch=\S+ PRIVMSG #honk three$/),
    expect.stringMatching(/^BATCH -\S+$/),
  ]);
  const ref = /BATCH \+(\S+)/.exec(wire()[0]!)![1];
  expect(wire().slice(1, 4).every((l) => l.startsWith(`@batch=${ref} `))).toBe(true);
  expect(wire()[4]).toBe(`BATCH -${ref}`);
  expect(mine().map((x) => [x.text, x.delivery])).toEqual([["one\ntwo\nthree", undefined]]);
});

test("a paste over max-lines goes out as several batches, a new one at a line break, each its own Line", async () => {
  await start((irc) => (irc.multiline = { maxBytes: 4096, maxLines: 12 }));
  const lines = Array.from({ length: 12 }, (_, i) => `line ${i}`);
  m.sendLines(lines);
  await until(() => mine()[0]?.msgid !== undefined);
  expect(mine().map((x) => [x.text, x.delivery])).toEqual([[lines.join("\n"), undefined]]);
  expect(wire().filter((l) => l.startsWith("@batch="))).toHaveLength(12);

  m.sendLines([...lines, "one more"]);
  await until(() => mine().length === 3 && mine().every((x) => x.msgid !== undefined));
  expect(mine().slice(1).map((x) => x.text)).toEqual([lines.join("\n"), "one more"]);
  expect(wire().filter((l) => l.startsWith("BATCH +"))).toHaveLength(3);
  expect(errors()).toEqual([]);

});

test("a batch waits for the server to confirm the one before, also from the paste before", async () => {
  // Small batches fit the window together; without the wait, they would go back to back.
  await start((irc) => (irc.multiline = { maxBytes: 4096, maxLines: 3 }));
  m.sendLines(["a1", "a2", "a3"]);
  m.sendLines(["b1", "b2", "b3"]);
  await until(() => mine().length === 2 && mine().every((x) => x.msgid !== undefined));
  const raws = irc.received.map((l) => l.raw);
  const second = raws.findLastIndex((r) => r.startsWith("BATCH +"));
  const firstEnd = raws.findIndex((r) => r.startsWith("BATCH -"));
  // A window marker (PING :honk-w...) between them: the second waited for its PONG.
  expect(raws.slice(firstEnd, second).some((r) => r.startsWith("PING :honk-w"))).toBe(true);
});

test("a paste of more than 100 lines is refused; 100 go out", async () => {
  await start((irc) => (irc.multiline = { maxBytes: 4096, maxLines: 30 }));
  const lines = Array.from({ length: 101 }, (_, i) => `l${i}`);
  m.sendLines(lines);
  await until(() => errors().length > 0);
  expect(errors()).toEqual(["The paste has 101 lines; at most 100 are sent at once. Nothing was sent."]);
  expect(wire()).toEqual([]);

  m.sendLines(lines.slice(0, 100));
  await until(() => mine().length === 4 && mine().every((x) => x.msgid !== undefined));
  expect(mine().map((x) => x.text.split("\n").length)).toEqual([30, 30, 30, 10]);
});

test("a paste over max-bytes goes out as several batches; without max-lines, only max-bytes limits a batch", async () => {
  await start((irc) => (irc.multiline = { maxBytes: 100 }));
  // 20 lines of 4 bytes and 19 "\n": 99 bytes.
  const lines = Array.from({ length: 20 }, (_, i) => `l${String(i).padStart(3, "0")}`);
  m.sendLines(lines);
  await until(() => mine()[0]?.msgid !== undefined);
  expect(mine().map((x) => x.text)).toEqual([lines.join("\n")]);

  // One more line would make 101 bytes: it starts a second batch.
  m.sendLines([...lines, "x"]);
  await until(() => mine().length === 3 && mine().every((x) => x.msgid !== undefined));
  expect(mine().slice(1).map((x) => x.text)).toEqual([lines.join("\n"), "x"]);
  expect(errors()).toEqual([]);
});

test("a long typed line goes out as parts joined with draft/multiline-concat, and shows as one Line", async () => {
  await start();
  const text = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
  m.handleInput(text);
  await until(() => mine()[0]?.msgid !== undefined);
  const lines = wire().filter((l) => l.startsWith("@batch="));
  expect(lines.length).toBeGreaterThan(1);
  expect(lines[0]).not.toContain("draft/multiline-concat");
  expect(lines.slice(1).every((l) => /^@batch=\S+;draft\/multiline-concat PRIVMSG /.test(l))).toBe(true);
  expect(mine().map((x) => [x.text, x.delivery])).toEqual([[text, undefined]]);
});

test("without draft/multiline a paste is one PRIVMSG per line, at most 10 lines, as before", async () => {
  await start((irc) => irc.withheldCaps.add("draft/multiline"));
  m.sendLines(["one", "two"]);
  await until(() => mine().length === 2 && mine().every((x) => x.msgid !== undefined));
  expect(wire()).toEqual(["PRIVMSG #honk one", "PRIVMSG #honk two"]);
  expect(mine().map((x) => x.text)).toEqual(["one", "two"]);

  m.sendLines(Array.from({ length: 11 }, (_, i) => `l${i}`));
  await until(() => errors().length > 0);
  expect(errors()).toEqual(["The paste has 11 lines; at most 10 are sent at once. Nothing was sent."]);
});

test("a cap value without max-bytes sends plain lines, as the spec requires max-bytes", async () => {
  await start((irc) => {
    irc.withheldCaps.add("draft/multiline");
    irc.extraCaps.push("draft/multiline=max-lines=5");
  });
  m.sendLines(["one", "two"]);
  await until(() => mine().length === 2 && mine().every((x) => x.msgid !== undefined));
  expect(wire()).toEqual(["PRIVMSG #honk one", "PRIVMSG #honk two"]);
});

test("a batch the server refuses with FAIL BATCH shows as not sent, and the next one still goes", async () => {
  await start();
  // The server now takes less than it offered at login.
  irc.multiline = { maxBytes: 4096, maxLines: 2 };
  m.sendLines(["one", "two", "three"]);
  await until(() => mine()[0]?.delivery === "failed");
  await irc.synced();
  expect(mine().map((x) => [x.text, x.delivery])).toEqual([["one\ntwo\nthree", "failed"]]);
  m.sendLines(["four", "five"]);
  await until(() => mine()[1]?.msgid !== undefined);
  expect(mine().map((x) => [x.text, x.delivery])).toEqual([
    ["one\ntwo\nthree", "failed"],
    ["four\nfive", undefined],
  ]);
});

test("a line too long for one batch fills the batch and goes on in the next, which starts without concat", async () => {
  await start((irc) => (irc.multiline = { maxBytes: 4096, maxLines: 2 }));
  // About 1700 bytes: 4 parts of one line.
  const long = Array.from({ length: 240 }, (_, i) => `word${i}`).join(" ");
  m.sendLines(["one", long]);
  await until(() => mine().length === 3 && mine().every((x) => x.msgid !== undefined));
  // Each batch is a Line; joined back, they are the paste.
  expect(mine()[0]!.text.startsWith("one\nword0 ")).toBe(true);
  expect(mine().map((x) => x.text).join("")).toBe(`one\n${long}`);
  // The server got 3 batches, each within max-lines, each opening with a plain line.
  const batches = wire().join("\n").split(/^BATCH \+\S+ .*$/m).slice(1);
  expect(batches).toHaveLength(3);
  for (const b of batches) {
    const lines = b.trim().split("\n").filter((l) => l.startsWith("@batch="));
    expect(lines.length).toBeLessThanOrEqual(2);
    expect(lines[0]).not.toContain("draft/multiline-concat");
  }
  expect(errors()).toEqual([]);
});

test("a typed line over max-bytes goes out as several batches, not as plain lines", async () => {
  await start((irc) => (irc.multiline = { maxBytes: 500 }));
  const text = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
  m.handleInput(text);
  await until(() => mine().length === 2 && mine().every((x) => x.msgid !== undefined));
  expect(mine().map((x) => x.text).join("")).toBe(text);
  expect(wire().filter((l) => /^PRIVMSG /.test(l))).toEqual([]);
});

test("text with a line break and no draft/multiline sends no batch", async () => {
  await start((irc) => irc.withheldCaps.add("draft/multiline"));
  m.handleInput("one\ntwo");
  await until(() => errors().length > 0);
  expect(wire()).toEqual([]);
});

test("pasteMessages says how many messages a paste goes out as, or undefined when it would be refused", async () => {
  await start((irc) => (irc.multiline = { maxBytes: 4096, maxLines: 15 }));
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i}`);
  expect(m.pasteMessages(lines(15))).toBe(1);
  expect(m.pasteMessages(lines(40))).toBe(3);
  expect(m.pasteMessages(lines(100))).toBe(7);
  expect(m.pasteMessages(lines(101))).toBeUndefined();
  // It sends nothing.
  expect(wire()).toEqual([]);
});

test("pasteMessages without draft/multiline: one message per line, a long line more; over 10 lines undefined", async () => {
  await start((irc) => irc.withheldCaps.add("draft/multiline"));
  const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(" ");
  expect(m.pasteMessages(["one", "two", "three"])).toBe(3);
  expect(m.pasteMessages(["one", long])).toBe(3);
  expect(m.pasteMessages(Array.from({ length: 11 }, (_, i) => `l${i}`))).toBeUndefined();
});

test("pasteMessages is undefined where sendLines sends nothing: in *status, or while not connected", async () => {
  await start();
  m.setActive("alpha", "*status");
  expect(m.pasteMessages(["one", "two"])).toBeUndefined();
  m.setActive("alpha", "#honk");
  expect(m.pasteMessages(["one", "two"])).toBe(1);
  m.disconnectAll();
  await until(() => server().status !== "connected");
  expect(m.pasteMessages(["one", "two"])).toBeUndefined();
});

test("pasteMessages counts a line that ends in spaces as sendText cuts it", async () => {
  await start((irc) => irc.withheldCaps.add("draft/multiline"));
  // The spaces past the room would be a message of their own; sendText drops them.
  const spaced = "a".repeat(300) + " ".repeat(400);
  expect(m.pasteMessages(["one", spaced])).toBe(2);
});

test("pasteMessages in the demo: one message per line, as it sends them, over 10 lines undefined", () => {
  const demo = new IrcManager();
  try {
    demo.startDemo();
    expect(demo.pasteMessages(["one", "two", "three"])).toBe(3);
    expect(demo.pasteMessages(Array.from({ length: 11 }, (_, i) => `l${i}`))).toBeUndefined();
  } finally {
    demo.disconnectAll();
  }
});
