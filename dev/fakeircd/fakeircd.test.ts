import { afterEach, describe, expect, test } from "bun:test";
import { connect, type Socket } from "node:net";
import { IrcManager } from "../../src/irc/manager.ts";
import { LineSplitter } from "../../src/irc/ircLine.ts";
import { FakeIrcd } from "./server.ts";
import { until } from "./testing.ts";
import { findBuffer } from "../../src/irc/buffers.ts";

/** A bare IRC connection that collects the lines it receives. */
class LineClient {
  lines: string[] = [];
  private sock: Socket;
  private waiters: { re: RegExp; resolve: (l: string) => void }[] = [];

  constructor(port: number) {
    this.sock = connect(port, "127.0.0.1");
    const split = new LineSplitter((line) => {
      this.lines.push(line);
      for (const w of [...this.waiters]) {
        if (w.re.test(line)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.resolve(line);
        }
      }
    });
    this.sock.on("data", (d: Buffer) => split.push(d));
  }

  send(line: string): void {
    this.sock.write(line + "\r\n");
  }

  /** The first line, already received or still to come, that matches. */
  wait(re: RegExp, timeoutMs = 5000): Promise<string> {
    const seen = this.lines.find((l) => re.test(l));
    if (seen) return Promise.resolve(seen);
    return new Promise((resolve, reject) => {
      this.waiters.push({ re, resolve });
      setTimeout(
        () => reject(new Error(`no line matching ${re}; got:\n${this.lines.join("\n")}`)),
        timeoutMs,
      );
    });
  }

  /** Lines that arrive within `ms`, for checking that something did not come. */
  async quiet(ms = 100): Promise<string[]> {
    const from = this.lines.length;
    await Bun.sleep(ms);
    return this.lines.slice(from);
  }

  async register(nick: string, caps: string[] = []): Promise<void> {
    if (caps.length) {
      this.send("CAP LS 302");
      this.send(`CAP REQ :${caps.join(" ")}`);
      this.send("CAP END");
    }
    this.send(`NICK ${nick}`);
    this.send(`USER ${nick} 0 * :${nick}`);
    await this.wait(/ 376 /);
  }

  close(): void {
    this.sock.destroy();
  }
}

let irc: FakeIrcd;
const open: LineClient[] = [];
const client = (): LineClient => {
  const c = new LineClient(irc.port);
  open.push(c);
  return c;
};

afterEach(async () => {
  for (const c of open.splice(0)) c.close();
  await irc?.stop();
});

describe("FakeIrcd", () => {
  test("registers a client and names the network in 005", async () => {
    irc = await FakeIrcd.start({ network: "alpha" });
    const c = client();
    await c.register("goose");
    expect(await c.wait(/ 005 /)).toContain("NETWORK=alpha");
    expect(irc.clientList()).toMatchObject([{ nick: "goose", registered: true }]);
  });

  test("relays channel messages between clients, and echoes with echo-message", async () => {
    irc = await FakeIrcd.start();
    const a = client();
    const b = client();
    await a.register("goose", ["echo-message"]);
    await b.register("duck");
    a.send("JOIN #honk");
    b.send("JOIN #honk");
    await a.wait(/:duck!\S+ JOIN #honk/);
    expect(await b.wait(/ 353 /)).toContain(":@alice +bob carol duck goose");
    a.send("PRIVMSG #honk :quack?");
    expect(await b.wait(/PRIVMSG #honk/)).toMatch(/^:goose!\S+ PRIVMSG #honk :quack\?$/);
    expect(await a.wait(/PRIVMSG #honk/)).toContain(":quack?");
  });

  test("fake users talk, join, rename and kick", async () => {
    irc = await FakeIrcd.start();
    const c = client();
    await c.register("goose");
    c.send("JOIN #honk");
    await c.wait(/ 366 /);
    irc.say("alice", "#honk", "hello goose");
    irc.join("dave", "#honk");
    irc.renick("bob", "robert");
    irc.kick("alice", "#honk", "goose", "out");
    await c.wait(/KICK #honk goose :out/);
    const got = c.lines.join("\n");
    expect(got).toContain(":alice!alice@fake.host PRIVMSG #honk :hello goose");
    expect(got).toContain(":dave!dave@fake.host JOIN #honk");
    expect(got).toContain(":bob!bob@fake.host NICK :robert");
    expect(irc.channelList()["#honk"]).toEqual(["@alice", "+robert", "carol", "dave"]);
  });

  test("join failures: banned, silent, forwarded and keyed channels", async () => {
    irc = await FakeIrcd.start();
    irc.ban("#banned");
    irc.silence("#void");
    irc.forward("#old", "#new");
    irc.setKey("#locked", "sesame");
    const c = client();
    await c.register("goose");
    c.send("JOIN #banned,#void,#old,#locked");
    expect(await c.wait(/ 474 /)).toContain("#banned");
    expect(await c.wait(/ 470 /)).toContain("#old #new");
    expect(await c.wait(/JOIN #new/)).toBeTruthy();
    expect(await c.wait(/ 475 /)).toContain("#locked");
    expect(c.lines.some((l) => l.includes("#void"))).toBe(false);
    c.send("JOIN #locked sesame");
    expect(await c.wait(/JOIN #locked/)).toBeTruthy();
  });

  test("nick in use gets 433, also for a fake user's nick", async () => {
    irc = await FakeIrcd.start();
    const c = client();
    c.send("NICK alice");
    c.send("JOIN #x"); // channels get their fake users on first use, so alice exists after this
    irc.join("alice", "#x");
    c.send("NICK alice");
    c.send("USER a 0 * :a");
    expect(await c.wait(/ 433 /)).toContain("alice :Nickname is already in use");
  });

  test("refusedNicks answers with the real text of each numeric", async () => {
    irc = await FakeIrcd.start();
    irc.refusedNicks.set("a436", "436");
    irc.refusedNicks.set("a437", "437");
    const c = client();
    c.send("NICK a436");
    expect(await c.wait(/ 436 /)).toContain("a436 :Nickname collision KILL");
    c.send("NICK a437");
    expect(await c.wait(/ 437 /)).toContain("a437 :Nick/channel is temporarily unavailable");
  });

  test("CHATHISTORY serves stored and filled lines in a batch", async () => {
    irc = await FakeIrcd.start();
    irc.fillHistory("#honk", 3);
    irc.say("alice", "#honk", "live line");
    const c = client();
    await c.register("goose", ["batch", "server-time", "message-tags", "draft/chathistory"]);
    c.send("CHATHISTORY LATEST #honk * 2");
    await c.wait(/BATCH -/);
    const body = c.lines.filter((l) => l.includes("PRIVMSG #honk"));
    expect(body.map((l) => l.slice(l.lastIndexOf(":") + 1))).toEqual([
      "older line 3 of 3",
      "live line",
    ]);
    expect(body[0]).toMatch(/^@batch=h\d+;time=\S+;msgid=\S+ /);

    const anchor = /time=([^;]+)/.exec(body[0]!)![1];
    c.send(`CHATHISTORY BEFORE #honk timestamp=${anchor} 10`);
    await c.wait(/older line 2 of 3/);
    expect(c.lines.filter((l) => l.includes("older line 1 of 3"))).toHaveLength(1);
  });

  test("CHATHISTORY TARGETS names the channels with History and the nicks that sent you DMs", async () => {
    irc = await FakeIrcd.start();
    irc.join("dave", "#x");
    const c = client();
    await c.register("goose", ["batch", "draft/chathistory"]);
    irc.say("dave", "goose", "psst");
    c.send(
      `CHATHISTORY TARGETS timestamp=${new Date(Date.now() - 60_000).toISOString()} timestamp=${new Date(Date.now() + 1000).toISOString()} 50`,
    );
    expect(await c.wait(/CHATHISTORY TARGETS/)).toMatch(/CHATHISTORY TARGETS #x timestamp=/);
    expect(await c.wait(/CHATHISTORY TARGETS dave/)).toMatch(/CHATHISTORY TARGETS dave timestamp=/);
  });

  test("sendRaw passes only the tags the client asked for", async () => {
    irc = await FakeIrcd.start();
    const plain = client();
    const tagged = client();
    await plain.register("goose");
    await tagged.register("gander", ["server-time", "message-tags"]);
    irc.sendRaw("@msgid=AB12;time=2026-11-27T21:35:07.000Z;other=x :alice!a@h PRIVMSG #honk :lol");
    expect(await plain.wait(/PRIVMSG #honk :lol/)).toBe(":alice!a@h PRIVMSG #honk :lol");
    expect(await tagged.wait(/PRIVMSG #honk :lol/)).toBe(
      "@time=2026-11-27T21:35:07.000Z;msgid=AB12 :alice!a@h PRIVMSG #honk :lol",
    );
  });

  test("SASL PLAIN logs in", async () => {
    irc = await FakeIrcd.start();
    const c = client();
    c.send("CAP LS 302");
    c.send("CAP REQ :sasl");
    c.send("NICK goose");
    c.send("USER goose 0 * :goose");
    c.send("AUTHENTICATE PLAIN");
    await c.wait(/^AUTHENTICATE \+$/);
    c.send(`AUTHENTICATE ${Buffer.from("goose\0goose\0secret").toString("base64")}`);
    expect(await c.wait(/ 903 /)).toBeTruthy();
    c.send("CAP END");
    await c.wait(/ 001 /);
    expect(irc.clientList()[0]?.account).toBe("goose");
  });

  test("drop closes the link without a QUIT, and other clients see the QUIT", async () => {
    irc = await FakeIrcd.start();
    const a = client();
    const b = client();
    await a.register("goose");
    await b.register("duck");
    a.send("JOIN #honk");
    b.send("JOIN #honk");
    await a.wait(/duck!\S+ JOIN/);
    irc.drop(irc.clientList().find((c) => c.nick === "duck")!.id);
    expect(await a.wait(/QUIT/)).toMatch(/^:duck!\S+ QUIT :Connection closed$/);
  });

  test("TLS works with the cert it made", async () => {
    irc = await FakeIrcd.start({ tls: true });
    const { connect: tlsConnect } = await import("node:tls");
    const { readFileSync } = await import("node:fs");
    const sock = tlsConnect({
      host: "127.0.0.1",
      port: irc.port,
      servername: "localhost",
      ca: readFileSync(irc.certPath!),
    });
    await new Promise((resolve, reject) => {
      sock.once("secureConnect", resolve);
      sock.once("error", reject);
    });
    sock.write("NICK goose\r\nUSER goose 0 * :goose\r\n");
    const got = await new Promise<string>((resolve) =>
      sock.once("data", (d) => resolve(String(d))),
    );
    expect(got).toContain(" 001 goose ");
    sock.destroy();
  });
});

describe("honk against FakeIrcd", () => {
  test("connects, joins, gets history, and sees live messages", async () => {
    irc = await FakeIrcd.start({ network: "alpha" });
    irc.fillHistory("#honk", 5);
    const m = new IrcManager();
    m.addServer({
      id: "alpha",
      name: "alpha",
      host: "127.0.0.1",
      port: irc.port,
      tls: false,
      nick: "goose",
      channels: ["#honk"],
      autoConnect: false,
    });
    try {
      await m.connectServer("alpha");
      const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
      const honk = () => findBuffer(server(), "#honk");
      await until(() => (honk()?.messages.filter((x) => x.isHistory).length ?? 0) === 5);
      irc.say("bob", "#honk", "welcome back");
      await until(() => honk()!.messages.some((x) => x.text === "welcome back"));
      expect(server().status).toBe("connected");
      expect(honk()!.users.map((u) => u.prefix + u.nick)).toContain("@alice");
    } finally {
      m.disconnectAll();
    }
  });
});

describe("FakeIrcd LIST", () => {
  /** Starts a FakeIrcd and registers a client named goose on it. */
  async function goose(): Promise<LineClient> {
    irc = await FakeIrcd.start();
    const c = client();
    await c.register("goose");
    return c;
  }

  /** The reply lines to one LIST (321, 322, 323, 263, a NOTICE about /LIST), once a line matching `end` has come. */
  async function list(c: LineClient, line = "LIST", end = / 323 /): Promise<string[]> {
    const from = c.lines.length;
    c.send(line);
    await until(() => c.lines.slice(from).some((l) => end.test(l)), 5000);
    return c.lines.slice(from).filter((l) => / (321|322|323|263) |NOTICE .*\/LIST/.test(l));
  }

  /** The 322 lines (one per channel) of a LIST reply. */
  const rows = (lines: string[]) => lines.filter((l) => / 322 /.test(l));
  /** The channel names in a LIST reply, sorted. */
  const names = (lines: string[]) => rows(lines).map((l) => l.split(" ")[3]).sort();

  test("lists each channel with users, its user count and topic", async () => {
    const c = await goose();
    irc.setTopic("#rust", "Rust talk");
    c.send("JOIN #honk");
    await c.wait(/ 366 /);
    const lines = await list(c);
    expect(lines[0]).toBe(":fake.irc 321 goose Channel :Users  Name");
    expect(rows(lines).sort()).toEqual([
      ":fake.irc 322 goose #honk 4 :",
      ":fake.irc 322 goose #rust 3 :Rust talk",
    ]);
    expect(lines.at(-1)).toBe(":fake.irc 323 goose :End of /LIST");
  });

  test("leaves out a channel that everyone left", async () => {
    const c = await goose();
    irc.setTopic("#empty", "nobody here");
    for (const nick of ["alice", "bob", "carol"]) irc.part(nick, "#empty");
    irc.setTopic("#rust", "Rust talk");
    expect(rows(await list(c))).toEqual([":fake.irc 322 goose #rust 3 :Rust talk"]);
  });

  test("advertises ELIST=U and SAFELIST in 005", async () => {
    const c = await goose();
    const isupport = (await c.wait(/ 005 /)).split(" ");
    expect(isupport).toContain("ELIST=U");
    expect(isupport).toContain("SAFELIST");
  });

  test("LIST >n and LIST <n keep channels with more or fewer than n users", async () => {
    const c = await goose();
    irc.setUsers("#one", ["alice"]);
    irc.setTopic("#three", "three users");
    c.send("JOIN #four");
    await c.wait(/ 366 /);
    expect(names(await list(c, "LIST >2"))).toEqual(["#four", "#three"]);
    expect(names(await list(c, "LIST <2"))).toEqual(["#one"]);
    expect(names(await list(c, "LIST >1,<4"))).toEqual(["#three"]);
  });

  test("ignores masks and other conditions, and lists everything, as ergo does", async () => {
    const c = await goose();
    irc.setTopic("#rust", "Rust talk");
    irc.setTopic("#go", "Go talk");
    expect(names(await list(c, "LIST *rust*"))).toEqual(["#go", "#rust"]);
    expect(names(await list(c, "LIST #go C<60"))).toEqual(["#go", "#rust"]);
  });

  test('failList("refuse") answers one LIST with 263 and an empty 323', async () => {
    const c = await goose();
    irc.setTopic("#rust", "Rust talk");
    irc.failList("refuse");
    expect(await list(c)).toEqual([
      ":fake.irc 263 goose LIST :This command could not be completed because it has been used recently, and is rate-limited.",
      ":fake.irc 323 goose :End of /LIST",
    ]);
    expect(names(await list(c))).toEqual(["#rust"]);
  });

  test('failList("notice") explains in a NOTICE and sends an empty 323, as ergo does', async () => {
    const c = await goose();
    irc.setTopic("#rust", "Rust talk");
    irc.failList("notice");
    expect(await list(c)).toEqual([
      ":fake.irc NOTICE goose :You must wait 1m0s after connecting before you can use /LIST.",
      ":fake.irc 323 goose :End of /LIST",
    ]);
    expect(names(await list(c))).toEqual(["#rust"]);
  });

  test('failList("stall") sends the first half of the rows and never a 323', async () => {
    const c = await goose();
    for (const name of ["#a", "#b", "#c"]) irc.setTopic(name, "topic");
    irc.failList("stall");
    expect(names(await list(c, "LIST", / 322 goose #b /))).toEqual(["#a", "#b"]);
    expect((await c.quiet(100)).filter((l) => / (322|323) /.test(l))).toEqual([]);
    expect(names(await list(c))).toEqual(["#a", "#b", "#c"]);
  });

  test("listRate sends a LIST slowly, like a real network, and all of it in the end", async () => {
    const c = await goose();
    irc.addChannels(300);
    irc.listRate = 1000;
    const started = performance.now();
    expect(rows(await list(c))).toHaveLength(300);
    // Chunks of 100 channels every 100 ms: the third one goes after about 200 ms.
    expect(performance.now() - started).toBeGreaterThanOrEqual(180);
  });

  test("addChannels makes many channels that LIST shows, without joining anyone", async () => {
    const c = await goose();
    irc.addChannels(5000);
    const got = rows(await list(c));
    expect(got).toHaveLength(5000);
    expect(got).toContain(":fake.irc 322 goose #chan7 8 :Topic of #chan7");
    expect(got).toContain(":fake.irc 322 goose #chan50 1 :Topic of #chan50");
    expect(got).toContain(":fake.irc 322 goose #chan99 50 :Topic of #chan99");
    expect(c.lines.some((l) => / JOIN /.test(l))).toBe(false);
  });

  test("failList with a count fails that many LISTs in a row, and failList(null) stops it", async () => {
    const c = await goose();
    irc.setTopic("#rust", "Rust talk");
    irc.failList("refuse", 2);
    expect(await list(c)).toHaveLength(2);
    expect(await list(c)).toHaveLength(2);
    expect(names(await list(c))).toEqual(["#rust"]);
    irc.failList("refuse", 5);
    irc.failList(null);
    expect(names(await list(c))).toEqual(["#rust"]);
  });

  test("emptyList answers LIST with no channels while it is true", async () => {
    const c = await goose();
    irc.setTopic("#rust", "Rust talk");
    irc.emptyList = true;
    expect(await list(c)).toEqual([":fake.irc 321 goose Channel :Users  Name", ":fake.irc 323 goose :End of /LIST"]);
    irc.emptyList = false;
    expect(names(await list(c))).toEqual(["#rust"]);
  });
});

describe("FakeIrcd draft/multiline", () => {
  const ML = ["batch", "echo-message", "message-tags", "draft/multiline"];
  const joined = async (nick: string, caps: string[]) => {
    const c = client();
    await c.register(nick, caps);
    c.send("JOIN #honk");
    await c.wait(/ 366 /);
    return c;
  };

  test("offers max-bytes and max-lines in the cap value", async () => {
    irc = await FakeIrcd.start();
    irc.multiline = { maxBytes: 300, maxLines: 5 };
    const c = client();
    c.send("CAP LS 302");
    expect(await c.wait(/ CAP \* LS /)).toContain("draft/multiline=max-bytes=300,max-lines=5");
  });

  test("relays a batch as one batch to clients with the cap, and as plain lines to the rest", async () => {
    irc = await FakeIrcd.start();
    const a = await joined("goose", ML);
    const b = await joined("duck", ML);
    const plain = await joined("swan", []);
    a.send("BATCH +x draft/multiline #honk");
    a.send("@batch=x PRIVMSG #honk :one");
    a.send("@batch=x;draft/multiline-concat PRIVMSG #honk :more");
    a.send("@batch=x PRIVMSG #honk :two");
    a.send("BATCH -x");
    await b.wait(/BATCH -/);
    const batch = b.lines.slice(b.lines.findIndex((l) => l.includes("BATCH +")));
    expect(batch[0]).toMatch(/^@msgid=\S+ :goose!\S+ BATCH \+\S+ draft\/multiline #honk$/);
    expect(batch.slice(1, 4).map((l) => l.replace(/^@batch=\S+?(;|\s)/, "$1"))).toEqual([
      " :goose!goose@fake.host PRIVMSG #honk :one",
      ";draft/multiline-concat :goose!goose@fake.host PRIVMSG #honk :more",
      " :goose!goose@fake.host PRIVMSG #honk :two",
    ]);
    // The echo comes back as a batch too.
    expect(await a.wait(/BATCH \+\S+ draft\/multiline #honk/)).toContain(":goose!");
    await plain.wait(/:two$/);
    expect(plain.lines.filter((l) => l.includes("PRIVMSG #honk")).map((l) => l.split(" :").at(-1))).toEqual(["one", "more", "two"]);
    // History keeps it as one message.
    a.send("CHATHISTORY LATEST #honk * 10");
    await a.wait(/BATCH \+\S+ chathistory/);
    await a.wait(/BATCH -h/);
    expect(a.lines.filter((l) => / BATCH \+\S+ draft\/multiline/.test(l))).toHaveLength(2);
  });

  test("refuses a batch over max-lines or max-bytes with FAIL BATCH", async () => {
    irc = await FakeIrcd.start();
    irc.multiline = { maxBytes: 10, maxLines: 2 };
    const a = await joined("goose", ML);
    a.send("BATCH +x draft/multiline #honk");
    for (const t of ["a", "b", "c"]) a.send(`@batch=x PRIVMSG #honk :${t}`);
    a.send("BATCH -x");
    expect(await a.wait(/FAIL BATCH/)).toContain("FAIL BATCH MULTILINE_MAX_LINES 2");
    // 10 bytes and the "\n" before "x": 12.
    a.send("BATCH +y draft/multiline #honk");
    a.send("@batch=y PRIVMSG #honk :0123456789");
    a.send("@batch=y PRIVMSG #honk :x");
    a.send("BATCH -y");
    expect(await a.wait(/MULTILINE_MAX_BYTES/)).toContain("FAIL BATCH MULTILINE_MAX_BYTES 10");
  });

  test("another command while a batch is open ends the batch with FAIL, as ergo does; an untagged PRIVMSG goes out on its own", async () => {
    irc = await FakeIrcd.start();
    const a = await joined("goose", ML);
    const b = await joined("duck", ML);
    a.send("BATCH +x draft/multiline #honk");
    a.send("@batch=x PRIVMSG #honk :one");
    a.send("PRIVMSG #honk :plain");
    a.send("PING :inside");
    a.send("@batch=x PRIVMSG #honk :two");
    a.send("BATCH -x");
    expect(await a.wait(/FAIL BATCH/)).toContain("FAIL BATCH MULTILINE_INVALID :Command not allowed during a multiline batch");
    await b.wait(/:plain$/);
    expect(await a.quiet(150)).not.toContainEqual(expect.stringContaining("inside"));
    expect(b.lines.some((l) => l.includes("BATCH +") || l.endsWith(":one") || l.endsWith(":two"))).toBe(false);
  });
});
