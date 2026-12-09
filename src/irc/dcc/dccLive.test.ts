import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DccChatPeer, DccFileReceiver, DccFileSender } from "../../../dev/fakeircd/dccPeer.ts";
import { FakeIrcd } from "../../../dev/fakeircd/server.ts";
import { until } from "../../../dev/fakeircd/testing.ts";
import { tempDir } from "../../testTempDir.ts";
import type { DccSettings } from "../../types.ts";
import { IrcManager } from "../manager.ts";
import { DEFAULT_DCC } from "./settings.ts";
import { DEFAULT_TIMEOUTS } from "./transfer.ts";
import { findBuffer } from "../buffers.ts";
import { at } from "../../testFixtures.ts";

/**
 * Two clients on one FakeIrcd: goose (honk, which receives) and bob (another honk,
 * which sends the offer with /ctcp). The file and the chat come from a DCC peer on
 * 127.0.0.1, as bob's client would listen, so goose needs "allowLan".
 */
describe("DCC between two clients through fakeircd", () => {
  let irc: FakeIrcd;
  let goose: IrcManager;
  let bob: IrcManager;
  let downloads: string;

  const server = (m: IrcManager) => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
  const texts = (m: IrcManager, buffer: string) => findBuffer(server(m), buffer)?.messages.map((x) => x.text) ?? [];
  const all = (m: IrcManager) => Object.values(server(m).buffers).flatMap((b) => b.messages.map((x) => x.text));

  async function connect(nick: string, dcc?: Partial<DccSettings>, offerMs?: number): Promise<IrcManager> {
    // A scratch config file, which /ignore writes to.
    const configPath = join(tempDir("dcc-config"), "config.json");
    writeFileSync(configPath, '{ "servers": [ { "id": "alpha", "host": "127.0.0.1" } ] }\n');
    const m = new IrcManager({
      configPath,
      ...(dcc ? { dcc: { ...DEFAULT_DCC, downloads, ...dcc }, dccTimeouts: { ...DEFAULT_TIMEOUTS, connectMs: 2000, idleMs: 2000, ...(offerMs ? { offerMs } : {}) } } : {}),
    });
    m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick, channels: [], autoConnect: false });
    await m.connectServer("alpha");
    await until(() => server(m).status === "connected" && server(m).nick === nick);
    m.setActive("alpha", "*status");
    return m;
  }

  beforeEach(async () => {
    downloads = join(tempDir("dcc-live"), "downloads");
    irc = await FakeIrcd.start({ network: "alpha" });
    goose = await connect("goose", { enabled: true, allowLan: true });
    bob = await connect("bob");
  });

  afterEach(async () => {
    goose.disconnectAll();
    bob.disconnectAll();
    await irc.stop();
  });

  test("a file goes from bob to goose after goose accepts it", async () => {
    const data = new Uint8Array(300_000).map((_, i) => (i * 7) % 256);
    const sender = await DccFileSender.start(data);
    bob.handleInput(`/ctcp goose ${sender.offer("notes.bin")}`);
    await until(() => texts(goose, "*status").some((t) => /^bob \(.+@.+\) offers the file notes.bin \(.+\) from 127.0.0.1\. /.test(t)));
    expect(sender.connections).toBe(0);
    goose.handleInput("/dcc accept 1");
    await until(() => texts(goose, "*status").some((t) => t.startsWith("Saved notes.bin from bob")));
    expect(new Uint8Array(readFileSync(join(downloads, "notes.bin")))).toEqual(data);
    expect(sender.connections).toBe(1);
    sender.stop();
  });

  test("a chat opens =bob, shows bob's lines and sends goose's", async () => {
    const peer = await DccChatPeer.start();
    bob.handleInput(`/ctcp goose ${peer.offer()}`);
    await until(() => texts(goose, "*status").some((t) => /^bob \(.+@.+\) offers a DCC chat/.test(t)));
    goose.handleInput("/dcc accept 1");
    await peer.connected;
    expect(goose.getSnapshot().active).toEqual(at("alpha", "=bob"));
    expect(findBuffer(server(goose), "=bob")?.kind).toBe("dcc");
    peer.send("hi goose\r\n");
    await until(() => texts(goose, "=bob").includes("hi goose"));
    // A line of the peer is for you, as in a DM: it notifies.
    expect(findBuffer(server(goose), "=bob")!.messages.find((x) => x.text === "hi goose")?.toYou).toBe(true);
    goose.handleInput("hello bob");
    goose.handleInput("/me waves");
    await until(() => peer.lines.length === 2);
    expect(peer.lines).toEqual(["hello bob", "\x01ACTION waves\x01"]);
    // Your own lines show in =bob too, under your nick.
    const own = findBuffer(server(goose), "=bob")!.messages.filter((x) => x.isSelf);
    expect(own.map((x) => [x.kind, x.from, x.text])).toEqual([
      ["message", "goose", "hello bob"],
      ["action", "goose", "waves"],
    ]);
    // The server can't put a line in the chat, nor did the chat lines go through it.
    irc.sendRaw(":=bob!x@fake.host PRIVMSG goose :fake line");
    irc.sendRaw(":carol!c@fake.host PRIVMSG goose :done");
    await until(() => texts(goose, "carol").includes("done"));
    expect(texts(goose, "=bob")).not.toContain("fake line");
    expect(texts(bob, "goose")).toEqual([]);
    // /msg to a DCC chat name is refused, and /history has nothing to ask.
    goose.handleInput("/msg =bob hi");
    goose.handleInput("/history");
    await until(() => texts(goose, "=bob").at(-1)?.startsWith("A DCC chat goes") === true);
    expect(texts(goose, "=bob").slice(-2)).toEqual([
      "=bob is a DCC chat: type in its buffer to talk there.",
      "A DCC chat goes straight between two people: no server keeps its history.",
    ]);
    peer.close();
    await until(() => texts(goose, "=bob").some((t) => t.startsWith("The DCC chat with bob ended")));
    goose.handleInput("still there?");
    await until(() => texts(goose, "=bob").at(-1) === "This DCC chat has ended. Accept a new offer to chat again.");
    peer.stop();
  });

  test("an offer in a History batch, or played back with an old time, is never acceptable", async () => {
    const sender = await DccFileSender.start(Buffer.from("x"));
    irc.sendRaw("BATCH +h1 chathistory goose");
    irc.sendRaw(`@batch=h1;time=2026-12-01T14:00:00.000Z :bob!b@fake.host PRIVMSG goose :\x01${sender.offer("old.txt")}\x01`);
    irc.sendRaw("BATCH -h1");
    const old = new Date(Date.now() - 3_600_000).toISOString();
    irc.sendRaw(`@time=${old} :bob!b@fake.host PRIVMSG goose :\x01${sender.offer("old2.txt")}\x01`);
    irc.sendRaw(":carol!c@fake.host PRIVMSG goose :done");
    await until(() => texts(goose, "carol").includes("done"));
    expect(all(goose).some((t) => t.includes("old"))).toBe(false);
    goose.handleInput("/dcc");
    await until(() => texts(goose, "*status").at(-1) === "No DCC offers or transfers on this server.");
    sender.stop();
  });

  test("an offer from someone you ignore for ctcp shows nothing, and /dcc does not list it", async () => {
    const sender = await DccFileSender.start(Buffer.from("x"));
    goose.handleInput("/ignore bob ctcp");
    await until(() => texts(goose, "*status").some((t) => t.startsWith("Ignoring bob")));
    bob.handleInput(`/ctcp goose ${sender.offer("notes.txt")}`);
    irc.sendRaw(":carol!c@fake.host PRIVMSG goose :done");
    await until(() => texts(goose, "carol").includes("done"));
    expect(all(goose).some((t) => t.includes("notes.txt"))).toBe(false);
    goose.handleInput("/dcc");
    await until(() => texts(goose, "*status").at(-1) === "No DCC offers or transfers on this server.");
    // With "msgs" only, the offer (a CTCP) still shows.
    goose.handleInput("/ignore bob msgs");
    bob.handleInput(`/ctcp goose ${sender.offer("notes.txt")}`);
    await until(() => texts(goose, "*status").some((t) => /^bob \(.+@.+\) offers the file notes.txt/.test(t)));
    expect(sender.connections).toBe(0);
    sender.stop();
  });

  test("with DCC off, the offer only says so", async () => {
    const sender = await DccFileSender.start(Buffer.from("x"));
    goose.handleInput("/ctcp bob " + sender.offer("notes.txt"));
    await until(() => texts(bob, "*status").some((t) => t.includes("DCC is off")));
    expect(texts(bob, "*status").find((t) => t.includes("DCC is off"))).toStartWith("goose offered the file notes.txt (1 byte) over DCC.");
    bob.handleInput("/dcc accept 1");
    await until(() => texts(bob, "*status").at(-1)?.startsWith("DCC is off.\nTo allow it") === true);
    await Bun.sleep(50);
    expect(sender.connections).toBe(0);
    sender.stop();
  });

  /** A file of `size` bytes to send: its path and data. */
  function localFile(name: string, size: number) {
    const path = join(tempDir("dcc-send"), name);
    const data = new Uint8Array(size).map((_, i) => (i * 11) % 256);
    writeFileSync(path, data);
    return { path, data };
  }

  /** The DCC offers goose sent bob, as the server got them: the CTCP text. */
  const offersToBob = () =>
    irc.received.filter((l) => l.command === "PRIVMSG" && l.params[0] === "bob" && l.params[1]?.startsWith("\x01DCC SEND")).map((l) => l.params[1]!.slice(1, -1));

  test("goose sends a file to bob with /dcc send, and bob accepts it (active DCC)", async () => {
    const sender = await connect("sender", { enabled: true, passive: "never", ports: [0, 0] });
    const { path, data } = localFile("report.bin", 400_000);
    sender.handleInput(`/dcc send bob ${path}`);
    await until(() => texts(sender, "*status").some((t) => t.startsWith("Offering report.bin (390.6 KB) to bob from 127.0.0.1 port ")));
    // bob is a honk with DCC off: the offer only says so.
    await until(() => texts(bob, "*status").some((t) => t.startsWith("sender offered the file report.bin (390.6 KB) over DCC. DCC is off")));
    // goose has DCC on, with allowLan: it accepts the file of a sender on 127.0.0.1.
    sender.handleInput(`/dcc send goose ${path}`);
    await until(() => texts(goose, "*status").some((t) => /^sender \(.+\) offers the file report.bin \(390.6 KB\) from 127.0.0.1\. /.test(t)));
    goose.handleInput("/dcc accept 1");
    await until(() => texts(goose, "*status").some((t) => t.startsWith("Saved report.bin from sender")));
    expect(new Uint8Array(readFileSync(join(downloads, "report.bin")))).toEqual(data);
    await until(() => texts(sender, "*status").some((t) => t.startsWith("Sent report.bin to goose (390.6 KB, ")));
    expect(texts(sender, "*status")).toContain("goose connected from 127.0.0.1: sending report.bin.");
    sender.handleInput("/dcc close 1");
    sender.disconnectAll();
  });

  test("goose sends a file by passive DCC, and connects to bob's answer", async () => {
    // 127.0.0.1 is a private address: passive, with "auto".
    const sender = await connect("sender", { enabled: true, allowLan: true });
    const { path, data } = localFile("notes.txt", 5000);
    sender.handleInput(`/dcc send bob ${path}`);
    await until(() => texts(sender, "*status").some((t) => t.startsWith("Offering notes.txt (4.9 KB) to bob by passive DCC, since your address 127.0.0.1 is private")));
    await until(() => offersToBob().length === 1);
    const [name, address, port, size, token] = offersToBob()[0]!.split(" ").slice(2);
    expect([name, address, port, size]).toEqual(["notes.txt", "2130706433", "0", "5000"]);
    const receiver = await DccFileReceiver.listen();
    // An answer played back from history is old: honk does not connect.
    irc.sendRaw("BATCH +h1 chathistory sender");
    irc.sendRaw(`@batch=h1;time=2026-12-01T14:00:00.000Z :bob!b@fake.host PRIVMSG sender :\x01${receiver.answer("notes.txt", 5000, token!)}\x01`);
    irc.sendRaw("BATCH -h1");
    // Nor to carol's answer with the same token.
    irc.sendRaw(`:carol!c@fake.host PRIVMSG sender :\x01${receiver.answer("notes.txt", 5000, token!)}\x01`);
    await until(() => texts(sender, "*status").some((t) => t.startsWith("carol (c@fake.host) offers the file notes.txt")));
    expect(receiver.connections).toBe(0);
    // bob's live answer.
    bob.handleInput(`/ctcp sender ${receiver.answer("notes.txt", 5000, token!)}`);
    expect(new Uint8Array(await receiver.finished)).toEqual(data);
    await until(() => texts(sender, "*status").some((t) => t === "Sent notes.txt to bob (4.9 KB)."));
    expect(texts(sender, "*status")).toContain(`bob answered: connecting to 127.0.0.1 port ${receiver.port}...`);
    expect(texts(sender, "*status")).toContain("Connected to bob: sending notes.txt.");
    receiver.stop();
    sender.disconnectAll();
  });

  test("an offer nobody takes ends after the wait, and /dcc close cancels one", async () => {
    const sender = await connect("sender", { enabled: true, passive: "never", ports: [0, 0] }, 200);
    sender.handleInput(`/dcc send bob ${localFile("a.txt", 10).path}`);
    await until(() => texts(sender, "*status").at(-1) === "a.txt was not sent to bob: nobody connected in 0 seconds.");
    sender.handleInput(`/dcc send bob ${localFile("b.txt", 10).path}`);
    await until(() => texts(sender, "*status").some((t) => t.startsWith("Offering b.txt")));
    sender.handleInput("/dcc close 2");
    await until(() => texts(sender, "*status").at(-1) === "b.txt was not sent to bob: you closed it.");
    // bob's client is told, so it stops showing the offer.
    await until(() => irc.received.some((l) => l.command === "NOTICE" && l.params[0] === "bob" && l.params[1] === "\x01DCC REJECT SEND b.txt\x01"));
    sender.disconnectAll();
  });
});
