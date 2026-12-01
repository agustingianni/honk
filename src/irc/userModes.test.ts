import { expect, test } from "bun:test";
import { applyUserModes, userModesOf } from "./userModes.ts";

test("a 221 reply gives the mode letters", () => {
  expect(userModesOf("+iwx")).toBe("iwx");
  expect(userModesOf("+")).toBe("");
  expect(userModesOf("")).toBe("");
});

test("+i then -i+w leaves w", () => {
  const afterFirst = applyUserModes("", "+i");
  expect(afterFirst).toBe("i");
  expect(applyUserModes(afterFirst, "-i+w")).toBe("w");
});

test("a mode added twice shows once, and one removed that was not set changes nothing", () => {
  expect(applyUserModes("iw", "+wx")).toBe("iwx");
  expect(applyUserModes("iw", "-x")).toBe("iw");
  expect(applyUserModes("iw", "w")).toBe("iw");
});

test("only letters count, so text from the server can't put anything else in the status bar", () => {
  expect(applyUserModes("", "+i\x1b]52;c;x\x07w")).toBe("icxw");
  expect(applyUserModes("", "+i w")).toBe("iw");
});
