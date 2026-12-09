import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { bufferNames } from "../testFixtures.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
  irc = undefined;
  m = undefined;
});

/** honk connected to a FakeIrcd, in #foo. */
async function connect() {
  irc = await FakeIrcd.start({});
  const manager = new IrcManager();
  m = manager;
  manager.addServer({
    id: "net",
    name: "net",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#foo"],
    autoConnect: false,
  });
  await manager.connectServer("net");
  const server = () => manager.getSnapshot().servers.find((s) => s.id === "net")!;
  await until(() => Boolean(findBuffer(server(), "#foo")));
  const texts = (buffer: string) => (findBuffer(server(), buffer)?.messages ?? []).map((x) => x.text);
  return { fake: irc, server, texts };
}

test("a line to the ops of a channel shows in the channel, by the server's STATUSMSG", async () => {
  const { fake, server, texts } = await connect();
  fake.sendRaw(":fake.server 005 $NICK STATUSMSG=~&@%+ :are supported by this server");
  fake.sendRaw(":alice!alice@fake.host PRIVMSG %#foo :halfops, look");
  await until(() => texts("#foo").includes("[%] halfops, look"));
  expect(bufferNames(server())).toEqual(["*status", "#foo"]);

  // -STATUSMSG deletes it: then only @ and + count. Lines come in the order sent.
  fake.sendRaw(":fake.server 005 $NICK -STATUSMSG :are supported by this server");
  fake.sendRaw(":alice!alice@fake.host PRIVMSG %#foo :not for halfops now");
  fake.sendRaw(":ChanServ!s@services NOTICE @#foo :ops only");
  await until(() => texts("#foo").includes("[@] ops only"));
  expect(texts("#foo").some((t) => t.includes("not for halfops now"))).toBe(false);
});
