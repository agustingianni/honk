import { afterEach, describe, expect, test } from "bun:test";
import type { ChatMessage } from "../types.ts";
import { logLine } from "./logCopy.ts";
import { applyTimeFormat, DEFAULT_TIME_FORMAT } from "./timeFormat.ts";

const at = new Date(2026, 10, 27, 14, 2, 9).getTime();
const line = (kind: ChatMessage["kind"], text: string, from?: string): ChatMessage => ({
  id: "x", timestamp: at, timeFromServer: false, kind, from, text,
});

afterEach(() => applyTimeFormat(DEFAULT_TIME_FORMAT));

describe("logLine", () => {
  test("each kind of Line gets irssi's prefix", () => {
    expect(logLine(line("message", "0.9.8 is out", "kai"))).toBe("14:02 <kai> 0.9.8 is out");
    expect(logLine(line("action", "waves", "fern"))).toBe("14:02 * fern waves");
    expect(logLine(line("notice", "You are now identified", "NickServ"))).toBe("14:02 -NickServ- You are now identified");
    expect(logLine(line("join", "alice joined #honk"))).toBe("14:02 -!- alice joined #honk");
    expect(logLine(line("part", "bob quit (bye)"))).toBe("14:02 -!- bob quit (bye)");
    expect(logLine(line("system", "ChanServ sets +v dave"))).toBe("14:02 -!- ChanServ sets +v dave");
    expect(logLine(line("error", "Cannot join #secret"))).toBe("14:02 -!- Cannot join #secret");
  });

  test("the time is in the format the screen shows, and none leaves it out", () => {
    applyTimeFormat("HH:mm:ss");
    expect(logLine(line("message", "hi", "kai"))).toBe("14:02:09 <kai> hi");
    applyTimeFormat("h:mm a");
    // Padded as on screen, so " 9:05 AM" lines up with "12:05 PM".
    expect(logLine(line("message", "hi", "kai"))).toBe(" 2:02 PM <kai> hi");
    applyTimeFormat("none");
    expect(logLine(line("message", "hi", "kai"))).toBe("<kai> hi");
  });

  test("formatting codes are left out, as on screen", () => {
    expect(logLine(line("message", "\x02bold\x02 and \x034red\x03", "kai"))).toBe("14:02 <kai> bold and red");
  });

  test("each line of a multiline message says who wrote it", () => {
    expect(logLine(line("message", "first\nsecond", "kai"))).toBe("14:02 <kai> first\n14:02 <kai> second");
  });
});
