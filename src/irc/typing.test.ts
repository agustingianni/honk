import { expect, test } from "bun:test";
import { fakeClock } from "../fakeClock.ts";
import { buffer as testBuffer, server as testServer } from "../testFixtures.ts";
import { addBuffer } from "./buffers.ts";
import { Typing } from "./typing.ts";

/** Typing over one server in memory, on a fake clock, with the notices it sent. */
function setup(options: { canSend?: boolean } = {}) {
  const clock = fakeClock(1_000_000);
  const server = testServer("lab");
  for (const name of ["#honk", "#rust", "alice"]) addBuffer(server, testBuffer(name));
  const sent: string[] = [];
  const labels: string[] = [];
  const typing = new Typing(
    {
      server: () => server,
      canSend: () => options.canSend ?? true,
      send: (_id, target, state, label) => {
        sent.push(`${target} ${state}`);
        labels.push(label);
      },
      emit: () => {},
    },
    clock,
  );
  const shown = (name: string) => server.buffers[name]?.typing ?? [];
  return { clock, server, sent, labels, typing, shown };
}

test("an active notice shows the nick for 6 seconds", () => {
  const { clock, typing, shown } = setup();
  typing.received("lab", "#honk", "alice", "active");
  expect(shown("#honk")).toEqual(["alice"]);
  clock.advance(5_999);
  expect(shown("#honk")).toEqual(["alice"]);
  clock.advance(1);
  expect(shown("#honk")).toEqual([]);
});

test("a paused notice shows the nick for 30 seconds, and done removes it at once", () => {
  const { clock, typing, shown } = setup();
  typing.received("lab", "#honk", "alice", "paused");
  clock.advance(29_999);
  expect(shown("#honk")).toEqual(["alice"]);
  clock.advance(1);
  expect(shown("#honk")).toEqual([]);
  typing.received("lab", "#honk", "alice", "active");
  typing.received("lab", "#honk", "alice", "done");
  expect(shown("#honk")).toEqual([]);
});

test("a quit removes the nick from every Buffer, in any case", () => {
  const { clock, typing, shown } = setup();
  typing.received("lab", "#honk", "alice", "paused");
  typing.received("lab", "#rust", "alice", "paused");
  typing.received("lab", "#rust", "bob", "paused");
  typing.quit("lab", "ALICE");
  expect(shown("#honk")).toEqual([]);
  expect(shown("#rust")).toEqual(["bob"]);
  // Its timers ended too: nothing is left to fire but bob's.
  expect(clock.active()).toBe(1);
});

test("a done in another case removes the nick", () => {
  const { typing, shown } = setup();
  typing.received("lab", "#honk", "alice", "active");
  typing.received("lab", "#honk", "Alice", "active");
  expect(shown("#honk")).toEqual(["alice"]);
  typing.received("lab", "#honk", "ALICE", "done");
  expect(shown("#honk")).toEqual([]);
});

test("a lost connection removes everyone on that server", () => {
  const { clock, typing, shown } = setup();
  typing.received("lab", "#honk", "alice", "paused");
  typing.received("lab", "alice", "alice", "paused");
  typing.reset("lab");
  expect(shown("#honk")).toEqual([]);
  expect(shown("alice")).toEqual([]);
  expect(clock.active()).toBe(0);
});

test("typing sends active at most once every 3 seconds for each target", () => {
  const { clock, typing, sent } = setup();
  typing.typed("lab", "#honk", "h");
  typing.typed("lab", "#honk", "he");
  typing.typed("lab", "#rust", "x");
  clock.advance(2_999);
  typing.typed("lab", "#honk", "hel");
  expect(sent).toEqual(["#honk active", "#rust active"]);
  clock.advance(1);
  typing.typed("lab", "#honk", "hell");
  expect(sent).toEqual(["#honk active", "#rust active", "#honk active"]);
});

test("a slash command sends nothing", () => {
  const { typing, sent } = setup();
  typing.typed("lab", "#honk", "/join #rust");
  expect(sent).toEqual([]);
});

test("without canSend, typing sends nothing", () => {
  const { typing, sent } = setup({ canSend: false });
  typing.typed("lab", "#honk", "hello");
  expect(sent).toEqual([]);
});

test("clearing the input sends done, 3 seconds after the active at the earliest", () => {
  const { clock, typing, sent } = setup();
  typing.typed("lab", "#honk", "");
  expect(sent).toEqual([]);
  typing.typed("lab", "#honk", "h");
  clock.advance(1_000);
  typing.typed("lab", "#honk", "");
  expect(sent).toEqual(["#honk active"]);
  clock.advance(2_000);
  expect(sent).toEqual(["#honk active", "#honk done"]);
  // Once is enough.
  typing.typed("lab", "#honk", "");
  clock.advance(10_000);
  expect(sent).toEqual(["#honk active", "#honk done"]);
});

test("text typed again before the done went out sends no done", () => {
  const { clock, typing, sent } = setup();
  typing.typed("lab", "#honk", "h");
  typing.typed("lab", "#honk", "");
  clock.advance(1_000);
  typing.typed("lab", "#honk", "x");
  clock.advance(10_000);
  expect(sent).toEqual(["#honk active"]);
});

test("a sent message needs no done", () => {
  const { clock, typing, sent } = setup();
  typing.typed("lab", "#honk", "hi");
  typing.sentMessage("lab", "#honk");
  typing.typed("lab", "#honk", "");
  clock.advance(10_000);
  expect(sent).toEqual(["#honk active"]);
});

test("a lost connection drops a done that waits", () => {
  const { clock, typing, sent } = setup();
  typing.typed("lab", "#honk", "h");
  typing.typed("lab", "#honk", "");
  typing.reset("lab");
  clock.advance(10_000);
  expect(sent).toEqual(["#honk active"]);
});

test("each notice has its own label, and only Typing's labels are its answers", () => {
  const { clock, typing, labels } = setup();
  typing.typed("lab", "#honk", "h");
  clock.advance(3_000);
  typing.typed("lab", "#honk", "he");
  expect(new Set(labels).size).toBe(2);
  expect(typing.answered("lab", labels[0]!, false)).toBe(true);
  // An answer comes once.
  expect(typing.answered("lab", labels[0]!, false)).toBe(false);
  expect(typing.answered("lab", "h7", false)).toBe(false);
  expect(typing.answered("other", labels[1]!, false)).toBe(false);
});

test("after a refusal, honk sends that target nothing until you send it a message", () => {
  const { clock, typing, sent, labels } = setup();
  typing.typed("lab", "alice", "h");
  typing.answered("lab", labels[0]!, true);
  clock.advance(3_000);
  typing.typed("lab", "alice", "he");
  typing.typed("lab", "alice", "");
  clock.advance(3_000);
  typing.typed("lab", "#honk", "x");
  expect(sent).toEqual(["alice active", "#honk active"]);
  typing.sentMessage("lab", "alice");
  typing.typed("lab", "alice", "again");
  expect(sent).toEqual(["alice active", "#honk active", "alice active"]);
});

test("/me counts as typing: it sends a message too (review)", () => {
  const { typing, sent } = setup();
  typing.typed("lab", "#honk", "/me waves");
  typing.typed("lab", "#rust", "/ME waves");
  typing.typed("lab", "alice", "/me");
  expect(sent).toEqual(["#honk active", "#rust active"]);
});
