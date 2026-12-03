import { describe, expect, test } from "bun:test";
import { nameKey } from "./names.ts";
import { UserLists } from "./userList.ts";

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

const shown = (lists: UserLists, channel: string) => lists.list(channel).map((u) => u.prefix + u.nick);

describe("UserLists", () => {
  test("NAMES replaces the list at its end, and strips user@host", () => {
    const { lists } = setup();
    lists.join("#honk", "goose");
    lists.namesReply("#honk", "@alice +bob carol!c@host goose");
    expect(shown(lists, "#honk")).toEqual(["goose"]);
    lists.endOfNames("#honk");
    expect(shown(lists, "#honk")).toEqual(["@alice", "+bob", "carol", "goose"]);
  });

  test("a NAMES reply you asked for comes back sorted, and one for a channel honk is not in is not kept (#365)", () => {
    const { lists } = setup();
    lists.join("#honk", "goose");
    lists.namesReply("#honk", "carol +bob goose @alice");
    expect(lists.endOfNames("#honk", true).map((u) => u.prefix + u.nick)).toEqual(["@alice", "+bob", "carol", "goose"]);
    expect(shown(lists, "#honk")).toEqual(["@alice", "+bob", "carol", "goose"]);
    lists.namesReply("#elsewhere", "dave @erin");
    expect(lists.endOfNames("#elsewhere", true).map((u) => u.prefix + u.nick)).toEqual(["@erin", "dave"]);
    expect(shown(lists, "#elsewhere")).toEqual([]);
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
    expect(lists.list("#honk")).toEqual([
      { prefix: "@", ranks: "@+", nick: "alice" },
      { prefix: "", nick: "bob" },
    ]);
    lists.mode("#honk", ["-v", "alice"]);
    expect(lists.list("#honk")[0]).toEqual({ prefix: "@", nick: "alice" });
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
    expect(lists.list("#a")).toEqual([]);
  });

  test("away (#189): a NICK moves it, and it goes on a QUIT, a PART from the last shared channel, or a new NAMES without the nick", () => {
    const { lists } = setup();
    const away = (channel: string) => lists.list(channel).filter((u) => u.away).map((u) => u.nick);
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
