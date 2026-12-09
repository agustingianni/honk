import { describe, expect, test } from "bun:test";
import type { NickEntry } from "../types.ts";
import { nameKey } from "./protocol/casemapping.ts";
import { firstBot, UserLists } from "./userList.ts";

function setup(prefix = "(ov)@+") {
  let folds = 0;
  const lists = new UserLists({
    fold: (name) => {
      folds++;
      return nameKey(name, "rfc1459");
    },
    prefix: () => prefix,
    chanmodes: () => "beI,k,l,imnpst",
  });
  return { lists, folds: () => folds };
}

const latest = new WeakMap<UserLists, Map<string, NickEntry[]>>();
/** The sorted list of `channel`, as the screen has it from takeChanged: undefined if it never had one. */
function list(lists: UserLists, channel: string): NickEntry[] | undefined {
  const seen = latest.get(lists) ?? new Map<string, NickEntry[]>();
  latest.set(lists, seen);
  for (const [key, users] of lists.takeChanged()) seen.set(key, users);
  return seen.get(nameKey(channel, "rfc1459"));
}

const shown = (lists: UserLists, channel: string) => list(lists, channel)?.map((u) => u.prefix + u.nick);

describe("UserLists", () => {
  test("bots come after the people, each part by rank then nick (#378)", () => {
    const { lists } = setup();
    lists.namesReply("#honk", "@ChanServ @alice +bob ci goose");
    lists.endOfNames("#honk");
    lists.markBot("ChanServ");
    lists.markBot("ci");
    expect(shown(lists, "#honk")).toEqual(["@alice", "+bob", "goose", "@ChanServ", "ci"]);
    expect(firstBot(list(lists, "#honk")!)).toBe(3);
    expect(firstBot([{}, {}])).toBe(2);
    expect(firstBot([])).toBe(0);
  });

  test("NAMES replaces the list at its end, and strips user@host", () => {
    const { lists } = setup();
    lists.join("#honk", "goose");
    lists.namesReply("#honk", "@alice +bob carol!c@host goose");
    expect(shown(lists, "#honk")).toEqual(["goose"]);
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@alice", "+bob", "carol", "goose"]);
  });

  test("a JOIN between your JOIN and the 366 stays, though the 353 lines miss it (#543)", () => {
    const { lists } = setup();
    lists.openNames("#honk");
    lists.join("#honk", "goose");
    lists.join("#honk", "dave");
    lists.namesReply("#honk", "@alice goose");
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@alice", "dave", "goose"]);
    expect(lists.channelsOf("dave")).toEqual(["#honk"]);
  });

  test("a PART, KICK or QUIT between your JOIN and the 366 removes the nick, though the 353 lines have it (#543)", () => {
    const { lists } = setup();
    lists.join("#other", "carol");
    lists.openNames("#honk");
    lists.join("#honk", "goose");
    lists.namesReply("#honk", "@alice +bob carol dave goose");
    lists.leave("#honk", "bob");
    lists.quit("carol");
    lists.join("#other", "carol");
    lists.leave("#honk", "DAVE");
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@alice", "goose"]);
    expect(lists.channelsOf("bob")).toEqual([]);
    // carol came back to #other after her QUIT: the replay is for #honk only.
    expect(lists.channelsOf("carol")).toEqual(["#other"]);
  });

  test("a NICK between your JOIN and the 366 leaves the new nick, not the old one (#543)", () => {
    const { lists } = setup();
    lists.join("#other", "erin");
    lists.openNames("#honk");
    lists.join("#honk", "goose");
    // bob's NICK came before the 353: the reply has the new nick already.
    lists.rename("bob", "robert");
    lists.namesReply("#honk", "@alice!a@a.example.org +robert goose");
    lists.rename("alice", "alicia");
    // erin is not in #honk: her NICK must not add her there.
    lists.rename("erin", "erina");
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@alicia", "+robert", "goose"]);
    expect(lists.hostOf("alicia")).toBe("a.example.org");
    expect(lists.channelsOf("alice")).toEqual([]);
    expect(lists.channelsOf("alicia")).toEqual(["#honk"]);
    expect(lists.channelsOf("erina")).toEqual(["#other"]);
  });

  test("a replayed NICK does not overwrite someone the reply already shows with the new nick (#543)", () => {
    const { lists } = setup();
    lists.openNames("#honk");
    lists.join("#honk", "goose");
    lists.join("#honk", "alice");
    // alice becomes bob, and someone else takes the nick alice, all before the 353.
    lists.rename("alice", "bob");
    lists.join("#honk", "alice");
    lists.namesReply("#honk", "@bob!b@b.example.org alice goose");
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@bob", "alice", "goose"]);
    expect(lists.hostOf("bob")).toBe("b.example.org");
  });

  test("a prefix MODE between your JOIN and the 366 stays after it (#543)", () => {
    const { lists } = setup();
    lists.openNames("#honk");
    lists.join("#honk", "goose");
    lists.namesReply("#honk", "@alice bob carol goose");
    lists.mode("#honk", ["+o-o+v", "carol", "alice", "bob"]);
    lists.mode("#honk", ["+k", "secret"]);
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@carol", "+bob", "alice", "goose"]);
  });

  test("a /names reply opens at its first 353: a refresh drops who left, and keeps what came after the 353 (#543)", () => {
    const { lists } = setup();
    lists.namesReply("#honk", "@alice bob carol goose");
    lists.endOfNames("#honk");
    // /names, with nothing in between: carol is gone.
    lists.namesReply("#honk", "@alice bob goose");
    expect(lists.endOfNames("#honk", true).map((u) => u.prefix + u.nick)).toEqual(["@alice", "bob", "goose"]);
    expect(shown(lists, "#honk")).toEqual(["@alice", "bob", "goose"]);
    expect(lists.channelsOf("carol")).toEqual([]);
    // /names again: bob quits and dave joins between the 353 and the 366.
    lists.namesReply("#honk", "@alice bob goose");
    lists.quit("bob");
    lists.join("#honk", "dave");
    // The reply you see matches the list.
    expect(lists.endOfNames("#honk", true).map((u) => u.prefix + u.nick)).toEqual(["@alice", "dave", "goose"]);
    expect(shown(lists, "#honk")).toEqual(["@alice", "dave", "goose"]);
  });

  test("the changes kept for an open NAMES reply go with forget and clear, and move with a channel rename (#543)", () => {
    const { lists } = setup();
    for (const drop of [() => lists.forget("#honk"), () => lists.clear()]) {
      lists.openNames("#honk");
      lists.join("#honk", "dave");
      drop();
      lists.join("#honk", "goose");
      lists.namesReply("#honk", "alice goose");
      lists.endOfNames("#honk");
      expect(shown(lists, "#honk")).toEqual(["alice", "goose"]);
      lists.forget("#honk");
    }
    lists.openNames("#old");
    lists.join("#old", "goose");
    lists.join("#old", "dave");
    lists.renameChannel("#old", "#new");
    lists.namesReply("#new", "alice goose");
    lists.endOfNames("#new");
    expect(shown(lists, "#new")).toEqual(["alice", "dave", "goose"]);
  });

  test("a NAMES reply you asked for comes back sorted, and one for a channel honk is not in is not kept (#365)", () => {
    const { lists } = setup();
    lists.join("#honk", "goose");
    lists.namesReply("#honk", "carol +bob goose @alice");
    expect(lists.endOfNames("#honk", true).map((u) => u.prefix + u.nick)).toEqual(["@alice", "+bob", "carol", "goose"]);
    expect(shown(lists, "#honk")).toEqual(["@alice", "+bob", "carol", "goose"]);
    lists.namesReply("#elsewhere", "dave @erin");
    expect(lists.endOfNames("#elsewhere", true).map((u) => u.prefix + u.nick)).toEqual(["@erin", "dave"]);
    expect(list(lists, "#elsewhere")).toBeUndefined();
    expect(lists.channelsOf("dave")).toEqual([]);
  });

  test("hosts come from userhost-in-names and from lines, follow a nick change, and go with the nick (#175)", () => {
    const { lists } = setup();
    lists.namesReply("#honk", "@alice!a@a.example.org bob");
    lists.endOfNames("#honk");
    expect(lists.hostOf("ALICE")).toBe("a.example.org");
    expect(lists.hostOf("bob")).toBeUndefined();
    lists.seen("bob!b@b.example.org");
    lists.seen("irc.example.org");
    lists.seen("dave!d@d.example.org");
    expect([lists.hostOf("bob"), lists.hostOf("dave")]).toEqual(["b.example.org", undefined]);
    // A NAMES without hosts keeps the ones honk saw.
    lists.namesReply("#honk", "alice bob");
    lists.endOfNames("#honk");
    expect(lists.hostOf("bob")).toBe("b.example.org");
    lists.rename("bob", "robert");
    expect(lists.hostOf("robert")).toBe("b.example.org");
    lists.quit("robert");
    expect(lists.hostOf("robert")).toBeUndefined();
  });

  test("#187: nicks sort without case, as the server folds them, after the modes", () => {
    const { lists } = setup();
    lists.namesReply("#honk", "Zed alice Bob carol +Vee +amy @Op");
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@Op", "+amy", "+Vee", "alice", "Bob", "carol", "Zed"]);
  });

  test("MODE gives and takes prefixes, and the highest one shows", () => {
    const { lists } = setup("(qaohv)~&@%+");
    lists.namesReply("#honk", "alice bob");
    lists.endOfNames("#honk");
    lists.mode("#honk", ["+ov", "alice", "alice"]);
    lists.mode("#honk", ["+h", "bob"]);
    expect(shown(lists, "#honk")).toEqual(["@alice", "%bob"]);
    lists.mode("#honk", ["-o", "alice"]);
    expect(shown(lists, "#honk")).toEqual(["%bob", "+alice"]);
  });

  test("a user with more than one rank lists them all in `ranks`, for the nick menu (#27)", () => {
    const { lists } = setup();
    lists.namesReply("#honk", "@+alice bob");
    lists.endOfNames("#honk");
    expect(list(lists, "#honk")).toEqual([
      { prefix: "@", ranks: "@+", nick: "alice" },
      { prefix: "", nick: "bob" },
    ]);
    lists.mode("#honk", ["-v", "alice"]);
    expect(list(lists, "#honk")?.[0]).toEqual({ prefix: "@", nick: "alice" });
  });

  test("QUIT and NICK touch only that nick's channels, and say which", () => {
    const { lists } = setup();
    lists.join("#a", "bob");
    lists.join("#b", "bob");
    lists.join("#c", "alice");
    expect(lists.rename("BOB", "robert").sort()).toEqual(["#a", "#b"]);
    expect(shown(lists, "#a")).toEqual(["robert"]);
    expect(lists.quit("Robert").sort()).toEqual(["#a", "#b"]);
    expect(shown(lists, "#a")).toEqual([]);
    expect(lists.quit("nobody")).toEqual([]);
    expect(shown(lists, "#c")).toEqual(["alice"]);
  });

  test("#204: a QUIT's work does not grow with the size of the channels", () => {
    const { lists, folds } = setup();
    for (let c = 0; c < 50; c++) {
      const size = c === 0 ? 5000 : 100;
      lists.namesReply(`#c${c}`, Array.from({ length: size }, (_, i) => `u${c}_${i}`).join(" "));
      lists.endOfNames(`#c${c}`);
    }
    lists.takeChanged();
    const before = folds();
    for (let i = 0; i < 2000; i++) lists.quit(`u0_${i}`);
    // One fold per QUIT: no scan of the 5000 users, nor of the other 49 channels.
    expect(folds() - before).toBe(2000);
    // The screen sorts each changed channel once, not once per QUIT.
    const changed = lists.takeChanged();
    expect([...changed.keys()]).toEqual(["#c0"]);
    expect(changed.get("#c0")).toHaveLength(3000);
  });

  test("leaving a channel, or a disconnect, forgets its users", () => {
    const { lists } = setup();
    lists.join("#a", "bob");
    lists.join("#b", "bob");
    lists.forget("#a");
    expect(lists.channelsOf("bob")).toEqual(["#b"]);
    lists.clear();
    expect(lists.channelsOf("bob")).toEqual([]);
  });

  test("clear() reports each channel it had as changed, with an empty list", () => {
    const { lists } = setup();
    lists.namesReply("#a", "alice bob");
    lists.endOfNames("#a");
    lists.join("#b", "carol");
    lists.takeChanged();
    lists.clear();
    expect([...lists.takeChanged()]).toEqual([
      ["#a", []],
      ["#b", []],
    ]);
    expect(lists.takeChanged().size).toBe(0);
  });

  test("away (#189): a NICK moves it, and it goes on a QUIT, a PART from the last shared channel, or a new NAMES without the nick", () => {
    const { lists } = setup();
    const away = (channel: string) => list(lists, channel)!.filter((u) => u.away).map((u) => u.nick);
    lists.namesReply("#a", "goose alice bob carol");
    lists.endOfNames("#a");
    lists.join("#b", "carol");
    // Someone in none of your channels is not kept.
    lists.setAway("dave", true);
    lists.join("#a", "dave");
    expect(away("#a")).toEqual([]);
    lists.setAway("alice", true);
    lists.setAway("bob", true);
    lists.setAway("carol", true);
    expect(away("#a")).toEqual(["alice", "bob", "carol"]);
    expect(away("#b")).toEqual(["carol"]);
    lists.rename("alice", "alice2");
    expect(away("#a")).toEqual(["alice2", "bob", "carol"]);
    // A new alice is not away.
    lists.quit("alice2");
    lists.join("#a", "alice2");
    // bob leaves his last channel; carol is still in #b.
    lists.leave("#a", "bob");
    lists.join("#a", "bob");
    lists.leave("#a", "carol");
    expect(away("#a")).toEqual([]);
    expect(away("#b")).toEqual(["carol"]);
    lists.setAway("carol", false);
    expect(away("#b")).toEqual([]);
    // You leave #b, carol's only channel with you: her away state goes with it.
    lists.setAway("carol", true);
    lists.forget("#b");
    lists.join("#b", "carol");
    expect(away("#b")).toEqual([]);
  });
});
