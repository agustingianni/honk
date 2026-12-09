/**
 * A Buffer's key, such as "#rust", must not reach the wire, the Log or the screen,
 * where its name, "#Rust", belongs (#761). The types refuse it: the probes below
 * only compile because each one is a type error.
 */
import { expect, test } from "bun:test";
import { at, buffer, key, server } from "../testFixtures.ts";
import type { BufferName } from "../types.ts";
import { nameOfKey } from "./buffers.ts";
import type { Outbox } from "./outbox.ts";
import { formatMessage } from "./protocol/message.ts";
import type { Typing } from "./typing.ts";
import type { LogBuffer } from "../log/log.ts";

test("a key does not compile where a name goes out", () => {
  const active = at("alpha", "#Rust");
  // @ts-expect-error A line takes the name: "PRIVMSG #rust" is not what you typed.
  expect(() => formatMessage("PRIVMSG", [active.buffer, "hi"])).not.toThrow();
  // @ts-expect-error Typing compares targets as exact strings.
  const sentMessage: Parameters<Typing["sentMessage"]>[1] = active.buffer;
  // @ts-expect-error The Outbox sends to its target.
  const send: Parameters<Outbox["send"]>[2] = active.buffer;
  // @ts-expect-error The Log keeps the name you see.
  const logged: LogBuffer = { name: active.buffer, kind: "channel" };
  // A plain string, such as a name from the server, still passes.
  const name: BufferName = "#Rust";
  expect([sentMessage, send, logged.name, name]).toEqual(["#rust", "#rust", "#rust", "#Rust"]);
});

test("nameOfKey gives the Buffer's name, or the key when no Buffer has it", () => {
  const s = server("alpha", [buffer("#Rust")]);
  expect(nameOfKey(s, key("#rust"))).toBe("#Rust");
  expect(nameOfKey(s, key("#go"))).toBe("#go");
  expect(nameOfKey(undefined, key("#rust"))).toBe("#rust");
});
