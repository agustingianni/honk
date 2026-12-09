import { afterEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { DmMonitor, monitorLists } from "./monitor.ts";
import { findBuffer } from "./buffers.ts";

/** MONITOR for the nicks of open DMs (#191). */

describe("DmMonitor", () => {
  function make() {
    const sent: string[] = [];
    const shared = new Set<string>();
    const mon = new DmMonitor(
      (params) => sent.push(params.join(" ")),
      (nick) => nick.toLowerCase(),
      (nick) => shared.has(nick),
    );
    return { mon, sent, shared };
  }

  test("sends nothing without MONITOR in 005", () => {
    const { mon, sent } = make();
    mon.start(undefined, ["dave"]);
    mon.sync(["dave", "erin"]);
    expect(sent).toEqual([]);
  });

  test("monitors the first N DMs, and the next one when a DM closes", () => {
    const { mon, sent } = make();
    mon.start(2, ["dave", "erin", "frank"]);
    expect(sent).toEqual(["+ dave,erin"]);
    mon.sync(["erin", "frank"]);
    expect(sent).toEqual(["+ dave,erin", "- dave", "+ frank"]);
  });

  test("a limit of 0 sends nothing", () => {
    const { mon, sent } = make();
    mon.start(0, ["dave"]);
    expect(sent).toEqual([]);
  });

  test("behind a Bouncer, start clears the list an earlier connection left", () => {
    const { mon, sent } = make();
    mon.start(10, ["dave"], true);
    expect(sent).toEqual(["C", "+ dave"]);
  });

  test("a 731 for a nick in a shared channel waits for its QUIT, and a NICK drops it", () => {
    const { mon, shared } = make();
    mon.start(10, ["dave", "erin"]);
    mon.status("online", "dave!d@host,erin!e@host");
    shared.add("dave").add("erin");
    expect(mon.status("offline", "dave,erin")).toEqual([]);
    expect(mon.quit("dave")).toEqual({ nick: "dave", presence: "offline" });
    expect(mon.quit("dave")).toBeUndefined();
    // erin changed nick: the DM is renamed, and erin leaves the list.
    mon.sync(["dave", "erin2"]);
    expect(mon.quit("erin")).toBeUndefined();
  });

  test("no limit monitors every DM", () => {
    const { mon, sent } = make();
    mon.start(Infinity, ["dave", "erin", "frank"]);
    expect(sent).toEqual(["+ dave,erin,frank"]);
  });

  test("compares nicks with the server's case mapping", () => {
    const { mon, sent } = make();
    mon.start(10, ["Dave"]);
    mon.sync(["dave"]);
    expect(sent).toEqual(["+ Dave"]);
    expect(mon.status("offline", "DAVE")).toEqual([]);
    expect(mon.status("online", "DAVE!d@host")).toEqual([{ nick: "DAVE", presence: "online" }]);
  });

  test("the first answer shows nothing, then each change shows once", () => {
    const { mon } = make();
    mon.start(10, ["dave"]);
    expect(mon.status("online", "dave!d@host")).toEqual([]);
    expect(mon.status("online", "dave!d@host")).toEqual([]);
    expect(mon.status("offline", "dave")).toEqual([{ nick: "dave", presence: "offline" }]);
    expect(mon.status("online", "dave!d@host")).toEqual([{ nick: "dave", presence: "online" }]);
  });

  test("the first answer for a DM opened while connected shows only when it is offline", () => {
    const { mon } = make();
    mon.start(10, []);
    mon.sync(["dave", "erin"]);
    expect(mon.status("offline", "dave")).toEqual([{ nick: "dave", presence: "offline" }]);
    expect(mon.status("online", "erin!e@host")).toEqual([]);
  });

  test("saidOffline: from a shown 731 until a 730, never for a first answer that showed nothing", () => {
    const { mon } = make();
    mon.start(10, ["dave"]);
    // A DM restored at startup: its first answer shows nothing, so it said nothing.
    mon.status("offline", "dave");
    expect(mon.saidOffline("dave")).toBe(false);
    mon.sync(["dave", "erin"]);
    mon.status("offline", "erin");
    expect(mon.saidOffline("Erin")).toBe(true);
    mon.status("online", "erin!e@host");
    expect(mon.saidOffline("erin")).toBe(false);
    mon.status("offline", "erin");
    mon.sync(["dave"]);
    expect(mon.saidOffline("erin")).toBe(false);
  });

  test("a nick that is not monitored shows nothing", () => {
    const { mon } = make();
    mon.start(10, ["dave"]);
    mon.status("online", "dave!d@host");
    expect(mon.status("offline", "erin,mallory")).toEqual([]);
  });

  test("734: the refused nicks and the DMs after them stay out", () => {
    const { mon, sent } = make();
    mon.start(10, ["dave", "erin"]);
    mon.listFull("erin");
    mon.sync(["dave", "erin", "frank"]);
    expect(sent).toEqual(["+ dave,erin"]);
    expect(mon.status("offline", "erin")).toEqual([]);
  });

  test("stop forgets the list, and start sends it all again", () => {
    const { mon, sent } = make();
    mon.start(10, ["dave"]);
    mon.stop();
    mon.sync(["dave", "erin"]);
    mon.start(10, ["dave", "erin"]);
    expect(sent).toEqual(["+ dave", "+ dave,erin"]);
  });

  test("your own nick goes first, and each 731 for it is a change for honk, not a DM (#469)", () => {
    const { mon, sent } = make();
    mon.start(2, ["dave", "erin"], false, "goose");
    expect(sent).toEqual(["+ goose,dave"]);
    expect(mon.status("offline", "goose")).toEqual([{ nick: "goose", presence: "offline", self: true }]);
    expect(mon.status("online", "goose!g@host")).toEqual([]);
    expect(mon.status("offline", "goose")).toEqual([{ nick: "goose", presence: "offline", self: true }]);
    // Done: goose leaves the list, and erin takes its room.
    mon.stopSelf();
    expect(sent).toEqual(["+ goose,dave", "- goose", "+ erin"]);
  });

  test("an open DM with your own nick keeps it in the list after stopSelf", () => {
    const { mon, sent } = make();
    mon.start(10, ["goose"], false, "goose");
    mon.stopSelf();
    mon.sync(["goose", "dave"]);
    expect(sent).toEqual(["+ goose", "+ dave"]);
  });

  test("a long list is split into lines of at most 400 bytes", () => {
    const nicks = Array.from({ length: 100 }, (_, i) => `nick${String(i).padStart(4, "0")}`);
    const lists = monitorLists(nicks);
    expect(lists.length).toBe(3);
    expect(lists.every((l) => l.length <= 400)).toBe(true);
    expect(lists.join(",")).toBe(nicks.join(","));
  });
});

describe("with fakeircd", () => {
  let irc: FakeIrcd;
  let m: IrcManager;

  const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
  const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
  const monitorLines = () => irc.received.filter((l) => l.command === "MONITOR").map((l) => l.params.join(" "));
  const inHonk = () => irc.channelList()["#honk"]?.some((n) => n.endsWith("goose")) === true;

  /** Connects goose to a fakeircd with MONITOR=`limit` (null: none), and waits until it joined #honk. */
  async function connect(limit: number | null, openDms: string[] = []): Promise<void> {
    irc = await FakeIrcd.start({ network: "alpha" });
    irc.monitorLimit = limit;
    m = new IrcManager();
    m.addServer(
      { id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false },
      openDms,
    );
    await m.connectServer("alpha");
    await until(() => inHonk() && server().status === "connected");
  }

  afterEach(async () => {
    m.disconnectAll();
    await irc.stop();
  });

  test("opening a DM sends MONITOR +, and closing it sends MONITOR -", async () => {
    await connect(100);
    m.openDm("alpha", "alice");
    await irc.waitFor((l) => l.command === "MONITOR" && l.params[0] === "+");
    m.close("alpha", "alice");
    await irc.waitFor((l) => l.command === "MONITOR" && l.params[0] === "-");
    expect(monitorLines()).toEqual(["+ alice", "- alice"]);
  });

  test("the DM shows when its nick goes offline and comes back", async () => {
    await connect(100);
    m.openDm("alpha", "alice");
    await irc.waitFor((l) => l.command === "MONITOR");
    irc.quit("alice", "bye");
    await until(() => texts("alice").includes("alice is offline"));
    irc.back("alice");
    await until(() => texts("alice").includes("alice is back online"));
    // alice was online when the DM opened: that first answer showed nothing.
    expect(texts("alice")).toEqual(["alice is offline", "alice is back online"]);
  });

  test("a nick change in a shared channel is no offline, and a QUIT there is", async () => {
    await connect(100);
    m.openDm("alpha", "alice");
    await irc.waitFor((l) => l.command === "MONITOR");
    // fakeircd sends the 731 for alice before the NICK, as Solanum does.
    irc.renick("alice", "alice2");
    await until(() => monitorLines().includes("+ alice2"));
    irc.say("bob", "#honk", "sync");
    await until(() => texts("#honk").includes("sync"));
    irc.quit("alice2", "bye");
    await until(() => texts("alice2").includes("alice2 is offline"));
    expect(texts("alice2").filter((t) => t.includes("offline"))).toEqual(["alice2 is offline"]);
    expect(findBuffer(server(), "alice")).toBeUndefined();
  });

  test("a DM opened for a nick that is offline says so at once", async () => {
    await connect(100);
    m.openDm("alpha", "dave");
    await until(() => texts("dave").includes("dave is offline"));
  });

  test("/msg to a nick that is offline says so once", async () => {
    await connect(100);
    m.handleInput("/msg dave hi");
    // The 401 marks "hi" not sent, and shows nothing: "dave is offline" said it already.
    await until(() => findBuffer(server(), "dave")?.messages.some((x) => x.delivery === "failed") === true);
    expect(texts("dave")).toEqual(["hi", "dave is offline"]);
  });

  test("/msg says it once when the server spells the nick in another case", async () => {
    await connect(100);
    m.openDm("alpha", "Dave");
    await until(() => texts("Dave").includes("Dave is offline"));
    irc.sendRaw(":fake.server 730 goose :dave!d@host");
    irc.sendRaw(":fake.server 731 goose :dave");
    await until(() => texts("Dave").includes("dave is offline"));
    m.handleInput("/msg Dave hi");
    await until(() => findBuffer(server(), "Dave")?.messages.some((x) => x.delivery === "failed") === true);
    expect(texts("Dave")).toEqual(["Dave is offline", "dave is back online", "dave is offline", "hi"]);
  });

  test("a /whois in the DM of a nick that is offline still gets its answer", async () => {
    await connect(100);
    m.openDm("alpha", "dave");
    await until(() => texts("dave").includes("dave is offline"));
    m.handleInput("/whois dave");
    await until(() => texts("dave").includes("dave is not on this server."));
  });

  test("a DM restored at startup shows nothing for the first answer", async () => {
    await connect(100, ["dave"]);
    await until(() => monitorLines().length === 1);
    irc.back("dave");
    await until(() => texts("dave").includes("dave is back online"));
    expect(texts("dave")).toEqual(["dave is back online"]);
  });

  test("only the first MONITOR=N DMs are monitored, and closing one makes room", async () => {
    await connect(2);
    m.openDm("alpha", "alice");
    m.openDm("alpha", "bob");
    m.openDm("alpha", "carol");
    irc.say("alice", "#honk", "after");
    await until(() => texts("#honk").includes("after"));
    expect(monitorLines()).toEqual(["+ alice", "+ bob"]);
    m.close("alpha", "alice");
    await until(() => monitorLines().length === 4);
    expect(monitorLines()).toEqual(["+ alice", "+ bob", "- alice", "+ carol"]);
  });

  test("a full list (734) leaves the refused nick out, and the DMs opened after it", async () => {
    await connect(100);
    m.openDm("alpha", "alice");
    m.openDm("alpha", "bob");
    await until(() => monitorLines().length === 2);
    irc.sendRaw(":fake.server 734 $NICK 1 bob :Monitor list is full");
    irc.say("alice", "#honk", "before");
    await until(() => texts("#honk").includes("before"));
    m.openDm("alpha", "carol");
    irc.say("alice", "#honk", "after");
    await until(() => texts("#honk").includes("after"));
    expect(monitorLines()).toEqual(["+ alice", "+ bob"]);
    // Closing alice makes room for one: bob, the next open DM.
    m.close("alpha", "alice");
    await until(() => monitorLines().length === 4);
    expect(monitorLines()).toEqual(["+ alice", "+ bob", "- alice", "+ bob"]);
  });

  test("without MONITOR in 005, honk sends no MONITOR", async () => {
    await connect(null);
    m.openDm("alpha", "dave");
    irc.say("alice", "#honk", "after");
    await until(() => texts("#honk").includes("after"));
    m.close("alpha", "dave");
    irc.say("alice", "#honk", "later");
    await until(() => texts("#honk").includes("later"));
    expect(monitorLines()).toEqual([]);
    expect(texts("dave")).toEqual([]);
  });

  test("after a reconnect, honk sends the list again", async () => {
    await connect(100);
    m.openDm("alpha", "alice");
    await irc.waitFor((l) => l.command === "MONITOR");
    irc.drop();
    await until(() => server().status === "reconnecting");
    await m.connectServer("alpha");
    await until(() => monitorLines().length === 2);
    expect(monitorLines()).toEqual(["+ alice", "+ alice"]);
    irc.quit("alice");
    await until(() => texts("alice").includes("alice is offline"));
  });
});
