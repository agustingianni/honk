import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DccChatPeer, DccFileSender } from "../../../dev/fakeircd/dccPeer.ts";
import { until } from "../../../dev/fakeircd/testing.ts";
import { fakeClock } from "../../fakeClock.ts";
import { tempDir } from "../../testTempDir.ts";
import type { DccSettings } from "../../types.ts";
import { MAX_CHAT_LINES_PER_SECOND } from "./chat.ts";
import { DEFAULT_DCC } from "./settings.ts";
import { Dcc, OFFER_BURST, OFFER_TTL_MS, OFFER_WINDOW_MS } from "./dcc.ts";

/** A Dcc on a fake clock; `shown` holds each line as it would show. */
function setup(settings: Partial<DccSettings> = {}) {
  const shown: string[] = [];
  const downloads = join(tempDir("dcc"), "downloads");
  const clock = fakeClock(1_000_000);
  const dcc = new Dcc(
    {
      show: (_id, text) => void shown.push(text),
      openChat: (_id, nick) => `=${nick}`,
      chatLine: (_id, buffer, from, text, action) => void shown.push(`${buffer} <${from}> ${action ? "* " : ""}${text}`),
      chatNote: (_id, buffer, text) => void shown.push(`${buffer}: ${text}`),
    },
    { ...DEFAULT_DCC, downloads, ...settings },
    { connectMs: 2000, idleMs: 2000 },
    clock,
  );
  const run = (...words: string[]) => dcc.command("lab", words).map((l) => l.text);
  return { dcc, shown, clock, downloads, run };
}

const ON = { enabled: true } as const;
const LAN = { enabled: true, allowLan: true } as const;

describe("DCC off (the default)", () => {
  test("an offer only says that DCC is off, and nothing can accept it", () => {
    const { dcc, shown, run } = setup();
    dcc.offer("lab", "bob", "SEND notes.txt 1572395042 5000 1200");
    expect(shown).toEqual([
      'bob offered the file notes.txt (1.2 KB) over DCC. DCC is off: accepting would show bob your IP address. To allow it, set "dcc": { "enabled": true } in your config.',
    ]);
    expect(run("accept", "1")).toEqual(['DCC is off. To allow it, set "dcc": { "enabled": true } in your config.']);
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
    dcc.offer("lab", "bob", "SEND notes.txt 1572395042 5000 1200");
    expect(shown[0]).toContain("bob offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting connects to bob, who then sees your IP address. Type /dcc accept 1");
    expect(run()).toEqual(["1: bob offers the file notes.txt (1.2 KB). /dcc accept 1 or /dcc decline 1"]);
  });

  test("the line shows who sent it, as the server says, and when the host is another address", () => {
    const { dcc, shown, run } = setup(ON);
    const offer = "SEND notes.txt 1572395042 5000 1200"; // 93.184.216.34
    dcc.offer("lab", "bob", offer, "bob!b@93.184.216.34");
    expect(shown.at(-1)).toStartWith("bob (b@93.184.216.34) offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting");
    dcc.offer("lab", "bob", offer, "bob!~bob@user/bob");
    expect(shown.at(-1)).toStartWith("bob (~bob@user/bob) offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting");
    dcc.offer("lab", "bob", offer, "bob!b@203.0.113.50");
    expect(shown.at(-1)).toStartWith("bob (b@203.0.113.50) offers the file notes.txt (1.2 KB) from 93.184.216.34, not bob's host. Accepting");
    expect(run()[2]).toBe("3: bob (b@203.0.113.50) offers the file notes.txt (1.2 KB). /dcc accept 3 or /dcc decline 3");
  });

  test("the same address written another way is the sender's host, and a hostile host shows clean", () => {
    const { dcc, shown } = setup(ON);
    dcc.offer("lab", "bob", "SEND notes.txt 1572395042 5000 1200", "bob!b@::ffff:93.184.216.34");
    expect(shown.at(-1)).not.toContain("not bob's host");
    dcc.offer("lab", "bob", "SEND notes.txt 1572395042 5000 1200", "bob!b\x1b[31m@evil\u202Ehost");
    expect(shown.at(-1)).toStartWith("bob (b[31m@evilhost) offers");
  });

  test("an offer to a private address is refused, and allowLan allows it", () => {
    const off = setup(ON);
    off.dcc.offer("lab", "bob", "SEND notes.txt 3232235777 5000 1200");
    expect(off.shown).toEqual([
      'honk refused the file notes.txt from bob: 192.168.1.1 is an address on a private network. To allow those, set "allowLan": true in "dcc" in your config.',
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
    dcc.offer("lab", "bob", "SEND notes.txt 1572395042 5000 1200");
    clock.advance(OFFER_TTL_MS);
    expect(run("accept", "1")).toEqual(["There is no DCC offer 1 on this server. Type /dcc to see the offers."]);
  });

  test("the nick and the file name show without control characters", () => {
    const { dcc, shown } = setup(ON);
    dcc.offer("lab", "b\x1b[31mob", "SEND \"a\x1b]52;c;eA==\x07\u202Etxt.exe\" 1572395042 5000 1");
    expect(shown[0]).toStartWith("b[31mob offers the file a]52;c;eA==txt.exe (1 byte)");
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

  test("the data goes into a .part until the file is whole, and a stopped one leaves nothing", async () => {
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

    const broken = await DccFileSender.start(Buffer.from("hello world"), { stopAfter: 5 });
    dcc.offer("lab", "bob", broken.offer("movie.mkv").slice(4));
    run("accept", "2");
    await until(() => shown.filter((l) => l.includes("did not arrive")).length === 2);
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
