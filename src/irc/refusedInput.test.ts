import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";

/**
 * A line honk refuses at once, with an error and nothing sent, comes back from
 * handleInput as "refused", so the input keeps it to fix (#420).
 */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => server().buffers[buffer]?.messages.map((x) => x.text) ?? [];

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
    channels: ["#rust"],
    autoConnect: false,
  });
});

afterEach(async () => {
  m.disconnectAll();
  await irc.stop();
});

test("text while not connected is refused", () => {
  expect(m.handleInput("hello bob")).toBe("refused");
});

/** Connected, in #rust, and on screen there. goose is not an op. */
async function inRust(): Promise<void> {
  await m.connectServer("alpha");
  await until(() => (server().buffers["#rust"]?.users.length ?? 0) > 0);
  m.setActive("alpha", "#rust");
}

test("a /me that is sent is not refused", async () => {
  await inRust();
  const action = irc.waitFor((l) => l.command === "PRIVMSG" && l.params[1] === "\x01ACTION waves\x01");
  expect(m.handleInput("/me waves")).toBeUndefined();
  await action;
});

test("a /kick the server refuses later (482) is not refused: only errors at once count", async () => {
  await inRust();
  expect(m.handleInput("/kick bob")).toBeUndefined();
  await until(() => texts("#rust").some((t) => t.includes("operator")));
});

test("/me in a channel you were kicked from is refused, as text there is", async () => {
  await inRust();
  irc.kick("op", "#rust", "goose", "spam");
  await until(() => server().buffers["#rust"]?.kicked === true);
  expect(m.handleInput("hello")).toBe("refused");
  expect(m.handleInput("/me waves")).toBe("refused");
});
