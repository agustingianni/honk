import { expect, test } from "bun:test";
import { unixDate } from "./eventText.ts";
import { modeListAsked, modeListLetter, modeListLines, modeListReply, parseModeListEntry } from "./modeLists.ts";
import { Isupport } from "./protocol/isupport.ts";

/** An Isupport with these 005 tokens. */
function isupport(...tokens: string[]): Isupport {
  const i = new Isupport();
  i.apply(["goose", ...tokens, "are supported by this server"]);
  return i;
}

test("the letters come from CHANMODES type A, EXCEPTS and INVEX", () => {
  // No 005: the RFC's "beI".
  const rfc = new Isupport();
  expect((["bans", "excepts", "invex", "quiets"] as const).map((k) => modeListLetter(k, rfc))).toEqual(["b", "e", "I", undefined]);
  // Solanum.
  const solanum = isupport("CHANMODES=eIbq,k,flj,CFLMPQScgimnprstuz", "EXCEPTS", "INVEX");
  expect(modeListLetter("quiets", solanum)).toBe("q");
  // Other letters, and a server with bans only.
  expect(modeListLetter("excepts", isupport("CHANMODES=bXY,k,l,mnt", "EXCEPTS=X"))).toBe("X");
  expect(modeListLetter("excepts", isupport("CHANMODES=b,k,l,mnt"))).toBeUndefined();
});

test("a MODE asks for a list with one list letter and no mask", () => {
  const rfc = new Isupport();
  expect(modeListAsked(["b"], rfc)).toBe("bans");
  expect(modeListAsked(["+I"], rfc)).toBe("invex");
  expect(modeListAsked(["+b", "*!*@spam"], rfc)).toBeUndefined();
  expect(modeListAsked(["-b"], rfc)).toBeUndefined();
  expect(modeListAsked(["+m"], rfc)).toBeUndefined();
  expect(modeListAsked(["+q"], rfc)).toBeUndefined();
});

test("each numeric names its list, and whether it ends it", () => {
  expect(modeListReply("367")).toEqual({ kind: "bans", end: false });
  expect(modeListReply("349")).toEqual({ kind: "excepts", end: true });
  expect(modeListReply("729")).toEqual({ kind: "quiets", end: true });
  expect(modeListReply("324")).toBeUndefined();
});

test("an entry reads the same with or without the quiet list's extra letter", () => {
  expect(parseModeListEntry("bans", ["#honk", "*!*@bad.host", "alice!a@host", "1764590000"])).toEqual({
    channel: "#honk",
    entry: { mask: "*!*@bad.host", setBy: "alice!a@host", setAt: "1764590000" },
  });
  expect(parseModeListEntry("quiets", ["#honk", "q", "*!*@bad.host", "alice", "1764590000"]).entry.mask).toBe("*!*@bad.host");
});

test("the lines show who set an entry and when, as far as the server says", () => {
  const at = unixDate("1764590000");
  expect(
    modeListLines("bans", "#honk", "b", [
      { mask: "*!*@bad.host", setBy: "alice!a@host", setAt: "1764590000" },
      { mask: "*!*@a.host", setBy: "irc.server" },
      { mask: "*!*@b.host", setAt: "0" },
    ]),
  ).toEqual(["Bans on #honk:", `*!*@bad.host, set by alice on ${at}`, "*!*@a.host, set by irc.server", "*!*@b.host", "Remove one with /unban <mask>."]);
  expect(modeListLines("excepts", "#honk", "X", [{ mask: "m" }]).at(-1)).toBe("Remove one with /mode -X <mask>.");
  expect(modeListLines("quiets", "#honk", "q", [])).toEqual(["No quiets on #honk."]);
});
