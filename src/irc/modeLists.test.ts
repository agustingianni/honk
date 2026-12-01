import { expect, test } from "bun:test";
import { unixDate } from "./eventText.ts";
import { modeListsAsked, modeListLetter, modeListLines, modeListReply, parseModeListEntry } from "./modeLists.ts";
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

test("a MODE asks for lists with list letters only and no mask", () => {
  const rfc = new Isupport();
  expect(modeListsAsked(["b"], rfc)).toEqual(["bans"]);
  expect(modeListsAsked(["+I"], rfc)).toEqual(["invex"]);
  expect(modeListsAsked(["+bI"], rfc)).toEqual(["bans", "invex"]);
  expect(modeListsAsked(["+b", "*!*@spam"], rfc)).toEqual([]);
  expect(modeListsAsked(["-b"], rfc)).toEqual([]);
  expect(modeListsAsked(["+m"], rfc)).toEqual([]);
  expect(modeListsAsked(["+bm"], rfc)).toEqual([]);
  expect(modeListsAsked(["+q"], rfc)).toEqual([]);
});

test("each numeric names its list, and whether it ends it", () => {
  expect(modeListReply("367")).toEqual({ kind: "bans", end: false });
  expect(modeListReply("349")).toEqual({ kind: "excepts", end: true });
  expect(modeListReply("729")).toEqual({ kind: "quiets", end: true });
  expect(modeListReply("324")).toBeUndefined();
});

test("an entry reads the same with or without the quiet list's extra letter", () => {
  expect(parseModeListEntry("bans", ["#honk", "*!*@bad.host", "alice!a@host", "1764590000"])).toEqual({
    mask: "*!*@bad.host",
    setBy: "alice!a@host",
    setAt: "1764590000",
  });
  expect(parseModeListEntry("quiets", ["#honk", "q", "*!*@bad.host", "alice", "1764590000"]).mask).toBe("*!*@bad.host");
});

test("the lines show who set an entry and when, as far as the server says", () => {
  const at = unixDate("1764590000");
  expect(
    modeListLines("bans", "#honk", new Isupport(), [
      { mask: "*!*@bad.host", setBy: "alice!a@host", setAt: "1764590000" },
      { mask: "*!*@a.host", setBy: "irc.server" },
      { mask: "*!*@c.host", setBy: "carol@c.host" },
      { mask: "*!*@b.host", setAt: "0" },
    ]),
  ).toEqual(["Bans on #honk:", `*!*@bad.host, set by alice on ${at}`, "*!*@a.host, set by irc.server", "*!*@c.host, set by carol", "*!*@b.host", "Remove one with /unban <mask>."]);
  expect(modeListLines("excepts", "#honk", isupport("CHANMODES=bX,k,l,mnt", "EXCEPTS=X"), [{ mask: "m" }]).at(-1)).toBe("Remove one with /mode -X <mask>.");
  expect(modeListLines("quiets", "#honk", new Isupport(), [])).toEqual(["No quiets on #honk."]);
});
