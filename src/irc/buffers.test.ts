import { describe, expect, test } from "bun:test";
import { buffer as testBuffer, server as testServer } from "../testFixtures.ts";
import {
  addBuffer,
  bufferKey,
  createBuffer,
  channelPower,
  makeMessage,
  MAX_MESSAGES,
  mergeBuffers,
  placeLine,
  placeOwnLine,
  powerOver,
  rankSymbol,
  removeBuffer,
  renameBuffer,
} from "./buffers.ts";
import { STATUS_BUFFER } from "./names.ts";
import { checkReplay } from "./replay.ts";
import type { ChatMessage, ServerState } from "../types.ts";

function server(...names: string[]): ServerState {
  const s = testServer("lab");
  for (const name of [STATUS_BUFFER, ...names]) addBuffer(s, testBuffer(name));
  return s;
}

function line(id: string, t: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, kind: "message", text: id, timestamp: t, timeFromServer: false, ...extra };
}

describe("the Buffer list", () => {
  test("keeps *status first, then channels, then DMs, each by name", () => {
    expect(server("bob", "#rust", "alice", "#bun").bufferOrder).toEqual([STATUS_BUFFER, "#bun", "#rust", "alice", "bob"]);
  });

  test("finds a Buffer whatever the case of its name", () => {
    const s = server("#Rust");
    expect(bufferKey(s, "#rust")).toBe("#Rust");
    expect(bufferKey(s, "#go")).toBe("#go");
    // rfc1459: "[" and "{" are the same letter in two cases.
    expect(bufferKey(server("goose[m]"), "GOOSE{M}")).toBe("goose[m]");
  });

  test("renames a DM, and keeps its order", () => {
    const s = server("#rust", "alice");
    expect(renameBuffer(s, "ALICE", "zed")).toBe("alice");
    expect(s.buffers["zed"]?.name).toBe("zed");
    expect(s.bufferOrder).toEqual([STATUS_BUFFER, "#rust", "zed"]);
  });

  test("does not rename onto an open Buffer, or *status", () => {
    const s = server("alice", "bob");
    expect(renameBuffer(s, "alice", "bob")).toBeUndefined();
    expect(renameBuffer(s, "alice", "*Status")).toBeUndefined();
    expect(renameBuffer(s, STATUS_BUFFER, "x")).toBeUndefined();
    expect(Object.keys(s.buffers).sort()).toEqual([STATUS_BUFFER, "alice", "bob"].sort());
  });

  test("merges two DMs in time order and adds their unread counts", () => {
    const s = server("alice", "alice_");
    s.buffers["alice"] = { ...s.buffers["alice"]!, messages: [line("a1", 1), line("a3", 3)], unread: 1 };
    s.buffers["alice_"] = { ...s.buffers["alice_"]!, messages: [line("b2", 2)], unread: 2, hasMention: true };
    expect(mergeBuffers(s, "alice", "alice_")).toEqual({ from: "alice", into: "alice_" });
    const into = s.buffers["alice_"]!;
    expect(into.messages.map((m) => m.id)).toEqual(["a1", "b2", "a3"]);
    expect([into.unread, into.hasMention]).toEqual([3, true]);
    expect(s.buffers["alice"]).toBeUndefined();
    expect(s.bufferOrder).toEqual([STATUS_BUFFER, "alice_"]);
  });

  test("closes a Buffer, but never *status", () => {
    const s = server("#rust");
    expect(removeBuffer(s, "#RUST")).toBe("#rust");
    expect(removeBuffer(s, "#rust")).toBeUndefined();
    expect(removeBuffer(s, STATUS_BUFFER)).toBeUndefined();
    expect(s.bufferOrder).toEqual([STATUS_BUFFER]);
  });
});

describe("placeLine and the msgid check", () => {
  const live = (id: string, t: number, msgid: string) => line(id, t, { msgid, timeFromServer: true });
  /** A Buffer fed the way pushMessage feeds it: check, then place. */
  function feed(lines: ChatMessage[]) {
    let buf = createBuffer("#rust", "channel");
    const verdicts: string[] = [];
    for (const l of lines) {
      const v = checkReplay(buf.messages, l);
      verdicts.push(v.type);
      if (v.type === "new") buf = { ...buf, ...placeLine(buf, l) };
    }
    return { buf, verdicts };
  }

  test("a msgid the full Buffer keeps is a Replay, and a trimmed one is new again", () => {
    const full = Array.from({ length: MAX_MESSAGES }, (_, i) => live(`l${i}`, i, `m${i}`));
    const { buf, verdicts } = feed([
      ...full,
      live("again", 1000, "m250"), // kept: Replay
      live("next", 1001, "m-next"), // new: trims m0
      live("old", 1002, "m0"), // m0 is gone from memory: new
      live("dup", 1003, "m-next"), // the line before last: Replay
    ]);
    expect(verdicts.slice(MAX_MESSAGES)).toEqual(["replay", "new", "new", "replay"]);
    expect(buf.messages.map((m) => m.msgid).slice(-2)).toEqual(["m-next", "m0"]);
  });

  test("gives the same verdicts as a scan of the kept Lines", () => {
    // Msgids from a small pool, so Lines come back both while kept and after the trim.
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const lines = Array.from({ length: 3 * MAX_MESSAGES }, (_, i) => live(`l${i}`, i, `m${rand(MAX_MESSAGES * 2)}`));
    let kept: ChatMessage[] = [];
    const expected = lines.map((l) => {
      if (kept.some((k) => k.msgid === l.msgid)) return "replay";
      kept = [...kept, l].slice(-MAX_MESSAGES);
      return "new";
    });
    expect(feed(lines).verdicts).toEqual(expected);
  });
});

describe("placeLine", () => {
  test("puts a live line at the end, and a History line in time order", () => {
    const buf = { ...createBuffer("#rust", "channel"), messages: [line("a", 1), line("c", 3)] };
    expect(placeLine(buf, line("z", 0)).messages.map((m) => m.id)).toEqual(["a", "c", "z"]);
    expect(placeLine(buf, line("b", 2, { isHistory: true })).messages.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  test("puts a /history line before the line it was asked before", () => {
    const buf = { ...createBuffer("#rust", "channel"), messages: [line("a", 1), line("c", 3)] };
    const placed = placeLine(buf, line("b", 5, { isHistory: true }), "c");
    expect(placed.messages.map((m) => m.id)).toEqual(["a", "b", "c"]);
  });

  test("drops the oldest live line past the limit, but grows the limit for History", () => {
    const full = Array.from({ length: MAX_MESSAGES }, (_, i) => line(`m${i}`, 10 + i));
    const buf = { ...createBuffer("#rust", "channel"), messages: full };
    const live = placeLine(buf, line("new", 10_000));
    expect([live.messages.length, live.messages[0]!.id, live.messageLimit]).toEqual([MAX_MESSAGES, "m1", MAX_MESSAGES]);
    const old = placeLine(buf, line("old", 0, { isHistory: true }));
    expect([old.messages.length, old.messages[0]!.id, old.messageLimit]).toEqual([MAX_MESSAGES + 1, "old", MAX_MESSAGES + 1]);
  });
});

describe("placeOwnLine", () => {
  test("moves your lines past other lines, never past each other", () => {
    // The example in placeOwnLine's comment: the echoes of "one" and "two" say t+5.
    const messages = [
      line("hi", 0, { isSelf: true }),
      line("one", 5, { isSelf: true, timeFromServer: true }),
      line("two", 5, { isSelf: true, timeFromServer: true }),
      line("between", 3),
    ];
    expect(placeOwnLine(messages, "two")).toBe(true);
    expect(messages.map((m) => m.id)).toEqual(["hi", "between", "one", "two"]);
  });

  test("leaves a line that is already in order", () => {
    const messages = [line("a", 1), line("me", 2, { isSelf: true })];
    expect(placeOwnLine(messages, "me")).toBe(false);
  });
});

describe("makeMessage", () => {
  test("gives a Line from the server the time and msgid of its tags", () => {
    const time = Date.parse("2026-11-26T22:00:00Z");
    const m = makeMessage("message", "hi", { from: "alice", tags: { time, timeFromServer: true, msgid: "m1" } });
    expect(m).toMatchObject({ from: "alice", timestamp: time, timeFromServer: true, msgid: "m1" });
    expect(m).not.toHaveProperty("tags");
    // A broken server clock: the time it came, and the server's aside (#230).
    const far = Date.parse("2099-01-01T00:00:00Z");
    const ahead = makeMessage("message", "hi", { tags: { time, timeFromServer: false, serverTime: far } });
    expect([ahead.timestamp, ahead.timeFromServer, ahead.serverTime]).toEqual([time, false, far]);
  });
});

describe("channelPower and rankSymbol", () => {
  const owners = { modeSyntax: { prefix: "(qaohv)~&@%+", chanmodes: "" } };
  const inRust = (prefix: string, extra: Partial<ServerState> = {}) =>
    testServer("lab", [testBuffer("#rust", { users: [{ prefix, nick: "Goose" }, { prefix: "@", nick: "alice" }] })], extra);

  test("is op for @ and the ranks above it, halfop for %, nothing for + or no rank", () => {
    expect(channelPower(inRust("@"), "#rust")).toBe("op");
    expect(channelPower(inRust("~", owners), "#rust")).toBe("op");
    expect(channelPower(inRust("%", owners), "#rust")).toBe("halfop");
    expect(channelPower(inRust("+"), "#rust")).toBeUndefined();
    expect(channelPower(inRust(""), "#rust")).toBeUndefined();
  });

  test("finds your nick in any case, and is nothing outside a channel", () => {
    expect(channelPower(inRust("@"), "#RUST")).toBe("op");
    expect(channelPower(inRust("@"), "#go")).toBeUndefined();
  });

  test("powerOver: none over a higher rank, and a halfop none over another halfop", () => {
    const over = (mine: string, hers: string) => {
      const users = [{ prefix: mine, nick: "goose" }, { prefix: hers, nick: "alice" }];
      return powerOver(testServer("lab", [testBuffer("#rust", { users })], owners), "#rust", "ALICE");
    };
    expect(over("@", "")).toBe("op");
    expect(over("@", "@")).toBe("op");
    expect(over("@", "~")).toBeUndefined();
    expect(over("~", "@")).toBe("op");
    expect(over("%", "+")).toBe("halfop");
    expect(over("%", "%")).toBeUndefined();
    expect(over("+", "")).toBeUndefined();
  });

  test("rankSymbol reads the server's PREFIX", () => {
    expect(rankSymbol(inRust(""), "o")).toBe("@");
    expect(rankSymbol(inRust(""), "h")).toBeUndefined();
    expect(rankSymbol(inRust("", owners), "h")).toBe("%");
  });
});
