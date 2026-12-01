import { expect, test } from "bun:test";
import { fuzzArgs, fuzzOnce, leaks } from "../dev/terminalFuzz.ts";

/**
 * Remote text never reaches the terminal as a control sequence (SECURITY.md). These run
 * the real honk in a pty; `bun dev/terminalFuzz.ts` runs many more seeds.
 */

test("the leak check finds each kind of leak, and passes honk's own output", () => {
  expect(leaks("a\x1b]52;c;ZQX=\x07b")).toHaveLength(1);
  expect(leaks("\x1b[7777n")).toHaveLength(1);
  expect(leaks("a\x1bcb")).toHaveLength(1);
  expect(leaks("\x1b]9;hi \x1b[31m ZQX\x07")).toHaveLength(1);
  expect(leaks("bell\x07here")).toHaveLength(1);
  expect(leaks("c1\u009bhere")).toHaveLength(1);
  expect(leaks("\x1b[31mhi\x1b[0m\x1b]9;ZQX said hi\x07\x1bP+q4d\x1b\\")).toEqual([]);
});

test("hostile text from a server, in every field honk shows, never reaches the terminal as control", async () => {
  const r = await fuzzOnce(7, "osc99", 80);
  expect(r.leaks).toEqual([]);
  // The run drew hostile text and sent notifications, so it proves something.
  expect(r.shown).toBeGreaterThan(100);
  expect(r.notifications).toBeGreaterThan(0);
}, 60_000);

test("a hostile link or option on the command line is printed without its controls", async () => {
  const r = await fuzzArgs(3, 12);
  expect(r.leaks).toEqual([]);
  expect(r.shown).toBeGreaterThan(0);
}, 60_000);
