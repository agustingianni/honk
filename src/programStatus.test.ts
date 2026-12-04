import { describe, expect, test } from "bun:test";
import type { ProgramStatus } from "@opentui/core";
import { programStatus, startProgramStatus } from "./programStatus.ts";
import { buffer, server } from "./testFixtures.ts";
import type { BufferState, StoreSnapshot } from "./types.ts";

function snapshot(buffers: BufferState[]): StoreSnapshot {
  return { servers: [server("libera", buffers)], active: null, pins: [], update: null, notices: [] };
}

const mention = (name: string) => buffer(name, { hasMention: true, unread: 1 });

describe("programStatus", () => {
  test("is clear when no mention or DM waits, even with unread lines", () => {
    expect(programStatus(snapshot([buffer("#rust", { unread: 9 })]))).toEqual({ state: "clear" });
  });

  test("is blocked while mentions wait, and names the buffers as the sidebar does", () => {
    expect(programStatus(snapshot([mention("#honk")]))).toEqual({
      state: "blocked",
      app: "honk",
      message: "waiting in #honk",
    });
    expect(programStatus(snapshot([mention("#honk"), buffer("#rust"), mention("alice")]))).toEqual({
      state: "blocked",
      app: "honk",
      message: "waiting in #honk, @alice",
    });
  });

  test("names five buffers at most", () => {
    const names = ["#a", "#b", "#c", "#d", "#e", "#f", "#g"];
    const status = programStatus(snapshot(names.map(mention)));
    expect(status).toMatchObject({ message: "waiting in #a, #b, #c, #d, #e and 2 more" });
  });

  test("takes control characters out of a name, and cuts a long one", () => {
    const status = programStatus(snapshot([mention("#a\x1b]0;owned\x07b\r\nc"), mention(`#${"x".repeat(200)}`)]));
    const message = (status as { message: string }).message;
    expect(message).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
    expect(message).toBe(`waiting in #ab c, #${"x".repeat(60)}...`);
  });

  test("cuts a long name by code point, so it never splits an emoji", () => {
    const status = programStatus(snapshot([mention(`#${"x".repeat(59)}\u{1F986}${"y".repeat(10)}`)]));
    expect(status).toMatchObject({ message: `waiting in #${"x".repeat(59)}\u{1F986}...` });
  });

  test("leaves out a name with nothing left after the control characters", () => {
    expect(programStatus(snapshot([mention("\u202e\u202d"), mention("#b")]))).toMatchObject({ message: "waiting in #b" });
    expect(programStatus(snapshot([mention("\u202e")]))).toMatchObject({ message: "a mention or a DM waits" });
  });

  test("names a *status by its server, and adds the server to a name that waits on two", () => {
    const libera = server("libera", [mention("*status"), mention("#honk")], { name: "Libera" });
    const oftc = server("oftc", [mention("#honk")], { name: "OFTC" });
    const snap: StoreSnapshot = { servers: [libera, oftc], active: null, pins: [], update: null, notices: [] };
    expect(programStatus(snap)).toMatchObject({ message: "waiting in Libera, #honk (Libera), #honk (OFTC)" });
  });
});

/** A manager whose snapshot the test sets, and a renderer that records each status. */
function harness(accept = true) {
  let snap = snapshot([]);
  const listeners: (() => void)[] = [];
  const written: ProgramStatus[] = [];
  const manager = {
    getSnapshot: () => snap,
    subscribe: (fn: () => void) => {
      listeners.push(fn);
      return () => {};
    },
  };
  const renderer = {
    on: () => renderer,
    setProgramStatus: (status: ProgramStatus) => {
      written.push(status);
      return accept;
    },
  };
  startProgramStatus(renderer as never, manager);
  const set = (buffers: BufferState[]) => {
    snap = snapshot(buffers);
    for (const fn of listeners) fn();
  };
  return { set, written };
}

describe("startProgramStatus", () => {
  test("writes nothing at start when nothing waits, then only when the status changes", () => {
    const { set, written } = harness();
    expect(written).toEqual([]);
    set([buffer("#rust", { unread: 1 })]);
    expect(written).toEqual([]);
    set([mention("#honk")]);
    set([mention("#honk")]);
    expect(written.map((s) => s.state)).toEqual(["blocked"]);
    set([mention("#honk"), mention("alice")]);
    set([buffer("#honk"), buffer("alice")]);
    expect(written.map((s) => s.state)).toEqual(["blocked", "blocked", "clear"]);
  });

  test("tries again at the next change when OpenTUI could not write", () => {
    const { set, written } = harness(false);
    set([mention("#honk")]);
    set([mention("#honk")]);
    expect(written.map((s) => s.state)).toEqual(["blocked", "blocked"]);
  });
});
