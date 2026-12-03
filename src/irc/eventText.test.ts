import { describe, expect, test } from "bun:test";
import { killText, kickText, partText, quitText, selfKickText, serverTime, topicText, wallopsText } from "./eventText.ts";

/** "2026-12-01 11:00" for a UTC time, in the time zone the tests run in. */
function local(utcMs: number): string {
  const d = new Date(utcMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

describe("serverTime: the time in a WHOWAS 312 (#365)", () => {
  test("a time with no zone keeps the server's numbers, and says so", () => {
    expect(serverTime("Tue Dec 1 17:10:19 2026")).toBe("2026-12-01 17:10, server time"); // Solanum
    expect(serverTime("Tue Dec  1 17:10:30 2026")).toBe("2026-12-01 17:10, server time"); // IRCnet: two spaces
    expect(serverTime("Tue 01 Dec 2026 17:10:48")).toBe("2026-12-01 17:10, server time"); // InspIRCd
    expect(serverTime("Sat Dec 12 09:05:00 2026")).toBe("2026-12-12 09:05, server time");
  });

  test("a time with a zone shows in your time zone", () => {
    // fakeircd, an HTTP date
    expect(serverTime("Mon, 01 Dec 2026 10:00:00 GMT")).toBe(local(Date.UTC(2026, 11, 1, 10, 0)));
    expect(serverTime("Tue Dec 1 17:10:19 2026 UTC")).toBe(local(Date.UTC(2026, 11, 1, 17, 10)));
    // +0130 is 1 hour 30 minutes ahead of UTC: 12:00 there is 10:30 UTC.
    expect(serverTime("Tue 01 Dec 2026 12:00:00 +0130")).toBe(local(Date.UTC(2026, 11, 1, 10, 30)));
    expect(serverTime("Tue 01 Dec 2026 12:00:00 -0500")).toBe(local(Date.UTC(2026, 11, 1, 17, 0)));
  });

  test("a date that does not exist, or a format honk does not know, gives undefined", () => {
    expect(serverTime("Tue Dek 1 17:10:19 2026")).toBeUndefined(); // bad month
    expect(serverTime("Tue Dec 1 24:10:19 2026")).toBeUndefined(); // bad hour
    expect(serverTime("Tue Feb 30 10:00:00 2026")).toBeUndefined(); // no such day
    expect(serverTime("Tue 01 Dec 2026 12:00:00 +1500")).toBeUndefined(); // no such zone
    expect(serverTime("2026-12-01T17:10:19Z")).toBeUndefined(); // unknown format
    expect(serverTime("Example network")).toBeUndefined();
    expect(serverTime("")).toBeUndefined();
  });
});

test("a server's text in an Event stays on one line: the chat shows a \"\\n\" as a new row", () => {
  // An IRC line can't hold a "\n", but a reason honk joins from several could.
  expect(kickText("eve", "op", "spam\nand more\r\nbye")).toBe("eve was kicked by op (spam and more bye)");
  expect(selfKickText("op", "#honk", "a\nb")).toBe("op kicked you from #honk (a b)");
  expect(quitText("mal", "gone\n  /trust 00:11")).toBe("mal quit (gone   /trust 00:11)");
  expect(partText("ann", "#honk", "x\ny")).toBe("ann left #honk (x y)");
  expect(killText("oper", "spam\nbye")).toBe("You were killed by oper: spam bye");
  expect(wallopsText("oper", "one\ntwo")).toBe("Wallops from oper: one two");
  expect(topicText("kai", "one\ntwo")).toBe("kai changed the topic to: one two");
});
