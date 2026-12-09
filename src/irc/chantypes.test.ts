import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { findBuffer } from "./buffers.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
  irc = undefined;
  m = undefined;
});

/** honk connected to a FakeIrcd, in #foo. `sendIsupport: false`: the server sends no 005. */
async function connect(sendIsupport = true) {
  irc = await FakeIrcd.start({});
  irc.sendIsupport = sendIsupport;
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
  return { fake: irc, manager, server, texts };
}

test("with CHANTYPES=#, a line from +bob opens a DM", async () => {
  const { fake, server, texts } = await connect();
  fake.sendRaw(":fake.server 005 $NICK CHANTYPES=# :are supported by this server");
  fake.sendRaw(":+bob!b@fake.host PRIVMSG $NICK :hi from bob");
  await until(() => texts("+bob").includes("hi from bob"));
  expect(findBuffer(server(), "+bob")?.kind).toBe("dm");
});

test("with CHANTYPES=#&, &local is a channel", async () => {
  const { fake, server, texts } = await connect();
  fake.sendRaw(":fake.server 005 $NICK CHANTYPES=#& :are supported by this server");
  fake.sendRaw(":$NICK!g@fake.host JOIN &local");
  fake.sendRaw(":alice!a@fake.host PRIVMSG &local :hi local");
  await until(() => texts("&local").includes("hi local"));
  expect(findBuffer(server(), "&local")?.kind).toBe("channel");
  expect(findBuffer(server(), "alice")).toBeUndefined();
});

test("before 005, #x is a channel", async () => {
  const { manager, server } = await connect(false);
  manager.handleInput("/join #x");
  await until(() => Boolean(findBuffer(server(), "#x")));
  expect(findBuffer(server(), "#x")?.kind).toBe("channel");
  expect(server().chantypes).toBe("#&");
});

test("/join bar still joins #bar, whatever CHANTYPES says", async () => {
  const { fake, manager, server } = await connect();
  fake.sendRaw(":fake.server 005 $NICK CHANTYPES=# :are supported by this server");
  await until(() => server().chantypes === "#");
  const join = fake.waitFor((l) => l.command === "JOIN");
  manager.handleInput("/join bar");
  expect((await join).params[0]).toBe("#bar");
});

test("each connection starts again at #& until its 005", async () => {
  const { fake, manager, server } = await connect();
  fake.sendRaw(":fake.server 005 $NICK CHANTYPES=# :are supported by this server");
  await until(() => server().chantypes === "#");
  manager.disconnectAll();
  fake.sendIsupport = false;
  await manager.connectServer("net");
  await until(() => server().status === "connected");
  expect(server().chantypes).toBe("#&");
});

test("a pinned !chan opens as a channel at startup, before any 005", async () => {
  const manager = new IrcManager();
  m = manager;
  manager.restorePins([{ serverId: "net", buffer: "!chan" }]);
  manager.addServer({ id: "net", name: "net", host: "127.0.0.1", port: 1, tls: false, nick: "goose", autoConnect: false });
  await Bun.sleep(0); // the snapshot updates in a microtask
  const net = manager.getSnapshot().servers.find((s) => s.id === "net")!;
  expect(findBuffer(net, "!chan")?.kind).toBe("channel");
});

test("/join sends a name that starts with #, &, + or ! as typed, whatever CHANTYPES says", async () => {
  const { fake, manager, server } = await connect();
  fake.sendRaw(":fake.server 005 $NICK CHANTYPES :are supported by this server");
  await until(() => server().chantypes === "");
  const join = fake.waitFor((l) => l.command === "JOIN");
  manager.handleInput("/join #rust");
  expect((await join).params[0]).toBe("#rust");
});
