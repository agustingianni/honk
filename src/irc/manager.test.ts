import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => server().buffers[buffer]?.messages.map((x) => x.text) ?? [];
const allTexts = () => Object.keys(server().buffers).flatMap(texts);
const invited = () => allTexts().some((t) => t.includes(" invited "));

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  m = new IrcManager();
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
  await m.connectServer("alpha");
  await until(() => Boolean(server().buffers["#honk"]));
  m.setActive("alpha", "#honk");
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("an invite for you says you were invited", async () => {
  irc.sendRaw(":alice!a@h INVITE $NICK #secret");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited you to #secret. Type /join #secret to accept.");
});

test("an invite for you matches your nick in any case", async () => {
  irc.sendRaw(":alice!a@h INVITE GOOSE #secret");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited you to #secret. Type /join #secret to accept.");
});

test("an invite for someone else names them, in that channel", async () => {
  m.setActive("alpha", STATUS_BUFFER);
  irc.sendRaw(":alice!a@h INVITE bob #honk");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited bob to #honk");
  expect(allTexts().some((t) => t.includes("invited you"))).toBe(false);
});

test("an invite for someone else to a channel you are not in opens no buffer", async () => {
  irc.sendRaw(":alice!a@h INVITE bob #other");
  await until(invited);
  expect(texts("#honk")).toContain("alice invited bob to #other");
  expect(server().buffers["#other"]).toBeUndefined();
});
