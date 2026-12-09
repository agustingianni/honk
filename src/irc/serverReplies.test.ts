import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { isMarker } from "./protocol/sendQueue.ts";
import { findBuffer } from "./buffers.ts";
import { key } from "../testFixtures.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) =>
  findBuffer(server(), buffer)
    ?.messages.filter((x) => !x.isHistory)
    .map((x) => x.text) ?? [];
const allTexts = () => Object.keys(server().buffers).flatMap(texts);

async function connect(extra: { password?: string } = {}): Promise<void> {
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
    ...extra,
  });
  await m.connectServer("alpha");
}

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager();
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

async function inHonk(): Promise<void> {
  await connect();
  await until(() => Boolean(findBuffer(server(), "#honk")));
  m.setActive("alpha", "#honk");
}

/**
 * inHonk, and also wait until honk has read the reply to the History it asks for when
 * it joins #honk. Without labeled-response, a /history sent before that reply asks for
 * the LATEST lines, not for the lines BEFORE the ones it has, and the join's reply can
 * answer it. On a slow machine, honk's background lane may send the join's request late.
 */
async function inHonkWithHistory(): Promise<void> {
  await inHonk();
  await until(() =>
    irc.received.some((l) => l.command === "CHATHISTORY" && l.params[0] === "LATEST" && l.params[1] === "#honk"),
  );
  // The server answered when the request came. A line sent now comes after that reply,
  // so once honk shows it, honk has read the reply too.
  irc.sendRaw(":fake.irc NOTICE goose :history synced");
  await until(() => allTexts().some((t) => t.includes("history synced")));
}

test("a failed join is said in words, without the raw numeric name", async () => {
  await inHonk();
  irc.ban("#secret");
  m.handleInput("/join #secret");
  await until(() => texts("#honk").some((t) => t.includes("#secret")));
  expect(texts("#honk").at(-1)).toBe("Can't join #secret: you are banned from it.");
  expect(allTexts().some((t) => t.includes("err_"))).toBe(false);
});

test("a forwarded join says where it went and moves there", async () => {
  await inHonk();
  irc.forward("#old", "#new");
  m.handleInput("/join #old");
  await until(() => m.getSnapshot().active?.buffer === "#new");
  expect(texts("#honk")).toContain("#old forwards to #new, so you are joining #new instead.");
});

test("someone away is said once in the DM, not on every message", async () => {
  await inHonk();
  irc.setAway("alice", "Gone fishing");
  m.handleInput("/msg alice one");
  await until(() => texts("alice").includes("alice is away: Gone fishing"));
  m.handleInput("/msg alice two");
  await until(() => irc.received.some((l) => l.command === "PRIVMSG" && l.params[1] === "two"));
  await irc.synced();
  expect(texts("alice").filter((t) => t.includes("is away"))).toHaveLength(1);
});

test("/away sets you away with one short line and the server's state, and /away alone brings you back", async () => {
  await inHonk();
  m.handleInput("/away out for lunch");
  await until(() => server().away !== undefined);
  expect(irc.received.some((l) => l.command === "AWAY" && l.params[0] === "out for lunch")).toBe(true);
  expect(server().away).toBe("out for lunch");
  expect(texts("#honk").at(-1)).toBe("You are away: out for lunch.");
  m.handleInput("/away");
  await until(() => server().away === undefined);
  expect(texts("#honk").at(-1)).toBe("You are back.");
});

/** The lines the newest client sent, as "AWAY lunch" or "CAP END". */
const lastClientLines = () => {
  const id = irc.received.at(-1)?.client;
  return irc.received.filter((l) => l.client === id).map((l) => [l.command, ...l.params].join(" "));
};

async function reconnectWhileAway(): Promise<void> {
  await inHonk();
  m.handleInput("/away lunch");
  await until(() => server().away !== undefined);
  m.disconnectServer("alpha", "bye");
  await until(() => server().status === "disconnected");
  await m.connectServer("alpha");
  await until(() => allTexts().filter((t) => t === "You are away: lunch.").length === 2);
}

test("after a reconnect you stay away, with no moment back: AWAY goes before CAP END with draft/pre-away (#381)", async () => {
  await reconnectWhileAway();
  const lines = lastClientLines();
  expect(lines.filter((l) => l.startsWith("AWAY"))).toEqual(["AWAY lunch"]);
  expect(lines.indexOf("AWAY lunch")).toBe(lines.indexOf("CAP END") - 1);
  expect(irc.awayOf("goose")).toBe("lunch");
  expect(server().away).toBe("lunch");
});

test("after a reconnect without draft/pre-away, honk sends your away text again after registration", async () => {
  irc.withheldCaps.add("draft/pre-away");
  await reconnectWhileAway();
  const lines = lastClientLines();
  expect(lines.filter((l) => l.startsWith("AWAY"))).toEqual(["AWAY lunch"]);
  expect(lines.indexOf("AWAY lunch")).toBeGreaterThan(lines.indexOf("CAP END"));
  expect(irc.awayOf("goose")).toBe("lunch");
  expect(server().away).toBe("lunch");
});

test("a connect while not away sends no AWAY, also with draft/pre-away", async () => {
  await inHonk();
  await until(() => lastClientLines().includes("CAP END"));
  expect(irc.clientList()[0]?.caps).toContain("draft/pre-away");
  expect(lastClientLines().filter((l) => l.startsWith("AWAY"))).toEqual([]);
  expect(irc.awayOf("goose")).toBeUndefined();
});

test("/notice to a channel shows once in it as your notice, also with echo-message", async () => {
  await inHonk();
  m.handleInput("/notice #honk the build is green");
  await until(() => irc.received.some((l) => l.command === "NOTICE" && l.params[0] === "#honk"));
  const mine = () => findBuffer(server(), "#honk")!.messages.filter((x) => x.text === "the build is green");
  await until(() => mine()[0]?.delivery === undefined);
  await irc.synced();
  expect(mine()).toHaveLength(1);
  expect(mine()[0]).toMatchObject({ kind: "notice", from: "goose", isSelf: true });
  expect(texts(STATUS_BUFFER)).not.toContain("the build is green");
});

test("/notice to a nick shows in the DM with that nick and puts it on screen, as /msg does, not twice in *status", async () => {
  await inHonk();
  irc.join("alice", "#honk");
  m.handleInput("/notice alice ping");
  await until(() => irc.received.some((l) => l.command === "NOTICE" && l.params[0] === "alice"));
  await until(() => findBuffer(server(), "alice")?.messages[0]?.delivery === undefined);
  await irc.synced();
  expect(texts("alice")).toEqual(["ping"]);
  expect(texts(STATUS_BUFFER)).not.toContain("ping");
  expect(m.getSnapshot().active?.buffer).toBe(key("alice"));
});

test("WHOIS shows one fact per line, with the away text once", async () => {
  await inHonk();
  irc.setAway("alice", "Gone fishing");
  m.handleInput("/whois alice");
  await until(() => texts("#honk").some((t) => t.startsWith("alice is on")));
  const lines = texts("#honk").filter((t) => t.startsWith("alice "));
  expect(lines).toEqual([
    "alice is ~alice@fake.host (alice the fake user)",
    "alice is in @#honk",
    "alice is on fake.irc (alpha)",
    "alice is away: Gone fishing",
  ]);
});

test("/whois shows the account, TLS, bot and real host lines an UnrealIRCd sends (#368)", async () => {
  await inHonk();
  irc.setWhoisLines("alice", [
    "378 :is connecting from *@172.18.0.1 172.18.0.1",
    "671 :is using a Secure Connection [TLSv1.3/X25519/TLS_CHACHA20_POLY1305_SHA256]",
    "276 :has client certificate fingerprint 340b8a7331e7ac7f",
    "335 :is a \x02Bot\x02 on Unreal Lab",
    "307 :is identified for this nick",
    "320 :is a Network Service",
  ]);
  m.handleInput("/whois alice");
  await until(() => texts("#honk").includes("alice is a Network Service"));
  expect(texts("#honk").filter((t) => t.startsWith("alice"))).toEqual([
    "alice is ~alice@fake.host (alice the fake user)",
    "alice is in @#honk",
    "alice is on fake.irc (alpha)",
    "alice connects from 172.18.0.1",
    "alice uses a secure connection",
    "alice's certificate fingerprint: 340b8a7331e7ac7f",
    "alice is a bot",
    "alice has identified for this nick",
    "alice is a Network Service",
  ]);
});

test("/topic shows the topic and who set it, even when the topic did not change", async () => {
  await inHonk();
  irc.setTopic("#honk", "Rust talk", "alice");
  await until(() => texts("#honk").includes("alice changed the topic to: Rust talk"));
  m.handleInput("/topic");
  await until(() => texts("#honk").some((t) => t.startsWith("Set by ")));
  expect(texts("#honk").slice(-2)).toEqual([
    "Topic: Rust talk",
    expect.stringMatching(/^Set by alice on \d{4}-\d\d-\d\d \d\d:\d\d$/),
  ]);
});

test("/topic in a channel with no topic says so", async () => {
  await inHonk();
  m.handleInput("/topic");
  await until(() => texts("#honk").includes("No topic is set."));
});

test("/topic -delete sends an empty topic, and the channel then has none (#183)", async () => {
  await inHonk();
  irc.setTopic("#honk", "Rust talk", "alice");
  await until(() => texts("#honk").includes("alice changed the topic to: Rust talk"));
  m.handleInput("/topic -delete");
  await until(() => irc.received.some((l) => l.command === "TOPIC"));
  expect(irc.received.find((l) => l.command === "TOPIC")!.raw).toBe("TOPIC #honk :");
  m.handleInput("/topic");
  await until(() => texts("#honk").includes("No topic is set."));
});

test("a /topic the server refuses does not make a later topic say who set it", async () => {
  await inHonk();
  // A channel Buffer for a channel the server does not have: TOPIC gets 403.
  // "/msg #gone" with no text opens its Buffer and sends nothing.
  m.handleInput("/msg #gone");
  m.setActive("alpha", "#gone");
  m.handleInput("/topic");
  await until(() => irc.received.some((l) => l.command === "TOPIC"));
  await until(() => allTexts().some((t) => t.includes("#gone")));
  irc.sendRaw(":fake.irc 332 $NICK #gone :x");
  irc.sendRaw(":fake.irc 333 $NICK #gone alice 1764338580");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :marker");
  await until(() => texts("#honk").includes("marker"));
  expect(allTexts().some((t) => t.startsWith("Set by"))).toBe(false);
});

test("a /topic reply without a 333 does not make a later topic say who set it", async () => {
  await inHonk();
  irc.setTopic("#honk", "Rust talk", "alice");
  irc.omitTopicWho = true;
  m.handleInput("/topic");
  await until(() => texts("#honk").includes("Topic: Rust talk"));
  irc.omitTopicWho = false;
  // The topic on a later join of the channel, with its 333.
  irc.sendRaw(":fake.irc 332 $NICK #honk :Rust talk");
  irc.sendRaw(":fake.irc 333 $NICK #honk alice 1764338580");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :marker");
  await until(() => texts("#honk").includes("marker"));
  expect(texts("#honk").some((t) => t.startsWith("Set by"))).toBe(false);
});

test("the topic on join shows without who set it", async () => {
  await inHonk();
  irc.setTopic("#rust", "Rust talk", "alice");
  m.handleInput("/join #rust");
  await until(() => texts("#rust").includes("Topic: Rust talk"));
  await irc.synced();
  expect(texts("#rust").some((t) => t.startsWith("Set by"))).toBe(false);
});

test("the topic of a channel the config joins goes in the header, not the chat", async () => {
  // Like opening honk on a Bouncer: every channel is joined again, none by /join.
  irc.setTopic("#honk", "Rust talk", "alice");
  await inHonk();
  await until(() => findBuffer(server(), "#honk")?.topic === "Rust talk");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :marker");
  await until(() => texts("#honk").includes("marker"));
  expect(texts("#honk").some((t) => t.startsWith("Topic:"))).toBe(false);
});

test("a /join of a channel with no topic does not make a later topic look like a join's", async () => {
  await inHonk();
  m.handleInput("/join #empty");
  await until(() => Boolean(findBuffer(server(), "#empty")?.users.length));
  // Unasked, as when another client of yours on a Bouncer asks. honk knows no topic yet.
  irc.sendRaw(":fake.irc 332 $NICK #empty :x");
  await until(() => findBuffer(server(), "#empty")?.topic === "x");
  expect(texts("#empty").some((t) => t.startsWith("Topic:"))).toBe(false);
});

test("/history with nothing older says so", async () => {
  await inHonkWithHistory();
  m.handleInput("/history 5");
  await until(() => texts("#honk").some((t) => t.includes("no older messages")));
  expect(texts("#honk").at(-1)).toBe("The server has no older messages in #honk.");
});

/**
 * Stores alice's lines in #honk before you join, as a store of whole seconds keeps
 * them: old 1..10 a minute before `second`, then `same` at `second`, then new 1..`newer`
 * 5 s after. Then you join #honk, and it waits for the screen's latest 50 Lines.
 */
async function joinAfterOneSecond(same: string[], newer: number): Promise<void> {
  const second = Math.floor(Date.now() / 1000) * 1000 - 60_000;
  const say = (time: number, text: string) => {
    irc.now = () => time;
    irc.say("alice", "#honk", text);
  };
  for (let i = 1; i <= 10; i++) say(second - 60_000, `old ${i}`);
  for (const text of same) say(second, text);
  for (let i = 1; i <= newer; i++) say(second + 5_000, `new ${i}`);
  irc.now = () => Date.now();
  await inHonk();
  await until(() => shown().includes(`new ${newer}`));
}

/** Every line of #honk on screen, History too. */
const shown = () => findBuffer(server(), "#honk")!.messages.map((x) => x.text);

test("/history brings the Lines of the second where the screen begins", async () => {
  // A store of whole seconds: a, b and c share one second. The screen's latest 50
  // begin at c (your JOIN is one of them), so a and b are older but have c's time.
  await joinAfterOneSecond(["a", "b", "c"], 48);
  expect(shown()).not.toContain("a");
  m.handleInput("/history 50");
  await until(() => shown().includes("old 1"));
  const lines = shown().filter((t) => /^(old \d+|[abc]|new \d+)$/.test(t));
  expect(lines).toEqual([
    ...Array.from({ length: 10 }, (_, i) => `old ${i + 1}`),
    "a",
    "b",
    "c",
    ...Array.from({ length: 48 }, (_, i) => `new ${i + 1}`),
  ]);
});

test("/history gets past a second with more Lines on screen than it asks for", async () => {
  // A store of whole seconds: t1..t20 share one second, and the screen begins at t2,
  // so 19 Lines on screen have that time. /history 5 must still bring t1 and older.
  await joinAfterOneSecond(Array.from({ length: 20 }, (_, i) => `t${i + 1}`), 30);
  expect(shown()).not.toContain("t1");
  m.handleInput("/history 5");
  await until(() => shown().includes("t1") || shown().some((t) => t.includes("no older messages")));
  expect(shown().filter((t) => t.startsWith("old ") || t === "t1")).toEqual([
    "old 7",
    "old 8",
    "old 9",
    "old 10",
    "t1",
  ]);
  expect(shown().some((t) => t.includes("no older messages"))).toBe(false);
});

test("/history says so when the server has only the Lines on screen", async () => {
  await inHonkWithHistory();
  irc.say("alice", "#honk", "only line");
  await until(() => texts("#honk").includes("only line"));
  m.handleInput("/history 5");
  await until(() => texts("#honk").some((t) => t.includes("no older messages")));
  expect(texts("#honk").filter((t) => t === "only line")).toHaveLength(1);
});

test("a rejected SASL login is one message that says what to do", async () => {
  irc.rejectSasl = true;
  await connect({ password: "wrong" });
  await until(() => server().status === "error");
  await Bun.sleep(100);
  const errors = findBuffer(server(), "*status")!.messages.filter((x) => x.kind === "error");
  expect(errors.map((x) => x.text)).toEqual([
    "Login failed: the server rejected the account name or password.\nhonk stopped reconnecting.\nCheck the account and password in your config, then start honk again.",
  ]);
});

test("commands offline say how to reconnect", async () => {
  await inHonk();
  m.handleInput("/disconnect");
  await until(() => server().status === "disconnected");
  m.handleInput("/join #x");
  await until(() => texts("#honk").some((t) => t.startsWith("Not connected")));
  expect(texts("#honk").at(-1)).toBe("Not connected to alpha. Type /connect to reconnect.");
});

test("/part and /me in *status say where they work", async () => {
  await inHonk();
  m.setActive("alpha", "*status");
  m.handleInput("/part");
  m.handleInput("/me waves");
  await until(() => texts("*status").some((t) => t.startsWith("Use /me")));
  expect(texts("*status").slice(-2)).toEqual([
    "Use /part inside a channel or DM.",
    "Use /me inside a channel or DM.",
  ]);
});

test("a message the server refuses is marked not sent, even after the PONG", async () => {
  await inHonk();
  irc.join("dave", "#other"); // a channel goose is not in: the fake server answers 404
  m.handleInput("/msg #other hello");
  await until(() => texts("#other").includes("Your message was not sent to #other."));
  await Bun.sleep(200); // the PONG for the PING after the line arrives too
  const sent = findBuffer(server(), "#other")!.messages.find((x) => x.text === "hello");
  expect(sent?.delivery).toBe("failed");
});

test("a line to a DM is delivered when the other person changes nick before the PONG", async () => {
  await inHonk();
  irc.holdEchoes = true;
  irc.ignorePings = true;
  m.handleInput("/msg bob hi");
  // The marker after "hi". An earlier one, such as the marker after the WHO that
  // follows the join, would confirm only the lines before it.
  const isHi = (l: { command: string; params: string[] }) => l.command === "PRIVMSG" && l.params[1] === "hi";
  const markerAfterHi = () => {
    const sent = irc.received.findIndex(isHi);
    return sent === -1 ? undefined : irc.received.slice(sent + 1).find((l) => isMarker(l.raw));
  };
  await until(() => Boolean(markerAfterHi()));
  irc.sendRaw(":bob!b@fake.host NICK bobby");
  await until(() => Boolean(findBuffer(server(), "bobby")));
  irc.sendRaw(`:fake.irc PONG fake.irc :${markerAfterHi()!.params[0]}`);
  const hi = () => findBuffer(server(), "bobby")!.messages.find((x) => x.text === "hi");
  await until(() => hi()?.delivery !== "pending");
  expect(hi()?.delivery).toBeUndefined();
});

test("a nick error stays where you are, not in a DM with that nick", async () => {
  await inHonk();
  irc.join("alice", "#honk");
  m.openDm("alpha", "alice");
  m.setActive("alpha", "#honk");
  m.handleInput("/nick alice");
  await until(() => texts("#honk").includes("The nick alice is taken."));
  expect(texts("alice").some((t) => t.includes("taken"))).toBe(false);
});

test("a SASL login that works says which account", async () => {
  await connect({ password: "right" });
  await until(() => texts("*status").some((t) => t.startsWith("Logged in")));
  expect(texts("*status")).toContain("Logged in to the account goose.");
});

/**
 * Joins #other and waits until fakeircd has answered the history honk fetches on join,
 * so a later failHistoryIn.add("#other") fails only the /history a test types.
 */
async function joinOther(): Promise<void> {
  m.handleInput("/join #other");
  await until(() =>
    irc.received.some((l) => l.command === "CHATHISTORY" && l.params[1] === "#other"),
  );
  await until(() => Boolean(findBuffer(server(), "#other")));
}

test("/history sends a label, and a FAIL for one channel leaves another /history waiting", async () => {
  await inHonk();
  await joinOther();
  irc.failHistoryIn.add("#other");
  // Both requests leave before any reply comes back. The FAIL for #other arrives first.
  m.setActive("alpha", "#other");
  m.handleInput("/history 5");
  m.setActive("alpha", "#honk");
  m.handleInput("/history 5");
  await until(() => texts("#honk").some((t) => t.includes("no older messages")));
  expect(texts("#honk").at(-1)).toBe("The server has no older messages in #honk.");
  // The two /history requests are the last two: LATEST, or BEFORE the Events of the join (#150).
  const sent = irc.received.filter((l) => l.command === "CHATHISTORY");
  expect(sent.slice(-2).every((l) => l.raw.startsWith("@label="))).toBe(true);
});

test("history requests without a label start with the command, not an empty tag section", async () => {
  // The fetch on join never has a label, and /history has one only with labeled-response.
  irc.withheldCaps.add("labeled-response");
  await inHonk();
  m.handleInput("/history 5");
  await until(
    () => irc.received.filter((l) => l.command === "CHATHISTORY" && l.params[1] === "#honk").length >= 2,
  );
  const sent = irc.received.filter((l) => l.command === "CHATHISTORY");
  expect(sent.filter((l) => !l.raw.startsWith("CHATHISTORY "))).toEqual([]);
});

test.each([true, false])(
  "a failed /history shows its error once, where it was typed (labeled-response: %p)",
  async (labeledResponse) => {
    // With a label, the label names the request. Without one, the target in the FAIL does.
    if (!labeledResponse) irc.withheldCaps.add("labeled-response");
    await inHonk();
    await joinOther();
    irc.failHistoryIn.add("#other");
    m.setActive("alpha", "#other");
    m.handleInput("/history 5");
    // You switch away before the FAIL arrives.
    m.setActive("alpha", "#honk");
    await until(() => texts("#other").some((t) => t.startsWith("Could not load history")));
    await irc.synced();
    expect(allTexts().filter((t) => t.startsWith("Could not load history"))).toHaveLength(1);
  },
);

test.each([true, false])(
  "a failed history fetch on join shows its error in that channel (labeled-response: %p)",
  async (labeledResponse) => {
    // The fetch on join never has a label, so only the target says where the error goes.
    if (!labeledResponse) irc.withheldCaps.add("labeled-response");
    await inHonk();
    irc.failHistoryIn.add("#b");
    irc.holdHistoryIn.add("#b");
    m.handleInput("/join #b");
    await until(() =>
      irc.received.some((l) => l.command === "CHATHISTORY" && l.params[1] === "#b"),
    );
    await until(() => Boolean(findBuffer(server(), "#b")));
    // You switch away before the FAIL arrives.
    m.setActive("alpha", "#honk");
    irc.releaseHistory();
    await until(() => allTexts().some((t) => t.startsWith("Could not load history")));
    await irc.synced();
    expect(texts("#b").filter((t) => t.startsWith("Could not load history"))).toHaveLength(1);
    expect(texts("#honk").some((t) => t.startsWith("Could not load history"))).toBe(false);
  },
);

test("an unlabeled FAIL for one channel leaves /history in another channel waiting", async () => {
  irc.withheldCaps.add("labeled-response");
  await inHonkWithHistory();
  irc.holdHistoryIn.add("#honk");
  irc.failHistoryIn.add("#b");
  m.handleInput("/history 5");
  // The history fetch for #b fails while the reply for #honk is held.
  m.handleInput("/join #b");
  await until(() => texts("#b").some((t) => t.startsWith("Could not load history")));
  irc.releaseHistory();
  await until(() => texts("#honk").some((t) => t.includes("no older messages")));
  expect(texts("#honk").at(-1)).toBe("The server has no older messages in #honk.");
});

test("an unlabeled FAIL for a target with no buffer leaves /history elsewhere waiting", async () => {
  irc.withheldCaps.add("labeled-response");
  await inHonkWithHistory();
  irc.holdHistoryIn.add("#honk");
  m.handleInput("/history 5");
  await until(() =>
    irc.received.some((l) => l.command === "CHATHISTORY" && l.params[1] === "#honk"),
  );
  // Like the fetch honk sends on reconnect for a nick that wrote while you were away.
  irc.sendRaw(":fake.irc FAIL CHATHISTORY MESSAGE_ERROR AFTER bob :Messages could not be retrieved");
  await until(() => texts("#honk").some((t) => t.startsWith("Could not load history")));
  irc.releaseHistory();
  await until(() => texts("#honk").some((t) => t.includes("no older messages")));
  expect(texts("#honk").at(-1)).toBe("The server has no older messages in #honk.");
});

test("an unlabeled FAIL for a DM with a nick like a subcommand goes to that DM", async () => {
  irc.withheldCaps.add("labeled-response");
  await inHonk();
  m.openDm("alpha", "after");
  m.setActive("alpha", "#honk");
  irc.sendRaw(":fake.irc FAIL CHATHISTORY MESSAGE_ERROR BEFORE after :Messages could not be retrieved");
  await until(() => allTexts().some((t) => t.startsWith("Could not load history")));
  expect(texts("after").some((t) => t.startsWith("Could not load history"))).toBe(true);
});

test("without labeled-response, a /history with no reply does not put the History of a rejoin above older Lines (#194)", async () => {
  irc.withheldCaps.add("labeled-response");
  await inHonk();
  const chat = () =>
    findBuffer(server(), "#honk")!.messages.filter((x) => x.kind === "message").map((x) => x.text);
  irc.say("alice", "#honk", "before you left");
  await until(() => chat().includes("before you left"));
  // The server never answers this /history, so its request stays.
  irc.ignoreHistory.add("BEFORE");
  m.handleInput("/history 5");
  await until(() => irc.received.some((l) => l.command === "CHATHISTORY" && l.params[0] === "BEFORE"));
  // A kick keeps the Buffer, so its Lines stay on screen for the rejoin.
  irc.kick("alice", "#honk", "goose");
  await until(() => findBuffer(server(), "#honk")!.messages.some((x) => x.text.includes("kicked you")));
  irc.say("alice", "#honk", "while you were out");
  m.handleInput("/join #honk");
  await until(() => chat().includes("while you were out"));
  expect(chat()).toEqual(["before you left", "while you were out"]);
});

test("history plays back without HistServ lines (draft/event-playback)", async () => {
  irc.join("dave", "#honk"); // a JOIN in the history, as Ergo keeps it
  irc.say("dave", "#honk", "hello from before");
  await connect();
  await until(() => findBuffer(server(), "#honk")?.messages.some((x) => x.isHistory) ?? false);
  const req = irc.received.find((l) => l.command === "CAP" && l.params[0] === "REQ");
  expect(req?.params[1]?.split(" ")).toContain("draft/event-playback");
  const history = findBuffer(server(), "#honk")!.messages.filter((x) => x.isHistory);
  expect(history.map((x) => `${x.from}: ${x.text}`)).toEqual(["dave: hello from before"]);
});

test("without draft/event-playback, a HistServ line shows as an Event, not as chat from HistServ", async () => {
  irc.withheldCaps.add("draft/event-playback");
  irc.join("dave", "#honk"); // Ergo plays this back as a PRIVMSG from HistServ
  irc.say("dave", "#honk", "hello from before");
  await connect();
  await until(() => findBuffer(server(), "#honk")?.messages.some((x) => x.text === "hello from before") ?? false);
  const history = findBuffer(server(), "#honk")!.messages.filter((x) => x.isHistory);
  expect(history.map((x) => [x.kind, x.from, x.text])).toEqual([
    ["join", undefined, "dave join"],
    ["message", "dave", "hello from before"],
    ["join", undefined, "goose join"],
  ]);
});

test("someone away with no away text is said once too", async () => {
  await inHonk();
  irc.join("alice", "#honk");
  m.openDm("alpha", "alice");
  m.setActive("alpha", "#honk");
  for (const _ of [1, 2]) {
    irc.sendRaw(":fake.irc 301 $NICK alice");
    await until(() => texts("alice").includes("alice is away."));
  }
  await irc.synced();
  expect(texts("alice").filter((t) => t.startsWith("alice is away"))).toEqual(["alice is away."]);
});

test.each([true, false])(
  "a /history the server failed is not answered by a later history batch (labeled-response: %p)",
  async (labeledResponse) => {
    if (!labeledResponse) irc.withheldCaps.add("labeled-response");
    await inHonk();
    irc.failHistory = true;
    m.handleInput("/history 5");
    await until(() => texts("#honk").some((t) => t.startsWith("Could not load history")));
    irc.failHistory = false;
    // A rejoin on the same connection asks for history on its own, and finds nothing older.
    // Its batch must not be taken as the reply to the /history that failed.
    m.handleInput("/part #honk");
    await until(() => !findBuffer(server(), "#honk"));
    m.handleInput("/join #honk");
    await until(() => irc.received.filter((l) => l.command === "CHATHISTORY").length >= 3);
    await irc.synced();
    expect(texts("#honk").some((t) => t.includes("no older messages"))).toBe(false);
  },
);

test("a WHOIS cut off by a dropped connection does not hide later away replies", async () => {
  await inHonk();
  m.openDm("alpha", "alice");
  m.setActive("alpha", "#honk");
  // The WHOIS starts (311) but the connection drops before it ends (318).
  irc.sendRaw(":fake.irc 311 $NICK alice ~alice fake.host * :alice the fake user");
  await Bun.sleep(100);
  m.handleInput("/disconnect");
  await until(() => server().status === "disconnected");
  m.handleInput("/connect");
  await until(() => server().status === "connected");
  irc.sendRaw(":fake.irc 301 $NICK alice :Gone fishing");
  await until(() => texts("alice").includes("alice is away: Gone fishing"));
});

test("someone away is said again after they write, even with the same text", async () => {
  await inHonk();
  m.openDm("alpha", "alice");
  m.setActive("alpha", "#honk");
  irc.sendRaw(":fake.irc 301 $NICK alice :lunch");
  await until(() => texts("alice").includes("alice is away: lunch"));
  irc.sendRaw(":alice!~alice@fake.host PRIVMSG $NICK :back");
  await until(() => texts("alice").includes("back"));
  irc.sendRaw(":fake.irc 301 $NICK alice :lunch");
  await until(() => texts("alice").filter((t) => t === "alice is away: lunch").length === 2);
});

test("someone away is said again after a reconnect, even with the same text", async () => {
  await inHonk();
  m.openDm("alpha", "alice");
  m.setActive("alpha", "#honk");
  irc.sendRaw(":fake.irc 301 $NICK alice :lunch");
  await until(() => texts("alice").includes("alice is away: lunch"));
  m.handleInput("/disconnect");
  await until(() => server().status === "disconnected");
  m.handleInput("/connect");
  await until(() => server().status === "connected");
  irc.sendRaw(":fake.irc 301 $NICK alice :lunch");
  await until(() => texts("alice").filter((t) => t === "alice is away: lunch").length === 2);
});

/**
 * Matches a numeric reply code as a whole number. A plain includes("437") would
 * also match the random port in "Connecting to 127.0.0.1:43712", and the test
 * would fail now and then.
 */
const numericCode = (code: string) => new RegExp(`\\b${code}\\b`);

test("a nick in use at login is retried with an underscore", async () => {
  irc.join("goose", "#elsewhere");
  await connect();
  await until(() => server().status === "connected");
  expect(server().nick).toBe("goose_");
  expect(allTexts().some((t) => t.includes("err_") || numericCode("433").test(t))).toBe(false);
});

test("a nick the network holds (437) at login is retried like one in use", async () => {
  irc.holdNick("goose");
  await connect();
  await until(() => server().status === "connected");
  expect(server().nick).toBe("goose_");
  expect(allTexts().some((t) => t.includes("err_") || numericCode("437").test(t))).toBe(false);
});

test("717 (they were told you wrote) is an ordinary line, not an error", async () => {
  await inHonk();
  irc.sendRaw(":fake.server 717 $NICK alice :has been informed that you messaged them");
  await until(() => texts("#honk").includes("alice was told that you wrote."));
  const line = findBuffer(server(), "#honk")!.messages.find((x) => x.text === "alice was told that you wrote.");
  expect(line?.kind).toBe("system");
});

test("a line honk cannot handle is shown once in *status, and the connection goes on", async () => {
  await inHonk();
  // Make honk's own line handling throw on one line, like a bug would.
  const raw = m as unknown as { onMessage(handle: unknown, conn: unknown, ev: { line: { msg: { params: string[] } } }): void };
  const onMessage = raw.onMessage.bind(m);
  raw.onMessage = (handle, conn, ev) => {
    if (ev.line.msg.params.at(-1)?.includes("trigger")) throw new Error("cannot handle it");
    onMessage(handle, conn, ev);
  };

  irc.sendRaw(":irc.alpha NOTICE $NICK :trigger");
  irc.sendRaw(":irc.alpha NOTICE $NICK :trigger again");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :still connected");
  await until(() => texts("#honk").includes("still connected"));
  // The same error is reported once per connection, not for every line.
  const reports = texts(STATUS_BUFFER).filter((t) => t.startsWith("A bug in honk:"));
  expect(reports).toHaveLength(1);
  const report = reports[0];
  expect(report).toStartWith("A bug in honk: it could not handle this line from the server (cannot handle it, at ");
  expect(report).toEndWith(":irc.alpha NOTICE goose :trigger"); // after the @time tag
});

test("a bug in showing a line is shown once in *status, and the connection goes on", async () => {
  await inHonk();
  // Make showing one text throw, like a bug would.
  const raw = m as unknown as { pushMessage(serverId: string, buffer: string, msg: { text: string }): void };
  const pushMessage = raw.pushMessage.bind(m);
  raw.pushMessage = (serverId, buffer, msg) => {
    if (msg.text.startsWith("trigger")) throw new Error("cannot show it");
    pushMessage(serverId, buffer, msg);
  };

  irc.sendRaw(":alice!a@host PRIVMSG #honk :trigger");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :trigger again");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :still connected");
  await until(() => texts("#honk").includes("still connected"));
  const reports = texts(STATUS_BUFFER).filter((t) => t.startsWith("A bug in honk:"));
  expect(reports).toHaveLength(1);
  expect(reports[0]).toStartWith("A bug in honk: it could not handle this line from the server (cannot show it, at ");
  expect(reports[0]).toEndWith(":alice!a@host PRIVMSG #honk :trigger");
});

test("another listener on the session that throws is shown in *status, and the connection goes on", async () => {
  await inHonk();
  type Subscribable = { subscribe(fn: (ev: { kind: string; line?: { msg: { params: string[] } } }) => void): void };
  const handles = (m as unknown as { handles: Map<string, { conn?: { session: Subscribable } }> }).handles;
  handles.get("alpha")!.conn!.session.subscribe((ev) => {
    if (ev.kind === "message" && ev.line?.msg.params[1] === "trigger") throw new Error("listener broke");
  });

  irc.sendRaw(":alice!a@host PRIVMSG #honk :trigger");
  irc.sendRaw(":alice!a@host PRIVMSG #honk :still connected");
  await until(() => texts("#honk").includes("still connected"));
  const reports = texts(STATUS_BUFFER).filter((t) => t.startsWith("A bug in honk:"));
  expect(reports).toHaveLength(1);
  expect(reports[0]).toStartWith("A bug in honk: it could not handle the message event (listener broke, at ");
});

test("a bug that hits many lines is reported 5 times at most", async () => {
  await inHonk();
  const raw = m as unknown as { onMessage(handle: unknown, conn: unknown, ev: { line: { msg: { params: string[] } } }): void };
  const onMessage = raw.onMessage.bind(m);
  raw.onMessage = (handle, conn, ev) => {
    const text = ev.line.msg.params.at(-1) ?? "";
    // A different message each time, so each line looks like a new bug.
    if (text.includes("trigger")) throw new Error(`cannot handle ${text.slice(-2)}`);
    onMessage(handle, conn, ev);
  };
  for (let i = 10; i < 20; i++) irc.sendRaw(`:irc.alpha NOTICE $NICK :trigger ${i}`);
  irc.sendRaw(":alice!a@host PRIVMSG #honk :still connected");
  await until(() => texts("#honk").includes("still connected"));
  expect(texts(STATUS_BUFFER).filter((t) => t.startsWith("A bug in honk:"))).toHaveLength(5);
});

test("a click on a channel name joins it once, then only switches to it", async () => {
  await inHonk();
  m.openChannel("alpha", "#rust");
  await until(() => m.getSnapshot().active?.buffer === "#rust");
  m.setActive("alpha", "#honk");
  m.openChannel("alpha", "#RUST"); // channel names match without case
  expect(m.getSnapshot().active?.buffer).toBe(key("#rust"));
  await irc.synced();
  const joins = irc.received.filter((l) => l.command === "JOIN" && l.params[0] === "#rust");
  expect(joins.length).toBe(1);
});

test("a mode change in a channel shows there; one in a channel you are not in does not", async () => {
  await inHonk();
  irc.sendRaw(":alice!a@h MODE #elsewhere +m");
  irc.sendRaw(":alice!a@h MODE #honk +b *!*@spam");
  irc.sendRaw(":irc.lab MODE #honk +nt");
  await until(() => texts("#honk").includes("irc.lab sets +nt"));
  expect(texts("#honk")).toContain("alice sets +b *!*@spam");
  expect(findBuffer(server(), "#elsewhere")).toBeUndefined();
  expect(allTexts().some((t) => t.includes("+m"))).toBe(false);
});

test("an op given in a channel also shows in its user list", async () => {
  await inHonk();
  irc.sendRaw(":ChanServ!s@services MODE #honk +o $NICK");
  await until(() => texts("#honk").includes("ChanServ sets +o goose"));
  expect(findBuffer(server(), "#honk")!.users.find((u) => u.nick === "goose")?.prefix).toBe("@");
  // The line keeps what the chat needs to color it, and the server what the modes mean.
  expect(findBuffer(server(), "#honk")!.messages.at(-1)?.modeChange).toEqual({ by: "ChanServ", args: ["+o", "goose"] });
  expect(server().modeSyntax).toEqual({ prefix: "(ov)@+", chanmodes: "beI,k,l,imnpst" });
});

test("a 005 that changes or takes away PREFIX changes how mode lines are read", async () => {
  await inHonk();
  irc.sendRaw(":irc.lab 005 $NICK PREFIX=(qaohv)~&@%+ CHANMODES=b,k,l,mnt :are supported by this server");
  await until(() => server().modeSyntax?.prefix === "(qaohv)~&@%+");
  expect(server().modeSyntax?.chanmodes).toBe("b,k,l,mnt");
  irc.sendRaw(":irc.lab 005 $NICK -PREFIX :are supported by this server");
  await until(() => server().modeSyntax?.prefix === "(ov)@+");
});

test("a mode on you shows in *status", async () => {
  await inHonk();
  irc.sendRaw(":$NICK!u@h MODE $NICK :+i");
  irc.sendRaw(":irc.lab MODE $NICK :+x");
  await until(() => texts(STATUS_BUFFER).includes("Your modes: +x (set by irc.lab)"));
  expect(texts(STATUS_BUFFER)).toContain("Your modes: +i");
});

test("your modes are kept for the status bar: +i then -i+w leaves w", async () => {
  await inHonk();
  irc.sendRaw(":$NICK!u@h MODE $NICK :+i");
  await until(() => server().userModes === "i");
  irc.sendRaw(":$NICK!u@h MODE $NICK :-i+w");
  await until(() => server().userModes === "w");
  expect(texts(STATUS_BUFFER)).toContain("Your modes: -i+w");
});

test("/umode changes your modes, and /umode alone shows them where you typed it", async () => {
  await inHonk();
  m.handleInput("/umode +iw");
  await until(() => server().userModes === "iw");
  expect(irc.received.some((l) => l.command === "MODE" && l.params.join(" ") === "goose +iw")).toBe(true);
  m.handleInput("/umode");
  await until(() => texts("#honk").includes("Your modes are +iw"));
  expect(texts(STATUS_BUFFER)).not.toContain("Your modes are +iw");
});

test("a 221 you did not ask for, as a Bouncer sends one, shows in *status and sets your modes", async () => {
  await inHonk();
  irc.sendRaw(":irc.lab 221 $NICK +Zi");
  await until(() => texts(STATUS_BUFFER).includes("Your modes are +Zi"));
  expect(server().userModes).toBe("Zi");
  expect(texts("#honk")).not.toContain("Your modes are +Zi");
});

test("your hidden host (396) and a WALLOPS show in *status", async () => {
  await inHonk();
  irc.sendRaw(":irc.lab 396 $NICK user/goose :is now your hidden host");
  irc.sendRaw(":oper!o@h WALLOPS :maintenance at 10:00");
  irc.sendRaw(":irc.lab WALLOPS :Remote CONNECT from oper");
  await until(() => texts(STATUS_BUFFER).includes("Wallops from irc.lab: Remote CONNECT from oper"));
  expect(texts(STATUS_BUFFER)).toContain("Your host is now user/goose");
  expect(texts(STATUS_BUFFER)).toContain("Wallops from oper: maintenance at 10:00");
});

test("a KILL of you shows its reason in *status before the reconnect, and your modes are gone", async () => {
  await inHonk();
  m.handleInput("/umode +w");
  await until(() => server().userModes === "w");
  // Someone else's KILL: a server never sends one, and it would say nothing about you.
  irc.sendRaw(":oper!o@h KILL alice :Killed (flood)");
  irc.sendRaw(":oper!o@h KILL $NICK :Killed (spam)");
  irc.sendRaw("ERROR :Closing Link: 127.0.0.1 (Killed (spam))");
  irc.drop();
  await until(() => texts(STATUS_BUFFER).some((t) => t.startsWith("Reconnecting in")));
  const status = texts(STATUS_BUFFER);
  const killed = status.indexOf("You were killed by oper: Killed (spam)");
  expect(killed).toBeGreaterThan(-1);
  expect(killed).toBeLessThan(status.findIndex((t) => t.startsWith("Reconnecting in")));
  expect(kindOf(STATUS_BUFFER, "You were killed by oper: Killed (spam)")).toBe("error");
  expect(allTexts().some((t) => t.includes("alice") && t.includes("killed"))).toBe(false);
  expect(server().userModes).toBeUndefined();
});

test("a second 001 on the same link, as ZNC sends when its network reconnects, clears your modes", async () => {
  await inHonk();
  m.handleInput("/umode +w");
  await until(() => server().userModes === "w");
  irc.sendRaw(":irc.lab 001 $NICK :Welcome back");
  await until(() => server().userModes === undefined);
});

test("a KILL or WALLOPS a Bouncer plays back is old, so it does not show", async () => {
  await inHonk();
  const old = new Date(Date.now() - 3_600_000).toISOString();
  irc.sendRaw(`@time=${old} :oper!o@h KILL $NICK :Killed (old)`);
  irc.sendRaw(`@time=${old} :oper!o@h WALLOPS :old news`);
  await readUpToHere();
  expect(allTexts().some((t) => t.includes("old"))).toBe(false);
});

test("a channel's modes and creation time show only when you asked for them", async () => {
  await inHonk();
  // A bouncer sends these unasked when it joins the channel again.
  irc.sendRaw(":irc.lab 324 $NICK #honk +ntl 50");
  irc.sendRaw(":irc.lab 329 $NICK #honk 1764338580");
  // Lines come in order: once this one shows, honk has read the two above.
  irc.sendRaw(":alice!a@h PRIVMSG #honk :read up to here");
  await until(() => texts("#honk").includes("read up to here"));
  // fakeircd answers with "324 #honk +nt", and the 329 comes right after it.
  m.handleInput("/raw MODE #honk");
  await until(() => texts("#honk").includes("Modes of #honk: +nt"));
  irc.sendRaw(":irc.lab 329 $NICK #honk 1764338580");
  await until(() => texts("#honk").some((t) => t.startsWith("#honk was created on ")));
  const shown = texts("#honk").filter((t) => t.startsWith("Modes of") || t.includes("was created"));
  expect(shown).toHaveLength(2);
  expect(shown[0]).toBe("Modes of #honk: +nt");
});

const kindOf = (buffer: string, text: string) => findBuffer(server(), buffer)?.messages.find((x) => x.text === text)?.kind;

/** Lines come in order: once this one shows, honk has read every line sent before it. */
async function readUpToHere(): Promise<void> {
  irc.sendRaw(":alice!a@h PRIVMSG #honk :read up to here");
  await until(() => texts("#honk").includes("read up to here"));
}

test("an error honk has no words for (417) shows the server's text as an error where you are", async () => {
  await inHonk();
  irc.sendRaw(":irc.lab 417 $NICK :Input line was too long");
  await until(() => texts("#honk").includes("Input line was too long"));
  expect(kindOf("#honk", "Input line was too long")).toBe("error");
});

test("an error honk has no words for (435) goes to the channel it names", async () => {
  await inHonk();
  m.setActive("alpha", STATUS_BUFFER);
  irc.sendRaw(":irc.lab 435 $NICK gander #honk :Cannot change nickname while banned on channel");
  const line = "gander #honk: Cannot change nickname while banned on channel";
  await until(() => texts("#honk").includes(line));
  expect(kindOf("#honk", line)).toBe("error");
  expect(texts(STATUS_BUFFER)).not.toContain(line);
});

test("an error honk has no words for (480) about a channel with no buffer shows where you are", async () => {
  await inHonk();
  irc.sendRaw(":irc.lab 480 $NICK #busy :Cannot join channel (throttled), try again later");
  await until(() => texts("#honk").includes("#busy: Cannot join channel (throttled), try again later"));
});

test("the 306 and 305 of a /raw AWAY show once each", async () => {
  await inHonk();
  m.handleInput("/raw AWAY :lunch");
  await until(() => server().away !== undefined);
  m.handleInput("/raw AWAY");
  await until(() => server().away === undefined);
  await readUpToHere();
  const away = texts("#honk").filter((t) => /away|back/i.test(t));
  expect(away).toEqual(["You are away.", "You are back."]);
});

test("a reply honk has no words for shows its text as a normal line where you are (/raw TIME)", async () => {
  await inHonk();
  // fakeircd does not answer TIME: the reply comes as a server sends it.
  irc.sendRaw(":irc.lab 391 $NICK irc.lab :Tuesday December 1 2026 -- 12:00:00 +00:00");
  await until(() => texts("#honk").includes("irc.lab: Tuesday December 1 2026 -- 12:00:00 +00:00"));
  expect(kindOf("#honk", "irc.lab: Tuesday December 1 2026 -- 12:00:00 +00:00")).toBe("system");
});

test("a reply honk has no words for, with no channel or DM open, shows in *status", async () => {
  await inHonk();
  m.setActive("alpha", STATUS_BUFFER);
  irc.sendRaw(":irc.lab 391 $NICK irc.lab :Tuesday December 1 2026 -- 12:00:00 +00:00");
  await until(() => texts(STATUS_BUFFER).includes("irc.lab: Tuesday December 1 2026 -- 12:00:00 +00:00"));
});

test("a reply honk already shows in its own words does not also show as the server's text", async () => {
  await inHonk();
  irc.sendRaw(":irc.lab 717 $NICK alice :has been informed that you messaged them");
  irc.sendRaw(":irc.lab 263 $NICK LIST :Server load is temporarily too heavy");
  await readUpToHere();
  expect(texts("#honk").filter((t) => t.includes("alice"))).toEqual(["alice was told that you wrote."]);
  expect(allTexts().some((t) => t.includes("Server load"))).toBe(false);
});

test("the replies every login and JOIN send stay hidden", async () => {
  await inHonk();
  irc.sendRaw(":irc.lab 251 $NICK :There are 3 users and 0 invisible on 1 servers");
  irc.sendRaw(":irc.lab 328 $NICK #honk :https://honk.example");
  await readUpToHere();
  const shown = allTexts().join("\n");
  for (const hidden of ["Welcome to", "Your host is", "created", "fakeircd", "3 users", "https://"]) {
    expect(shown).not.toContain(hidden);
  }
});

test("every WHOIS line shows once in the WHOIS block, in the order it came (#368)", async () => {
  await inHonk();
  // A Solanum WHOIS, with an unknown 379 and a 338 that InspIRCd would send as 378 too.
  for (const line of [
    "311 $NICK alice ~alice 172.18.0.1 * :Alice",
    "312 $NICK alice irc.solanum.lab :honk lab solanum",
    "671 $NICK alice :is using a secure connection [TLSv1.3, TLS_AES_256_GCM_SHA384]",
    "338 $NICK alice 172.18.0.1 :actually using host",
    "379 $NICK alice :is using modes +Zi",
    "378 $NICK alice :is connecting from *@172.18.0.1 172.18.0.1",
    "330 $NICK alice aliceacct :is logged in as",
    "318 $NICK alice :End of /WHOIS list.",
  ]) {
    irc.sendRaw(`:irc.solanum.lab ${line}`);
  }
  await until(() => texts("#honk").includes("alice is logged in as aliceacct"));
  await readUpToHere();
  expect(texts("#honk").filter((t) => t.startsWith("alice "))).toEqual([
    "alice is ~alice@172.18.0.1 (Alice)",
    "alice is on irc.solanum.lab (honk lab solanum)",
    "alice uses a secure connection",
    "alice connects from 172.18.0.1",
    "alice is using modes +Zi",
    "alice is logged in as aliceacct",
  ]);
  expect(allTexts().filter((t) => t.includes("+Zi"))).toHaveLength(1);
});

test("/whois shows that someone is an IRC operator (313)", async () => {
  await inHonk();
  irc.setWhoisLines("alice", ["313 :is an IRC operator"]);
  m.handleInput("/whois alice");
  await until(() => texts("#honk").includes("alice is an IRC operator"));
});

test("/whois shows how long someone has been idle (317)", async () => {
  await inHonk();
  irc.setWhoisLines("alice", ["317 300 1764338580 :seconds idle, signon time"]);
  m.handleInput("/whois alice");
  await until(() => texts("#honk").some((t) => t.startsWith("alice has been idle")));
  expect(texts("#honk")).toContain("alice has been idle 5 minutes");
});

/** The "is in" line of the next WHOIS of alice, which fakeircd answers in full. */
async function nextWhoisChannels(): Promise<string | undefined> {
  const before = texts("#honk").length;
  m.handleInput("/whois alice");
  await until(() => texts("#honk").slice(before).some((t) => t.startsWith("alice is on")));
  return texts("#honk").slice(before).find((t) => t.startsWith("alice is in"));
}

test("a WHOIS cut off by a dropped connection leaves nothing in the next WHOIS of that nick", async () => {
  await inHonk();
  // The WHOIS starts, with a channel, but the connection drops before its 318.
  irc.sendRaw(":fake.irc 311 $NICK alice ~alice fake.host * :alice the fake user");
  irc.sendRaw(":fake.irc 319 $NICK alice :#old");
  await readUpToHere();
  const [first] = irc.clientList();
  irc.drop();
  await until(() => irc.clientList().some((c) => c.id !== first!.id));
  await until(() => server().status === "connected" && Boolean(findBuffer(server(), "#honk")?.users?.length));
  expect(await nextWhoisChannels()).toBe("alice is in @#honk");
});

test("a WHOIS cut off by a new casemapping leaves nothing in the next WHOIS of that nick", async () => {
  await inHonk();
  irc.sendRaw(":fake.irc 311 $NICK alice ~alice fake.host * :alice the fake user");
  irc.sendRaw(":fake.irc 319 $NICK alice :#old");
  // The server names another casemapping (fakeircd's is ascii): the names kept so far may
  // no longer match, so honk forgets the replies still arriving.
  irc.sendRaw(":fake.irc 005 $NICK CASEMAPPING=rfc1459 :are supported by this server");
  await readUpToHere();
  expect(server().casemapping).toBe("rfc1459");
  expect(await nextWhoisChannels()).toBe("alice is in @#honk");
});

test("a 301 with no nick shows nothing", async () => {
  await inHonk();
  irc.sendRaw(":fake.irc 301 $NICK");
  await irc.synced();
  expect(allTexts().some((t) => t.includes("away") || t.includes("bug"))).toBe(false);
});

test("someone away is said in each buffer it goes to, even with the same text", async () => {
  await inHonk();
  irc.sendRaw(":fake.irc 301 $NICK alice :lunch");
  await until(() => texts("#honk").includes("alice is away: lunch"));
  m.openDm("alpha", "alice");
  m.setActive("alpha", "#honk");
  irc.sendRaw(":fake.irc 301 $NICK alice :lunch");
  await until(() => texts("alice").includes("alice is away: lunch"));
});

test("someone away is said once whatever the case of their nick", async () => {
  await inHonk();
  m.openDm("alpha", "alice");
  m.setActive("alpha", "#honk");
  irc.sendRaw(":fake.irc 301 $NICK alice :lunch");
  irc.sendRaw(":fake.irc 301 $NICK Alice :lunch");
  await until(() => texts("alice").includes("alice is away: lunch"));
  await irc.synced();
  expect(allTexts().filter((t) => t.endsWith("is away: lunch"))).toEqual(["alice is away: lunch"]);
});

test("after the answer to your /away, a 306 nobody asked for does not show that text again", async () => {
  await inHonk();
  m.handleInput("/away lunch");
  await until(() => server().away === "lunch");
  // A Bouncer brings you back, and later marks you away again, with no /away typed.
  irc.sendRaw(":fake.irc 305 $NICK :You are no longer marked as being away");
  await until(() => server().away === undefined);
  irc.sendRaw(":fake.irc 306 $NICK :You have been marked as being away");
  await until(() => server().away !== undefined);
  expect(texts("#honk").at(-1)).toBe("You are away.");
});

test("an /away cut off by /disconnect is forgotten: a 306 after the next login does not show its text", async () => {
  await inHonk();
  m.handleInput("/away lunch");
  m.disconnectServer("alpha", "bye");
  await until(() => server().status === "disconnected");
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
  irc.sendRaw(":fake.irc 306 $NICK :You have been marked as being away");
  await until(() => server().away !== undefined);
  expect(server().away).toBe("");
  expect(texts("#honk").at(-1)).toBe("You are away.");
});

test.each([true, false])(
  "away with no text (a 306 nobody asked for) ends at a reconnect: honk sends no AWAY (draft/pre-away: %p)",
  async (preAway) => {
    if (!preAway) irc.withheldCaps.add("draft/pre-away");
    await inHonk();
    irc.sendRaw(":fake.irc 306 $NICK :You have been marked as being away");
    await until(() => server().away === "");
    m.disconnectServer("alpha", "bye");
    await until(() => server().status === "disconnected");
    await m.connectServer("alpha");
    await until(() => irc.received.filter((l) => l.command === "JOIN").length === 2);
    await irc.synced();
    expect(lastClientLines().filter((l) => l.startsWith("AWAY"))).toEqual([]);
    expect(server().away).toBeUndefined();
  },
);
