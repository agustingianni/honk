import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DccChatPeer, DccFileReceiver, DccFileSender } from "../../../dev/fakeircd/dccPeer.ts";
import { until } from "../../../dev/fakeircd/testing.ts";
import { fakeClock } from "../../fakeClock.ts";
import { tempDir } from "../../testTempDir.ts";
import type { DccSettings } from "../../types.ts";
import { MAX_CHAT_LINES_PER_SECOND } from "./chat.ts";
import { DEFAULT_DCC } from "./settings.ts";
import { DEFAULT_TIMEOUTS, type DccTimeouts } from "./transfer.ts";
import { Dcc, OFFER_BURST, OFFER_TTL_MS, OFFER_WINDOW_MS } from "./dcc.ts";

/** A Dcc on a fake clock; `shown` holds each line as it would show. */
function setup(settings: Partial<DccSettings> = {}, timeouts: Partial<DccTimeouts> = {}) {
  const shown: string[] = [];
  /** Each CTCP honk sent: "bob DCC SEND ...". */
  const sent: string[] = [];
  /** Each CTCP reply (NOTICE) honk sent: "bob DCC REJECT ...". */
  const notices: string[] = [];
  /** honk's address on the server connection. */
  const local: { address: string | undefined } = { address: "127.0.0.1" };
  const hosts = new Map<string, string>();
  const downloads = join(tempDir("dcc"), "downloads");
  const clock = fakeClock(1_000_000);
  const dcc = new Dcc(
    {
      show: (_id, text) => void shown.push(text),
      openChat: (_id, nick) => `=${nick}`,
      chatLine: (_id, buffer, from, text, action) => void shown.push(`${buffer} <${from}> ${action ? "* " : ""}${text}`),
      chatNote: (_id, buffer, text) => void shown.push(`${buffer}: ${text}`),
      sendCtcp: (_id, nick, text) => {
        sent.push(`${nick} ${text}`);
        return true;
      },
      sendCtcpReply: (_id, nick, text) => {
        notices.push(`${nick} ${text}`);
        return true;
      },
      localAddress: () => local.address,
      hostOf: (_id, nick) => hosts.get(nick),
      sameNick: (_id, a, b) => a.toLowerCase() === b.toLowerCase(),
    },
    { ...DEFAULT_DCC, downloads, ...settings },
    { ...DEFAULT_TIMEOUTS, connectMs: 2000, idleMs: 2000, ...timeouts },
    clock,
  );
  const run = (...words: string[]) => dcc.command("lab", words).map((l) => l.text);
  return { dcc, shown, sent, notices, local, hosts, clock, downloads, run };
}

/** A file offer from 93.184.216.34 port 5000, of 1200 bytes. */
const NOTES = "SEND notes.txt 1572395042 5000 1200";

const ON = { enabled: true } as const;
const LAN = { enabled: true, allowLan: true } as const;

describe("DCC off (the default)", () => {
  test("an offer only says that DCC is off, and nothing can accept it", () => {
    const { dcc, shown, run } = setup();
    dcc.offer("lab", "bob", NOTES);
    expect(shown).toEqual([
      "bob offered the file notes.txt (1.2 KB) over DCC. DCC is off: accepting would show bob your IP address.\nTo allow it, add this to your config:\n  \"dcc\": { \"enabled\": true }",
    ]);
    expect(run("accept", "1")).toEqual(["DCC is off.\nTo allow it, add this to your config:\n  \"dcc\": { \"enabled\": true }"]);
  });

  test("RESUME and ACCEPT, which answer an offer of yours, show nothing", () => {
    const { dcc, shown } = setup(ON);
    dcc.offer("lab", "bob", "RESUME notes.txt 5000 100");
    dcc.offer("lab", "bob", "ACCEPT notes.txt 5000 100");
    expect(shown).toEqual([]);
  });
});

describe("DCC on: the offer", () => {
  test("waits for /dcc accept, and says what accepting shows", () => {
    const { dcc, shown, run } = setup(ON);
    dcc.offer("lab", "bob", NOTES);
    expect(shown[0]).toContain("bob offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting connects to bob, who then sees your IP address. Type /dcc accept 1");
    expect(run()).toEqual(["1: bob offers the file notes.txt (1.2 KB). /dcc accept 1 or /dcc decline 1"]);
  });

  test("the line shows who sent it, as the server says, and when the host is another address", () => {
    const { dcc, shown, run } = setup(ON);
    dcc.offer("lab", "bob!b@93.184.216.34", NOTES);
    expect(shown.at(-1)).toStartWith("bob (b@93.184.216.34) offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting");
    dcc.offer("lab", "bob!~bob@user/bob", NOTES);
    expect(shown.at(-1)).toStartWith("bob (~bob@user/bob) offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting");
    dcc.offer("lab", "bob!b@203.0.113.50", NOTES);
    expect(shown.at(-1)).toStartWith("bob (b@203.0.113.50) offers the file notes.txt (1.2 KB) from 93.184.216.34, not bob's host. Accepting");
    expect(run()[2]).toBe("3: bob (b@203.0.113.50) offers the file notes.txt (1.2 KB). /dcc accept 3 or /dcc decline 3");
  });

  test("the same address written another way is the sender's host, and a hostile host shows clean", () => {
    const { dcc, shown } = setup(ON);
    dcc.offer("lab", "bob!b@::ffff:93.184.216.34", NOTES);
    expect(shown.at(-1)).not.toContain("not bob's host");
    dcc.offer("lab", "bob!b\x1b[31m@evil\u202Ehost", NOTES);
    expect(shown.at(-1)).toStartWith("bob (b@evilhost) offers");
  });

  test("an offer to a private address is refused, and allowLan allows it", () => {
    const off = setup(ON);
    off.dcc.offer("lab", "bob", "SEND notes.txt 3232235777 5000 1200");
    expect(off.shown).toEqual([
      "honk refused the file notes.txt from bob: 192.168.1.1 is an address on a private network.\nTo allow those, add this to \"dcc\" in your config:\n  \"allowLan\": true",
    ]);
    expect(off.run()).toEqual(["No DCC offers or transfers on this server."]);
    const lan = setup(LAN);
    lan.dcc.offer("lab", "bob", "SEND notes.txt 3232235777 5000 1200");
    expect(lan.run()).toHaveLength(1);
  });

  test("an offer to a low port, to multicast, or passive, is refused", () => {
    const { dcc, shown } = setup(LAN);
    dcc.offer("lab", "a", "SEND x 1572395042 22 1");
    dcc.offer("lab", "b", "CHAT chat 3758096385 5000");
    dcc.offer("lab", "c", "SEND x 1572395042 0 1 7");
    expect(shown).toEqual([
      "honk refused the file x from a: port 22 is below 1024.",
      "honk refused a DCC chat from b: 224.0.0.1 is a reserved, multicast or tunnel address.",
      "honk refused the file x from c: it asks for passive DCC, which honk does not support yet.",
    ]);
  });

  test("an offer with no size, or over maxSizeMB, is refused", () => {
    const { dcc, shown } = setup({ enabled: true, maxSizeMB: 1 });
    dcc.offer("lab", "a", "SEND x 1572395042 5000");
    dcc.offer("lab", "b", `SEND big.iso 1572395042 5000 ${1024 * 1024 + 1}`);
    expect(shown).toEqual([
      "honk refused the file x from a: the offer gives no size, so honk can't limit it.",
      'honk refused the file big.iso from b: it is 1.0 MB, more than the 1 MB that "maxSizeMB" in "dcc" allows.',
    ]);
  });

  test("a flood of offers shows a few lines, then nothing until the window passes", () => {
    const { dcc, shown, clock, run } = setup(ON);
    for (let i = 0; i < 50; i++) dcc.offer("lab", `n${i}`, "SEND x 1572395042 5000 1");
    expect(shown).toHaveLength(OFFER_BURST);
    expect(run()).toHaveLength(OFFER_BURST);
    dcc.offer("other", "z", "SEND x 1572395042 5000 1");
    expect(shown).toHaveLength(OFFER_BURST + 1);
    clock.advance(OFFER_WINDOW_MS);
    dcc.offer("lab", "late", "SEND x 1572395042 5000 1");
    expect(shown).toHaveLength(OFFER_BURST + 2);
  });

  test("an offer you do not answer expires", () => {
    const { dcc, clock, run } = setup(ON);
    dcc.offer("lab", "bob", NOTES);
    clock.advance(OFFER_TTL_MS);
    expect(run("accept", "1")).toEqual(["There is no DCC offer 1 on this server. Type /dcc to see the offers."]);
  });

  test("the nick and the file name show without control characters", () => {
    const { dcc, shown } = setup(ON);
    dcc.offer("lab", "b\x1b[31mob", "SEND \"a\x1b]52;c;eA==\x07\u202Etxt.exe\" 1572395042 5000 1");
    // The file name goes through safeFileName, which removes each control character on
    // its own, so the body of the OSC stays. Safe: no ESC is left.
    expect(shown[0]).toStartWith("bob offers the file a]52;c;eA==txt.exe (1 byte)");
    expect(shown[0]).not.toMatch(/[\x00-\x1f\u202E]/);
  });

  test("a declined offer never connects", async () => {
    const sender = await DccFileSender.start(Buffer.from("hello"));
    const { dcc, run, clock } = setup(LAN);
    dcc.offer("lab", "bob", sender.offer("notes.txt").slice(4));
    expect(run("decline", "1")).toEqual(["Declined DCC offer 1. honk sent nothing to the sender."]);
    expect(run("accept", "1")).toEqual(["There is no DCC offer 1 on this server. Type /dcc to see the offers."]);
    clock.advance(OFFER_TTL_MS);
    await Bun.sleep(50);
    expect(sender.connections).toBe(0);
    sender.stop();
  });
});

describe("DCC on: accepting", () => {
  test("an accept that can't start keeps the offer, so you can try again", async () => {
    const { dcc, run, downloads } = setup(LAN);
    writeFileSync(downloads, "a file where the folder should be");
    dcc.offer("lab", "bob", "SEND notes.txt 2130706433 5000 5");
    expect(run("accept", "1")[0]).toStartWith("Can't save the file from bob:");
    expect(run()).toEqual(["1: bob offers the file notes.txt (5 bytes). /dcc accept 1 or /dcc decline 1"]);
  });

  test("/dcc on another server sees none of this server's offers", () => {
    const { dcc } = setup(ON);
    dcc.offer("lab", "bob", "SEND notes.txt 1572395042 5000 5");
    expect(dcc.command("other", []).map((l) => l.text)).toEqual(["No DCC offers or transfers on this server."]);
    expect(dcc.command("other", ["accept", "1"]).map((l) => l.text)).toEqual([
      "There is no DCC offer 1 on this server. Type /dcc to see the offers.",
    ]);
  });

  test("a peer that floods a chat with lines is cut off", async () => {
    const peer = await DccChatPeer.start();
    const { dcc, shown, run } = setup(LAN);
    dcc.offer("lab", "bob", peer.offer().slice(4));
    run("accept", "1");
    await peer.connected;
    peer.send("spam\r\n".repeat(10_000));
    await until(() => shown.some((l) => l.includes("ended")));
    expect(shown.filter((l) => l === "=bob <bob> spam").length).toBeLessThanOrEqual(MAX_CHAT_LINES_PER_SECOND);
    expect(shown.at(-1)).toBe(`=bob: The DCC chat with bob ended: the other side sent more than ${MAX_CHAT_LINES_PER_SECOND} lines in one second.`);
    peer.stop();
  });

  test("saves the file, renamed if you give a name, and never over another", async () => {
    const sender = await DccFileSender.start(Buffer.from("hello"));
    const { dcc, shown, run, downloads } = setup(LAN);
    dcc.offer("lab", "bob", sender.offer("../../.profile").slice(4));
    expect(shown[0]).toContain("bob offers the file profile (5 bytes) from 127.0.0.1.");
    expect(run("accept", "1", "my", "notes.txt")[0]).toStartWith("Receiving my notes.txt (5 bytes) from bob at 127.0.0.1 port");
    await until(() => shown.some((l) => l.startsWith("Saved")));
    expect(readFileSync(join(downloads, "my notes.txt"), "utf8")).toBe("hello");
    dcc.offer("lab", "bob", sender.offer("my notes.txt").slice(4));
    run("accept", "2");
    await until(() => shown.filter((l) => l.startsWith("Saved")).length === 2);
    expect(readdirSync(downloads).sort()).toEqual(["my notes (1).txt", "my notes.txt"]);
    sender.stop();
  });

  test("the data goes into a .part until the file is whole, and one closed with /dcc close leaves nothing", async () => {
    const silent = await DccFileSender.start(Buffer.from("hello"), { silent: true });
    const { dcc, shown, run, downloads } = setup(LAN);
    dcc.offer("lab", "bob", silent.offer("movie.mkv").slice(4));
    run("accept", "1");
    await until(() => silent.connections === 1);
    // While it runs: the real name is an empty file, and the data goes to the .part.
    expect(readdirSync(downloads).sort()).toEqual(["movie.mkv", "movie.mkv.part"]);
    expect(readFileSync(join(downloads, "movie.mkv"), "utf8")).toBe("");
    run("close", "1");
    await until(() => shown.some((l) => l.includes("did not arrive")));
    expect(readdirSync(downloads)).toEqual([]);
    silent.stop();
  });

  test("a file whose sender stops early leaves nothing", async () => {
    const broken = await DccFileSender.start(Buffer.from("hello world"), { stopAfter: 5 });
    const { dcc, shown, run, downloads } = setup(LAN);
    dcc.offer("lab", "bob", broken.offer("movie.mkv").slice(4));
    run("accept", "1");
    await until(() => shown.some((l) => l.includes("did not arrive")));
    expect(readdirSync(downloads)).toEqual([]);
    broken.stop();
  });

  test("a chat shows the peer's lines and sends yours", async () => {
    const peer = await DccChatPeer.start();
    const { dcc, shown, run } = setup(LAN);
    dcc.offer("lab", "bob", peer.offer().slice(4));
    expect(run("accept", "1")).toEqual([]);
    await peer.connected;
    peer.send("hi \x1b[2Jthere\r\n\x01ACTION waves\x01\r\n\x01VERSION\x01\r\n");
    await until(() => shown.some((l) => l.includes("waves")));
    expect(shown.filter((l) => l.startsWith("=bob <"))).toEqual(["=bob <bob> hi \x1b[2Jthere", "=bob <bob> * waves"]);
    dcc.chatIn("lab", "=bob")!.say("hello\nsecond line");
    await until(() => peer.lines.length > 0);
    expect(peer.lines).toEqual(["hello second line"]);
    peer.close();
    await until(() => shown.some((l) => l.includes("ended")));
    expect(dcc.chatIn("lab", "=bob")).toBeUndefined();
    peer.stop();
  });
});

/** A file named `name` with `size` bytes in a temp folder: its path and data. */
function localFile(name = "notes.txt", size = 1200) {
  const path = join(tempDir("dcc-send"), name);
  const data = new Uint8Array(size).map((_, i) => (i * 31) % 256);
  writeFileSync(path, data);
  return { path, data };
}

/** The fields of the last offer honk sent: [nick, name, address, port, size, token]. */
function lastOffer(sent: string[]): string[] {
  const m = /^(\S+) DCC SEND ("[^"]*"|\S+) (\S+) (\d+) (\d+)(?: (\d+))?$/.exec(sent.at(-1) ?? "");
  if (!m) throw new Error(`no offer in ${JSON.stringify(sent)}`);
  return m.slice(1);
}

/** Active DCC on a free port of 127.0.0.1. */
const ACTIVE = { enabled: true, passive: "never", ports: [0, 0] } as const;

describe("/dcc send", () => {
  test("with DCC off, says so and names the key", () => {
    const { run, sent } = setup();
    expect(run("send", "bob", "/etc/hosts")).toEqual(["DCC is off.\nTo allow it, add this to your config:\n  \"dcc\": { \"enabled\": true }"]);
    expect(sent).toEqual([]);
  });

  test("a folder, a missing file, a channel or a bad nick is refused before any offer", () => {
    const { run, sent } = setup(ACTIVE);
    const dir = tempDir("dcc-send");
    expect(run("send", "bob", dir)).toEqual([`Can't send ${dir}: it is a folder.`]);
    expect(run("send", "bob", join(dir, "nope.txt"))).toEqual([`Can't send ${join(dir, "nope.txt")}: there is no such file.`]);
    expect(run("send", "#rust", localFile().path)[0]).toStartWith("#rust is not a nick.");
    expect(run("send", "=bob", localFile().path)[0]).toStartWith("=bob is not a nick.");
    expect(run("send", "bob\x01", localFile().path)[0]).toStartWith("bob is not a nick.");
    expect(run("send", "bob")).toEqual(["Usage: /dcc send <nick> <file>"]);
    expect(sent).toEqual([]);
  });

  test("active: offers honk's address and port, and the first connection gets the file", async () => {
    const { run, sent, shown } = setup(ACTIVE);
    const { path, data } = localFile("my notes.txt", 300_000);
    expect(run("send", "bob", path)).toEqual([]);
    await until(() => sent.length === 1);
    expect(sent[0]).toMatch(/^bob DCC SEND "my notes.txt" 2130706433 \d+ 300000$/);
    const port = Number(lastOffer(sent)[3]);
    expect(shown.at(-1)).toBe(
      `Offering my notes.txt (293.0 KB) to bob from 127.0.0.1 port ${port}. The offer shows bob your IP address. honk waits 5 minutes for bob to connect. /dcc close 1 cancels it.`,
    );
    expect(run()).toEqual(["1: offering my notes.txt (293.0 KB) to bob, waiting for bob to connect. /dcc close 1 cancels it"]);
    const bob = DccFileReceiver.connect("127.0.0.1", port);
    expect(new Uint8Array(await bob.finished)).toEqual(data);
    await until(() => shown.some((l) => l.startsWith("Sent")));
    expect(shown).toContain("bob connected from 127.0.0.1: sending my notes.txt.");
    expect(shown.at(-1)).toMatch(/^Sent my notes.txt to bob \(293.0 KB, .+\/s\)\.$/);
    expect(run()).toEqual(["No DCC offers or transfers on this server."]);
  });

  test("a file below 64 KB ends with no speed: the time is mostly the connect", async () => {
    const { run, sent, shown } = setup(ACTIVE);
    run("send", "bob", localFile("notes.txt", 25).path);
    await until(() => sent.length === 1);
    await DccFileReceiver.connect("127.0.0.1", Number(lastOffer(sent)[3])).finished;
    await until(() => shown.some((l) => l.startsWith("Sent")));
    expect(shown.at(-1)).toBe("Sent notes.txt to bob (25 bytes).");
  });

  test("a connection from another address than bob's host shows it, and still gets the file", async () => {
    const { run, sent, shown, hosts } = setup(ACTIVE);
    hosts.set("bob", "203.0.113.50");
    run("send", "bob", localFile().path);
    await until(() => sent.length === 1);
    const bob = DccFileReceiver.connect("127.0.0.1", Number(lastOffer(sent)[3]));
    await bob.finished;
    expect(shown).toContain("bob connected from 127.0.0.1, not bob's host 203.0.113.50: sending notes.txt.");
    // A cloak is no address: nothing to compare.
    hosts.set("bob", "user/bob");
    run("send", "bob", localFile().path);
    await until(() => sent.length === 2);
    await DccFileReceiver.connect("127.0.0.1", Number(lastOffer(sent)[3])).finished;
    expect(shown).toContain("bob connected from 127.0.0.1: sending notes.txt.");
  });

  test("nobody connecting ends the offer after the wait", async () => {
    const { run, sent, shown } = setup(ACTIVE, { offerMs: 100 });
    run("send", "bob", localFile().path);
    await until(() => shown.some((l) => l.includes("was not sent")));
    expect(shown.at(-1)).toBe("notes.txt was not sent to bob: nobody connected in 0 seconds.");
    const late = DccFileReceiver.connect("127.0.0.1", Number(lastOffer(sent)[3]));
    expect((await late.finished).length).toBe(0);
  });

  test("/dcc close cancels a waiting offer, and a transfer on its way", async () => {
    const { run, sent, shown, notices } = setup(ACTIVE);
    run("send", "bob", localFile("my notes.txt").path);
    await until(() => sent.length === 1);
    expect(run("close", "1")).toEqual([]);
    expect(shown.at(-1)).toBe("my notes.txt was not sent to bob: you closed it.");
    // bob's client stops showing the offer. The name without quotes, as irssi and mIRC send it.
    expect(notices).toEqual(["bob DCC REJECT SEND my notes.txt"]);
    run("send", "bob", localFile("big.bin", 10_000_000).path);
    await until(() => sent.length === 2);
    const bob = DccFileReceiver.connect("127.0.0.1", Number(lastOffer(sent)[3]), { stall: true });
    // Any percent below 100: bob reads nothing, but the socket buffers still take some
    // of the file, and on Linux they can hold more than 1% (95 KB) of it.
    await until(() => /^2: sending big\.bin to bob, \d\d?% of 9\.5 MB/.test(run()[0] ?? ""));
    run("close", "2");
    expect(shown.at(-1)).toBe("big.bin was not sent to bob: you closed it.");
    // bob sees the connection close: no REJECT.
    expect(notices).toHaveLength(1);
    expect(bob.bytes).toBeLessThan(10_000_000);
    bob.stop();
  });

  test("/dcc close before the offer went out sends no REJECT", async () => {
    const { run, sent, notices } = setup(ACTIVE);
    run("send", "bob", localFile().path);
    // honk is still looking for a port: no offer yet.
    run("close", "1");
    await Bun.sleep(50);
    expect(sent).toEqual([]);
    expect(notices).toEqual([]);
  });

  test("/dcc close of a passive offer sends a REJECT too", () => {
    const { run, notices } = setup({ enabled: true, passive: "always" });
    run("send", "bob", localFile().path);
    run("close", "1");
    expect(notices).toEqual(["bob DCC REJECT SEND notes.txt"]);
  });

  test("the path keeps its spaces, and may be in quotes", async () => {
    const { dcc, sent } = setup(ACTIVE);
    const { path } = localFile("my  notes.txt");
    dcc.command("lab", ["send", "bob", ...path.split(/\s+/)], `send bob ${path}`);
    await until(() => sent.length === 1);
    dcc.command("lab", ["send", "bob", `"${path}"`], `send bob "${path}"`);
    await until(() => sent.length === 2);
    expect(sent.map((s) => s.split(" ")[3])).toEqual(['"my', '"my']);
    expect(sent[0]).toContain('"my notes.txt"');
  });

  test("a DCC REJECT of a long name ends the offer too", async () => {
    const { dcc, run, sent, shown } = setup(ACTIVE);
    const long = `${"x".repeat(120)}.txt`;
    run("send", "bob", localFile(long).path);
    await until(() => sent.length === 1);
    dcc.reject("lab", "bob!b@h", `REJECT SEND ${long}`);
    expect(shown.at(-1)).toEndWith("was not sent to bob: bob declined it.");
  });

  test("a DCC REJECT from bob ends the offer", async () => {
    const { dcc, run, sent, shown } = setup(ACTIVE);
    run("send", "bob", localFile().path);
    await until(() => sent.length === 1);
    dcc.reject("lab", "carol!c@h", "REJECT SEND notes.txt");
    dcc.reject("lab", "bob!b@h", "REJECT SEND other.txt");
    expect(run()).toHaveLength(1);
    dcc.reject("lab", "Bob!b@h", "REJECT SEND notes.txt");
    expect(shown.at(-1)).toBe("notes.txt was not sent to bob: bob declined it.");
  });

  test("passive: a private address offers port 0 and a token, and bob's answer makes honk connect", async () => {
    const { dcc, run, sent, shown, local } = setup({ enabled: true, allowLan: true });
    local.address = "192.168.1.5";
    const { path, data } = localFile();
    expect(run("send", "bob", path)).toEqual([
      "Offering notes.txt (1.2 KB) to bob by passive DCC, since your address 192.168.1.5 is private: bob listens, and honk connects to bob, who then sees your IP address. honk waits 5 minutes for bob's answer. /dcc close 1 cancels it.",
    ]);
    const [, , address, port, size, token] = lastOffer(sent);
    expect([address, port, size]).toEqual(["3232235781", "0", "1200"]);
    expect(token).toMatch(/^\d+$/);
    expect(run()).toEqual(["1: offering notes.txt (1.2 KB) to bob, waiting for bob's answer. /dcc close 1 cancels it"]);
    const bob = await DccFileReceiver.listen();
    dcc.offer("lab", "bob!b@h", bob.answer("notes.txt", 1200, token!).slice(4));
    expect(new Uint8Array(await bob.finished)).toEqual(data);
    await until(() => shown.some((l) => l.startsWith("Sent")));
    expect(shown).toContain("bob answered: connecting to 127.0.0.1 port " + bob.port + "...");
    expect(shown).toContain("Connected to bob: sending notes.txt.");
    bob.stop();
  });

  test("passive: only bob's live answer with honk's token, to an allowed address, makes honk connect", async () => {
    const { dcc, run, sent, shown, local } = setup({ enabled: true, passive: "always" });
    local.address = "192.168.1.5";
    run("send", "bob", localFile().path);
    const token = lastOffer(sent)[5]!;
    const bob = await DccFileReceiver.listen();
    // Another nick with the token, and bob with another token: an offer like any other.
    dcc.offer("lab", "carol!c@h", bob.answer("notes.txt", 1200, token).slice(4));
    dcc.offer("lab", "bob!b@h", bob.answer("notes.txt", 1200, String(Number(token) + 1)).slice(4));
    // On another server: nothing.
    dcc.offer("other", "bob!b@h", bob.answer("notes.txt", 1200, token).slice(4));
    await Bun.sleep(50);
    expect(bob.connections).toBe(0);
    expect(run()[0]).toStartWith("1: offering notes.txt");
    // bob's answer to an address on the LAN, without allowLan: refused, and the offer ends.
    dcc.offer("lab", "bob!b@h", bob.answer("notes.txt", 1200, token).slice(4));
    expect(shown.at(-1)).toBe(
      "notes.txt was not sent to bob: honk refused bob's answer: 127.0.0.1 is this computer.\nTo allow those, add this to \"dcc\" in your config:\n  \"allowLan\": true",
    );
    expect(bob.connections).toBe(0);
    bob.stop();
  });

  test("passive: an answer to a port below 1024 or to a reserved address is refused", () => {
    const { dcc, run, sent, shown } = setup({ enabled: true, allowLan: true, passive: "always" });
    run("send", "bob", localFile().path);
    dcc.offer("lab", "bob", `SEND notes.txt 2130706433 22 1200 ${lastOffer(sent)[5]}`);
    expect(shown.at(-1)).toBe("notes.txt was not sent to bob: honk refused bob's answer: port 22 is below 1024.");
    run("send", "bob", localFile().path);
    dcc.offer("lab", "bob", `SEND notes.txt 169.254.169.254 5000 1200 ${lastOffer(sent)[5]}`);
    expect(shown.at(-1)).toContain("169.254.169.254 is a link-local address");
  });

  test("the offer holds nothing but the cleaned name of the file", async () => {
    const { run, sent } = setup(ACTIVE);
    run("send", "bob", localFile("a\x01b\u202Ec \"d\".txt").path);
    await until(() => sent.length === 1);
    expect(sent[0]).toMatch(/^bob DCC SEND "abc d.txt" 2130706433 \d+ 1200$/);
  });
});
