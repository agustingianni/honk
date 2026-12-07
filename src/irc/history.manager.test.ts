import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";

/**
 * History through the IrcManager: a /history reply finds its request by its channel,
 * folded, and your own Lines come back as yours.
 */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const chat = (name: string) => (server().buffers[name]?.messages ?? []).filter((x) => x.kind === "message");
const inChannel = (channel: string) => irc.channelList()[channel]?.some((n) => n.endsWith("goose")) === true;

beforeEach(async () => {
  irc = await FakeIrcd.start({ network: "alpha" });
  // No labels: a reply finds its request by its channel, folded, as on a server
  // without labeled-response.
  irc.labeledResponse = false;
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
  await until(() => inChannel("#honk") && Boolean(server().buffers["#honk"]));
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("/history in #Mixed brings its older lines in before the screen", async () => {
  // The server keeps the name with a capital M; honk keys the request as "#mixed".
  irc.fillHistory("#Mixed", 60);
  m.handleInput("/join #Mixed");
  // The latest 50: your JOIN, and 49 lines.
  await until(() => chat("#Mixed").length === 49);
  expect(chat("#Mixed")[0]?.text).toBe("older line 12 of 60");
  m.setActive("alpha", "#Mixed");
  m.handleInput("/history 5");
  await until(() => chat("#Mixed").length === 54);
  expect(chat("#Mixed").slice(0, 6).map((x) => x.text)).toEqual([
    "older line 7 of 60",
    "older line 8 of 60",
    "older line 9 of 60",
    "older line 10 of 60",
    "older line 11 of 60",
    "older line 12 of 60",
  ]);
});

test("/history in #Mixed with nothing older says so", async () => {
  irc.fillHistory("#Mixed", 3);
  m.handleInput("/join #Mixed");
  await until(() => chat("#Mixed").length === 3);
  m.setActive("alpha", "#Mixed");
  m.handleInput("/history 5");
  const said = (x: { text: string }) => x.text === "The server has no older messages in #Mixed.";
  await until(() => (server().buffers["#Mixed"]?.messages ?? []).some(said));
});

test("your own line that /history brings back is yours", async () => {
  m.setActive("alpha", "#honk");
  m.handleInput("written by me");
  await until(() => chat("#honk").some((x) => x.text === "written by me"));
  m.handleInput("/clear");
  await until(() => chat("#honk").length === 0);
  m.handleInput("/history 5");
  await until(() => chat("#honk").some((x) => x.text === "written by me"));
  expect(chat("#honk").find((x) => x.text === "written by me")?.isSelf).toBe(true);
});
