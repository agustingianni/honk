import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
  irc = undefined;
  m = undefined;
});

/** honk connected to a FakeIrcd, in #foo, with #foo on screen. */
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
  await until(() => Boolean(server().buffers["#foo"]));
  manager.setActive("net", "#foo");
  const texts = (buffer: string) => (server().buffers[buffer]?.messages ?? []).map((x) => x.text);
  return { fake: irc, manager, server, texts };
}

test("a mode change in a channel shows there; one in a channel you are not in does not", async () => {
  const { fake, server, texts } = await connect();
  fake.sendRaw(":alice!a@h MODE #elsewhere +m");
  fake.sendRaw(":alice!a@h MODE #foo +b *!*@spam");
  fake.sendRaw(":irc.lab MODE #foo +nt");
  await until(() => texts("#foo").includes("irc.lab sets +nt"));
  expect(texts("#foo")).toContain("alice sets +b *!*@spam");
  expect(server().buffers["#elsewhere"]).toBeUndefined();
  expect(texts("#foo").some((t) => t.includes("+m"))).toBe(false);
});

test("an op given in a channel also shows in its user list", async () => {
  const { fake, server, texts } = await connect();
  fake.sendRaw(":ChanServ!s@services MODE #foo +o $NICK");
  await until(() => texts("#foo").includes("ChanServ sets +o goose"));
  expect(server().buffers["#foo"]!.users.find((u) => u.nick === "goose")?.prefix).toBe("@");
});

test("a mode on you shows in *status", async () => {
  const { fake, texts } = await connect();
  fake.sendRaw(":$NICK!u@h MODE $NICK :+i");
  fake.sendRaw(":irc.lab MODE $NICK :+x");
  await until(() => texts(STATUS_BUFFER).includes("Your modes: +x (set by irc.lab)"));
  expect(texts(STATUS_BUFFER)).toContain("Your modes: +i");
});

test("a channel's modes and creation time show only when you asked for them", async () => {
  const { fake, manager, texts } = await connect();
  // A bouncer sends these unasked when it joins the channel again.
  fake.sendRaw(":irc.lab 324 $NICK #foo +ntl 50");
  fake.sendRaw(":irc.lab 329 $NICK #foo 1764338580");
  // Lines come in order: once this one shows, honk has read the two above.
  fake.sendRaw(":alice!a@h PRIVMSG #foo :read up to here");
  await until(() => texts("#foo").includes("read up to here"));
  // fakeircd answers with "324 #foo +nt", and the 329 comes right after it.
  manager.handleInput("/raw MODE #foo");
  await until(() => texts("#foo").includes("Modes of #foo: +nt"));
  fake.sendRaw(":irc.lab 329 $NICK #foo 1764338580");
  await until(() => texts("#foo").some((t) => t.startsWith("#foo was created on ")));
  const shown = texts("#foo").filter((t) => t.startsWith("Modes of") || t.includes("was created"));
  expect(shown).toHaveLength(2);
  expect(shown[0]).toBe("Modes of #foo: +nt");
});
