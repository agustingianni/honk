import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import { storedMessages } from "../log/scrollback.ts";
import { parseSearch } from "../log/search.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";
import { at } from "../testFixtures.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;
let log: Log | undefined;
let dir: string | undefined;

const server = () => m!.getSnapshot().servers.find((s) => s.id === "alpha")!;
const buf = (name: string) => findBuffer(server(), name);
const texts = (name: string) => buf(name)?.messages.map((x) => x.text) ?? [];

async function start(opts: { withLog?: boolean; seed?: (log: Log) => void; renames?: Record<string, string> } = {}) {
  irc ??= await FakeIrcd.start({ network: "alpha" });
  if (opts.withLog) {
    dir = mkdtempSync(join(tmpdir(), "honk-rename-"));
    const opened = openLog(join(dir, "logs.db"), DEFAULT_LOG_SETTINGS);
    if (!opened.log) throw new Error("log did not open");
    log = opened.log;
    opts.seed?.(log);
  }
  m = new IrcManager({ log, protocol: FAST_RECONNECT });
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
  }, [], opts.renames);
  await m.connectServer("alpha");
  if (!opts.renames) await until(() => Boolean(buf("#honk")) && (buf("#honk")?.users.length ?? 0) > 0);
}

afterEach(async () => {
  m?.disconnectAll();
  log?.close();
  await irc?.stop();
  if (dir) rmSync(dir, { recursive: true, force: true });
  irc = m = log = dir = undefined;
});

test("honk requests draft/channel-rename and follows RENAME with Lines, badge, users, pin and focus", async () => {
  await start();
  const asked = irc!.received
    .filter((l) => l.command === "CAP" && l.params[0] === "REQ")
    .flatMap((l) => l.params.at(-1)!.split(" "));
  expect(asked).toContain("draft/channel-rename");

  m!.pin("alpha", "#honk");
  m!.setActive("alpha", STATUS_BUFFER);
  irc!.say("alice", "#honk", "before rename, hey goose!");
  await until(() => texts("#honk").includes("before rename, hey goose!"));
  expect(buf("#honk")!.unread).toBe(1);
  expect(buf("#honk")!.hasMention).toBe(true);

  irc!.renameChannel("#honk", "#goose", "rebrand", "alice");
  await until(() => Boolean(buf("#goose")));

  expect(buf("#honk")).toBeUndefined();
  expect(buf("#goose")!.name).toBe("#goose");
  expect(buf("#goose")!.unread).toBe(1);
  expect(buf("#goose")!.hasMention).toBe(true);
  expect(texts("#goose")).toContain("before rename, hey goose!");
  expect(texts("#goose")).toContain("alice renamed #honk to #goose (rebrand)");
  expect(m!.getSnapshot().pins).toMatchObject([at("alpha", "#goose")]);

  // User list followed the rename: a QUIT of alice removes her from #goose and shows there.
  expect(buf("#goose")!.users.some((u) => u.nick === "alice")).toBe(true);
  irc!.quit("alice", "bye");
  await until(() => texts("#goose").includes("alice quit (bye)"));
  expect(buf("#goose")!.users.some((u) => u.nick === "alice")).toBe(false);
});

test("RENAME moves active focus and omits empty parentheses when reason is empty", async () => {
  await start();
  m!.setActive("alpha", "#honk");
  irc!.renameChannel("#honk", "#goose", "");
  await until(() => Boolean(buf("#goose")));
  expect(m!.getSnapshot().active).toEqual(at("alpha", "#goose"));
  expect(texts("#goose")).toContain("fake.irc renamed #honk to #goose");
});

test("casing-only RENAME updates the Buffer name and keeps its Lines", async () => {
  await start();
  m!.setActive("alpha", "#honk");
  irc!.say("alice", "#honk", "hello");
  await until(() => texts("#honk").includes("hello"));
  irc!.renameChannel("#honk", "#Honk", "capitalized");
  // One Buffer, now spelled "#Honk".
  await until(() => buf("#honk")?.name === "#Honk");
  expect(server().bufferOrder.filter((key) => key.toLowerCase() === "#honk")).toHaveLength(1);
  expect(findBuffer(server(), m!.getSnapshot().active!.buffer)?.name).toBe("#Honk");
  expect(texts("#Honk")).toContain("hello");
  expect(texts("#Honk")).toContain("fake.irc renamed #honk to #Honk (capitalized)");
});

test("the Log keeps old Lines findable under the new channel name", async () => {
  await start({ withLog: true });
  irc!.say("alice", "#honk", "secret squirrel");
  await until(() => texts("#honk").includes("secret squirrel"));

  irc!.renameChannel("#honk", "#goose", "new home");
  await until(() => Boolean(buf("#goose")));
  irc!.say("bob", "#goose", "fresh squirrel");
  await until(() => texts("#goose").includes("fresh squirrel"));

  const qNew = parseSearch("in:#goose squirrel");
  if ("error" in qNew) throw new Error(qNew.error);
  const resNew = log!.search(qNew.query);
  if ("error" in resNew) throw new Error(resNew.error);
  expect(resNew.hits.map((h) => h.text.map((p) => p.text).join(""))).toEqual([
    "fresh squirrel",
    "secret squirrel",
  ]);

  const qOld = parseSearch("in:#honk squirrel");
  if ("error" in qOld) throw new Error(qOld.error);
  const resOld = log!.search(qOld.query);
  if ("error" in resOld) throw new Error(resOld.error);
  expect(resOld.hits).toEqual([]);

  const scroll = storedMessages("#goose", log!.scrollback("alpha", "#goose"));
  expect(scroll.map((x) => x.text)).toContain("secret squirrel");
  expect(scroll.map((x) => x.text)).toContain("fake.irc renamed #honk to #goose (new home)");
  expect(scroll.map((x) => x.text)).toContain("fresh squirrel");
});

test("the Log merges old Lines when the new channel name already had Log rows", async () => {
  await start({
    withLog: true,
    seed: (l) => {
      l.add(
        "alpha",
        { name: "#goose", kind: "channel" },
        {
          kind: "message",
          nick: "carol",
          text: "ancient goose lore",
          time: 1_700_000_000_000,
          timeFromServer: true,
        },
      );
      l.flush();
    },
  });
  irc!.say("alice", "#honk", "honk lore");
  await until(() => texts("#honk").includes("honk lore"));

  irc!.renameChannel("#honk", "#goose", "merged");
  await until(() => Boolean(buf("#goose")));

  const q = parseSearch("in:#goose lore");
  if ("error" in q) throw new Error(q.error);
  const res = log!.search(q.query);
  if ("error" in res) throw new Error(res.error);
  expect(res.hits.map((h) => h.text.map((p) => p.text).join(""))).toEqual([
    "honk lore",
    "ancient goose lore",
  ]);
});

test("a reconnect after RENAME rejoins the new channel, not the old one from config", async () => {
  await start();
  irc!.renameChannel("#honk", "#goose", "moved");
  await until(() => Boolean(buf("#goose")));

  const recvBefore = irc!.received.length;
  irc!.drop();
  await until(() => irc!.received.slice(recvBefore).some((l) => l.command === "JOIN"));
  await until(() => irc!.clientList()[0]?.channels.includes("#goose") === true);

  const rejoined = irc!.received.slice(recvBefore).filter((l) => l.command === "JOIN");
  expect(rejoined.some((l) => l.params[0] === "#goose")).toBe(true);
  expect(rejoined.some((l) => l.params[0] === "#honk")).toBe(false);
});

test("the Log keeps who renamed the channel, and both names", async () => {
  await start({ withLog: true });
  irc!.renameChannel("#honk", "#goose", "rebrand", "alice");
  await until(() => Boolean(buf("#goose")));
  log!.flush();
  const row = log!.scrollback("alpha", "#goose").find((l) => l.kind === "rename");
  expect(row).toMatchObject({ nick: "alice", subject: "#honk #goose", text: "rebrand" });
  expect(storedMessages("#goose", [row!]).map((x) => x.text)).toEqual(["alice renamed #honk to #goose (rebrand)"]);
});

test("a restart joins the new name of a renamed channel the config still names", async () => {
  await start();
  irc!.renameChannel("#honk", "#goose", "moved");
  await until(() => Boolean(buf("#goose")));
  const saved = m!.renamedChannels();
  expect(saved).toEqual({ alpha: { "#honk": "#goose" } });

  // A new run of honk, with the same config and the saved state.
  m!.disconnectAll();
  await until(() => irc!.clientList().length === 0);
  const recvBefore = irc!.received.length;
  m = undefined;
  await start({ renames: saved.alpha });
  await until(() => irc!.clientList()[0]?.channels.includes("#goose") === true, 5000);
  const joins = irc!.received.slice(recvBefore).filter((l) => l.command === "JOIN");
  expect(joins.map((l) => l.params[0])).toEqual(["#goose"]);
});

test("a /join of the old name forgets the rename", async () => {
  await start();
  irc!.renameChannel("#honk", "#goose", "moved");
  await until(() => Boolean(buf("#goose")));
  m!.setActive("alpha", "#goose");
  m!.handleInput("/join #honk");
  await until(() => Boolean(buf("#honk")));
  expect(m!.renamedChannels()).toEqual({});
});

test("a rename of a channel the config does not name is not saved", async () => {
  await start();
  m!.setActive("alpha", "#honk");
  m!.handleInput("/join #extra");
  await until(() => Boolean(buf("#extra")));
  irc!.renameChannel("#extra", "#more", "moved");
  await until(() => Boolean(buf("#more")));
  expect(m!.renamedChannels()).toEqual({});
  // A config channel renamed after it keeps its entry, also through a second rename.
  irc!.renameChannel("#honk", "#goose", "moved");
  await until(() => Boolean(buf("#goose")));
  irc!.renameChannel("#goose", "#duck", "again");
  await until(() => Boolean(buf("#duck")));
  expect(m!.renamedChannels()).toEqual({ alpha: { "#honk": "#duck" } });
});

test("a new server with the id of a closed one does not get its renames", async () => {
  await start();
  irc!.renameChannel("#honk", "#goose", "moved");
  await until(() => Boolean(buf("#goose")));
  expect(m!.closeServer("alpha")).toBe(true);
  m!.addServer({ id: "alpha", name: "other", host: "", port: 6667, tls: false, nick: "goose", channels: ["#honk"], autoConnect: false });
  expect(m!.renamedChannels()).toEqual({});
});

test("*status says when a channel the config names was renamed", async () => {
  await start();
  const hints = () => texts(STATUS_BUFFER).filter((t) => t.includes("in your config"));
  m!.setActive("alpha", "#honk");
  m!.handleInput("/join #extra");
  await until(() => Boolean(buf("#extra")));
  irc!.renameChannel("#extra", "#more", "not in the config");
  await until(() => Boolean(buf("#more")));
  expect(hints()).toEqual([]);

  irc!.renameChannel("#honk", "#goose", "moved");
  await until(() => Boolean(buf("#goose")));
  irc!.renameChannel("#goose", "#duck", "again");
  await until(() => Boolean(buf("#duck")));
  irc!.renameChannel("#duck", "#honk", "back");
  await until(() => Boolean(buf("#honk")));
  expect(hints()).toEqual([
    '#honk in your config is now #goose. honk joins #goose from now on.\nYou can change "#honk" to "#goose" in your config.',
    '#honk in your config is now #duck. honk joins #duck from now on.\nYou can change "#honk" to "#duck" in your config.',
  ]);
});
