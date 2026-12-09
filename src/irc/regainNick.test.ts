import { afterEach, describe, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import type { ServerConfig } from "../types.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

/** Take your nick back when it becomes free after a login with an altNick (#469). */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];
const sent = (command: string) => irc.received.filter((l) => l.command === command).map((l) => l.params.join(" "));
const inHonk = () => irc.channelList()["#honk"]?.some((n) => n.endsWith(server().nick)) === true;

/**
 * Connects goose to a fakeircd with MONITOR=`limit` (null: none), and waits until honk
 * joined #honk as goose_. A fake user "goose" holds the nick, unless `setup` makes the
 * fakeircd refuse it some other way.
 */
async function connect(opts: { limit?: number | null; config?: Partial<ServerConfig>; dms?: string[]; setup?: () => void } = {}) {
  irc = await FakeIrcd.start({ network: "alpha" });
  irc.monitorLimit = opts.limit === undefined ? 100 : opts.limit;
  if (!opts.setup) irc.join("goose", "#elsewhere");
  opts.setup?.();
  m = new IrcManager();
  m.addServer(
    {
      id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false,
      nick: "goose", altNicks: ["goose_"], channels: ["#honk"], autoConnect: false, ...opts.config,
    },
    opts.dms ?? [],
  );
  await m.connectServer("alpha");
  await until(() => server().status === "connected" && inHonk());
  expect(sent("NICK").slice(0, 2)).toEqual(["goose", "goose_"]);
}

/** A line through #honk, so that every earlier line from the server has been handled. */
async function settle(text: string): Promise<void> {
  irc.say("alice", "#honk", text);
  await until(() => texts("#honk").includes(text));
}

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

describe("regainNick", () => {
  test("the ghost quits: honk takes goose back and stops monitoring it", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    irc.quit("goose", "Ping timeout");
    await until(() => server().nick === "goose");
    expect(sent("NICK").slice(-1)).toEqual(["goose"]);
    await until(() => sent("MONITOR").includes("- goose"));
    expect(texts(STATUS_BUFFER)).toContain("You are goose again.");
  });

  test("after a typed /nick, honk stops: a 731 for goose sends nothing", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    m.setActive("alpha", "#honk");
    m.handleInput("/nick goose_away");
    await until(() => server().nick === "goose_away");
    await until(() => sent("MONITOR").includes("- goose"));
    irc.quit("goose", "Ping timeout");
    await settle("after");
    expect(sent("NICK").slice(-1)).toEqual(["goose_away"]);
    expect(server().nick).toBe("goose_away");
  });

  test("a typed /nick that the server refuses also stops it", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    irc.refusedNicks.set("taken", "433");
    m.setActive("alpha", "#honk");
    m.handleInput("/nick taken");
    await until(() => sent("MONITOR").includes("- goose"));
    irc.quit("goose", "Ping timeout");
    await settle("after");
    expect(sent("NICK").slice(-1)).toEqual(["taken"]);
    expect(server().nick).toBe("goose_");
  });

  test("a /nick in onConnect stops it before it starts", async () => {
    await connect({ config: { onConnect: ["/nick goose_work"] } });
    await until(() => server().nick === "goose_work");
    irc.quit("goose", "Ping timeout");
    await settle("after");
    expect(sent("MONITOR")).toEqual([]);
    expect(sent("NICK").slice(-1)).toEqual(["goose_work"]);
  });

  test("other refusals of honk's NICK, such as 438 (too fast), show nothing either", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    irc.refusedNicks.set("goose", "438");
    irc.quit("goose", "Ping timeout");
    await until(() => sent("NICK").filter((n) => n === "goose").length === 2);
    await settle("after the refusal");
    const errors = Object.values(server().buffers).flatMap((b) => b.messages.filter((x) => x.kind === "error"));
    expect(errors.map((x) => x.text)).toEqual([]);
  });

  test("two 731 lines before the answer send one NICK", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    // goose is still online, so the NICK gets 433.
    irc.sendRaw(":fake.server 731 $NICK :goose");
    irc.sendRaw(":fake.server 731 $NICK :goose");
    await settle("after");
    expect(sent("NICK").filter((n) => n === "goose")).toHaveLength(2); // the login's and one more
  });

  test("a NICK that gets 433 is not sent again until the next 731", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    // The ghost leaves, and someone else takes goose before honk's NICK arrives: the
    // server answers 433 to it.
    irc.refusedNicks.set("goose", "433");
    irc.quit("goose", "Ping timeout");
    await until(() => sent("NICK").filter((n) => n === "goose").length === 2);
    await settle("after the refusal");
    expect(sent("NICK").filter((n) => n === "goose")).toHaveLength(2); // the login's and one more
    expect(texts(STATUS_BUFFER).some((t) => /in use/i.test(t))).toBe(false);
    // goose comes back online and leaves again: one more try, which works.
    irc.refusedNicks.delete("goose");
    irc.join("goose", "#elsewhere");
    irc.quit("goose", "Ping timeout");
    await until(() => server().nick === "goose");
    expect(sent("NICK").filter((n) => n === "goose")).toHaveLength(3);
  });

  // A Bouncer keeps your nick on the Network itself. Without MONITOR, honk says nothing about it.
  test.each([
    ["behind a Bouncer", { setup: () => { irc.join("goose", "#elsewhere"); irc.bouncerNetId = "1"; } }],
    ['with "regainNick": false', { config: { regainNick: false } }],
    ["without MONITOR", { limit: null }],
  ] as const)("%s, honk sends no MONITOR for goose and no NICK", async (_, opts) => {
    await connect(opts);
    irc.quit("goose", "Ping timeout");
    await settle("after");
    expect(sent("MONITOR").filter((l) => l.includes("goose"))).toEqual([]);
    expect(sent("NICK")).toEqual(["goose", "goose_"]);
    expect(texts(STATUS_BUFFER).some((t) => /monitor/i.test(t))).toBe(false);
  });

  test("a 432 at login never frees up: honk does not watch the nick", async () => {
    await connect({ setup: () => irc.refusedNicks.set("goose", "432") });
    await settle("after");
    expect(sent("MONITOR")).toEqual([]);
  });

  test("the first MONITOR answer is 731: honk sends NICK goose at once", async () => {
    // The ghost left between the 433 and the MONITOR: the server refuses goose only at login.
    await connect({ setup: () => irc.refusedAtLogin.set("goose", "433") });
    await until(() => server().nick === "goose");
    expect(texts(STATUS_BUFFER)).toContain("You are goose again.");
  });

  test("with MONITOR=1 and an open DM, the list holds goose, not the DM", async () => {
    await connect({ limit: 1, dms: ["dave"] });
    await settle("after");
    expect(sent("MONITOR")).toEqual(["+ goose"]);
    // Once honk has goose again, the DM takes the room.
    irc.quit("goose", "Ping timeout");
    await until(() => server().nick === "goose");
    await until(() => sent("MONITOR").length === 3);
    expect(sent("MONITOR")).toEqual(["+ goose", "- goose", "+ dave"]);
  });

  test("an open DM with goose keeps goose in the list after the retake", async () => {
    await connect({ dms: ["goose"] });
    await until(() => sent("MONITOR").includes("+ goose"));
    irc.quit("goose", "Ping timeout");
    await until(() => server().nick === "goose");
    await settle("after");
    expect(sent("MONITOR")).toEqual(["+ goose"]);
    expect(texts("goose")).toContain("goose is offline");
  });

  test("a drop before the answer to honk's NICK: after the reconnect, the next 731 tries again", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    // honk sends NICK goose, and the server answers with a numeric honk does not know.
    irc.refusedNicks.set("goose", "999");
    irc.sendRaw(":fake.server 731 $NICK :goose");
    await until(() => sent("NICK").filter((n) => n === "goose").length === 2);
    irc.refusedNicks.delete("goose");
    irc.drop();
    await until(() => server().status === "reconnecting");
    await m.connectServer("alpha");
    await until(() => server().status === "connected" && sent("MONITOR").length === 2);
    irc.quit("goose", "Ping timeout");
    await until(() => server().nick === "goose");
  });

  test("a nick taken at one login is not watched after a login that refuses it as invalid (432)", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    // Any NICK goose from now on gets 432, so honk never gets it.
    irc.refusedNicks.set("goose", "432");
    irc.part("goose", "#elsewhere");
    irc.drop();
    await until(() => server().status === "reconnecting");
    await m.connectServer("alpha");
    await until(() => server().status === "connected" && inHonk());
    await settle("after");
    expect(sent("MONITOR")).toEqual(["+ goose"]);
  });

  test("a reconnect that gets goose at once does not watch it", async () => {
    await connect();
    await until(() => sent("MONITOR").includes("+ goose"));
    irc.part("goose", "#elsewhere");
    irc.drop();
    await until(() => server().status === "reconnecting");
    await m.connectServer("alpha");
    await until(() => server().status === "connected" && server().nick === "goose");
    await settle("after");
    expect(sent("MONITOR")).toEqual(["+ goose"]);
  });
});
