import { describe, expect, test } from "bun:test";
import {
  addBuffer,
  bufferKey,
  createBuffer,
  MAX_MESSAGES,
  mergeBuffers,
  placeLine,
  placeOwnLine,
  removeBuffer,
  renameBuffer,
  type Same,
} from "./buffers.ts";
import { STATUS_BUFFER } from "./names.ts";
import type { ChatMessage, ServerState } from "../types.ts";

const same: Same = (a, b) => a.toLowerCase() === b.toLowerCase();

function server(...names: string[]): ServerState {
  const s = { buffers: {}, bufferOrder: [] } as unknown as ServerState;
  addBuffer(s, createBuffer(STATUS_BUFFER, "status"));
  for (const name of names) addBuffer(s, createBuffer(name, name.startsWith("#") ? "channel" : "dm"));
  return s;
}

function line(id: string, t: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return { id, kind: "message", text: id, timestamp: new Date(t), ...extra };
}

describe("the Buffer list", () => {
  test("keeps *status first, then channels, then DMs, each by name", () => {
    expect(server("bob", "#rust", "alice", "#bun").bufferOrder).toEqual([STATUS_BUFFER, "#bun", "#rust", "alice", "bob"]);
  });

  test("finds a Buffer whatever the case of its name", () => {
    const s = server("#Rust");
    expect(bufferKey(s, "#rust", same)).toBe("#Rust");
    expect(bufferKey(s, "#go", same)).toBe("#go");
  });

  test("renames a DM, and keeps its order", () => {
    const s = server("#rust", "alice");
    expect(renameBuffer(s, "ALICE", "zed", same)).toBe("alice");
    expect(s.buffers["zed"]?.name).toBe("zed");
    expect(s.bufferOrder).toEqual([STATUS_BUFFER, "#rust", "zed"]);
  });

  test("does not rename onto an open Buffer, or *status", () => {
    const s = server("alice", "bob");
    expect(renameBuffer(s, "alice", "bob", same)).toBeUndefined();
    expect(renameBuffer(s, "alice", "*Status", same)).toBeUndefined();
    expect(renameBuffer(s, STATUS_BUFFER, "x", same)).toBeUndefined();
    expect(Object.keys(s.buffers).sort()).toEqual([STATUS_BUFFER, "alice", "bob"].sort());
  });

  test("merges two DMs in time order and adds their unread counts", () => {
    const s = server("alice", "alice_");
    s.buffers["alice"] = { ...s.buffers["alice"]!, messages: [line("a1", 1), line("a3", 3)], unread: 1 };
    s.buffers["alice_"] = { ...s.buffers["alice_"]!, messages: [line("b2", 2)], unread: 2, hasMention: true };
    expect(mergeBuffers(s, "alice", "alice_", same)).toEqual({ from: "alice", into: "alice_" });
    const into = s.buffers["alice_"]!;
    expect(into.messages.map((m) => m.id)).toEqual(["a1", "b2", "a3"]);
    expect([into.unread, into.hasMention]).toEqual([3, true]);
    expect(s.buffers["alice"]).toBeUndefined();
    expect(s.bufferOrder).toEqual([STATUS_BUFFER, "alice_"]);
  });

  test("closes a Buffer, but never *status", () => {
    const s = server("#rust");
    expect(removeBuffer(s, "#RUST", same)).toBe("#rust");
    expect(removeBuffer(s, "#rust", same)).toBeUndefined();
    expect(removeBuffer(s, STATUS_BUFFER, same)).toBeUndefined();
    expect(s.bufferOrder).toEqual([STATUS_BUFFER]);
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
