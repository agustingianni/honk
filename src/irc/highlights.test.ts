/**
 * Highlight words (#362): a channel line with one of your words is a Mention, as one
 * with your nick is. The top-level words count on every server, a server's own only
 * there.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { DEFAULT_LOG_SETTINGS, type Log, openLog } from "../log/log.ts";
import type { MentionEvent } from "../notify.ts";
import { tempDir } from "../testTempDir.ts";

let alpha: FakeIrcd;
let beta: FakeIrcd;
let m: IrcManager;
let log: Log;
let logPath: string;
let notified: MentionEvent[];

const server = (id: string) => m.getSnapshot().servers.find((s) => s.id === id)!;
const honk = (id: string) => server(id).buffers["#honk"]!;
const line = (id: string, text: string) => honk(id).messages.find((x) => x.text === text);

/** The Log's chat lines as [text, mention]. */
function loggedMentions(): [string, number][] {
  log.flush();
  const db = new Database(logPath, { readonly: true });
  try {
    return db
      .query("SELECT text, mention FROM message WHERE kind = 'message' ORDER BY id")
      .all()
      .map((r) => {
        const row = r as { text: string; mention: number };
        return [row.text, row.mention];
      });
  } finally {
    db.close();
  }
}

beforeEach(async () => {
  alpha = await FakeIrcd.start({ network: "alpha" });
  beta = await FakeIrcd.start({ network: "beta" });
  logPath = join(tempDir("highlights"), "logs.db");
  log = openLog(logPath, DEFAULT_LOG_SETTINGS).log!;
  m = new IrcManager({ log, highlights: ["honk"] });
  notified = [];
  m.onMention((event) => void notified.push(event));
  for (const [id, irc] of [
    ["alpha", alpha],
    ["beta", beta],
  ] as const) {
    m.addServer({
      id,
      name: id,
      host: "127.0.0.1",
      port: irc.port,
      tls: false,
      nick: "goose",
      channels: ["#honk"],
      autoConnect: false,
      ...(id === "alpha" ? { highlights: ["deploy failed"] } : {}),
    });
  }
  await m.connectServer("alpha");
  await m.connectServer("beta");
  await until(() => Boolean(server("alpha").buffers["#honk"] && server("beta").buffers["#honk"]));
  // Off #honk, so its lines are unread and their mentions mark the row.
  m.setActive("alpha", STATUS_BUFFER);
});

afterEach(async () => {
  m.disconnectAll();
  log.close();
  await alpha.stop();
  await beta.stop();
});

test("a top-level word is a Mention on every server: highlighted, marked and notified", async () => {
  alpha.say("alice", "#honk", "anyone tried Honk?");
  beta.say("bob", "#honk", "HONK is nice");
  await until(() => Boolean(line("alpha", "anyone tried Honk?") && line("beta", "HONK is nice")));
  expect(line("alpha", "anyone tried Honk?")!.isMention).toBe(true);
  expect(line("beta", "HONK is nice")!.isMention).toBe(true);
  expect([honk("alpha").hasMention, honk("beta").hasMention]).toEqual([true, true]);
  expect(notified.map((e) => [e.serverId, e.text])).toEqual([
    ["alpha", "anyone tried Honk?"],
    ["beta", "HONK is nice"],
  ]);
});

test("a server's own word is a Mention only on that server", async () => {
  alpha.say("alice", "#honk", "deploy failed on web1");
  beta.say("bob", "#honk", "deploy failed on web2");
  await until(() => Boolean(line("alpha", "deploy failed on web1") && line("beta", "deploy failed on web2")));
  expect(line("alpha", "deploy failed on web1")!.isMention).toBe(true);
  expect(line("beta", "deploy failed on web2")!.isMention).toBeFalsy();
  expect([honk("alpha").hasMention, honk("beta").hasMention]).toEqual([true, false]);
});

test("a word inside a longer word, and your own line, are no Mention", async () => {
  alpha.say("alice", "#honk", "honking geese");
  alpha.sendRaw(":$NICK!g@h PRIVMSG #honk :honk is my client");
  await until(() => Boolean(line("alpha", "honking geese") && line("alpha", "honk is my client")));
  expect(line("alpha", "honking geese")!.isMention).toBeFalsy();
  expect(line("alpha", "honk is my client")!.isMention).toBeFalsy();
  expect(honk("alpha").hasMention).toBe(false);
  expect(notified).toEqual([]);
});

test("the Log marks a highlighted line as a Mention, as it does one with your nick", async () => {
  alpha.say("alice", "#honk", "goose: hi");
  alpha.say("alice", "#honk", "honk 1.0 is out");
  alpha.say("alice", "#honk", "nothing here");
  await until(() => loggedMentions().length === 3);
  expect(loggedMentions()).toEqual([
    ["goose: hi", 1],
    ["honk 1.0 is out", 1],
    ["nothing here", 0],
  ]);
});

test("History after your read marker with a word marks the row, with no notification", async () => {
  const at = (s: number) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
  alpha.sendRaw(`@time=${at(0)} :$NICK!g@h MARKREAD #honk timestamp=${at(0)}`);
  alpha.sendRaw(":fake.irc BATCH +r1 chathistory #honk");
  alpha.sendRaw(`@batch=r1;time=${at(1)};msgid=h1 :alice!a@h PRIVMSG #honk :plain line`);
  alpha.sendRaw(`@batch=r1;time=${at(2)};msgid=h2 :alice!a@h PRIVMSG #honk :new honk release`);
  alpha.sendRaw(":fake.irc BATCH -r1");
  await until(() => honk("alpha").unread === 2);
  expect(honk("alpha").hasMention).toBe(true);
  expect(notified).toEqual([]);
});
