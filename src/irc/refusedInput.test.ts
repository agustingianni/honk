import { afterEach, beforeEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";
import { at, key } from "../testFixtures.ts";

/**
 * A line honk refuses at once, with an error and nothing sent, comes back from
 * handleInput as "refused", so the input keeps it to fix (#420).
 */

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const texts = (buffer: string) => findBuffer(server(), buffer)?.messages.map((x) => x.text) ?? [];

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
  await until(() => (findBuffer(server(), "#rust")?.users.length ?? 0) > 0);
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
  await until(() => findBuffer(server(), "#rust")?.kicked === true);
  expect(m.handleInput("hello")).toBe("refused");
  expect(m.handleInput("/me waves")).toBe("refused");
});

test("a line typed in a buffer that is no longer the active one is refused, and nothing is sent or run", async () => {
  await inRust();
  // A key switched to *status, and the screen still shows #rust and its text.
  m.setActive("alpha", STATUS_BUFFER);
  const rust = at("alpha", "#rust");
  expect(m.handleInput("for rust", rust)).toBe("refused");
  expect(m.handleInput("/part", rust)).toBe("refused");
  // Back in #rust, the same line goes to #rust.
  m.setActive("alpha", "#rust");
  const sent = irc.waitFor((l) => l.command === "PRIVMSG" && l.params[1] === "for rust");
  expect(m.handleInput("for rust", rust)).toBeUndefined();
  expect((await sent).params[0]).toBe("#rust");
  expect(irc.received.some((l) => l.command === "PART")).toBe(false);
  expect(findBuffer(server(), "#rust")).toBeDefined();
});
