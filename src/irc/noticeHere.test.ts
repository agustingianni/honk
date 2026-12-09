import { expect, test } from "bun:test";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

/**
 * addNoticeHere: a line from honk in the Buffer on screen, such as the error of a
 * clicked link whose "linkCommand" failed (#515), so it shows where you clicked.
 */

test("a notice here goes to the Buffer on screen, as a system line or an error", async () => {
  const m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: 1, tls: false, nick: "goose", channels: [], autoConnect: false });
  m.openDm("alpha", "alice");
  m.addNoticeHere("a hint");
  m.addNoticeHere("could not open the link", "error");
  await Bun.sleep(0);
  const lines = (name: string) => (findBuffer(m.getSnapshot().servers[0], name)?.messages ?? []).map((x) => [x.kind, x.text]);
  expect(lines("alice")).toEqual([
    ["system", "a hint"],
    ["error", "could not open the link"],
  ]);
  expect(lines(STATUS_BUFFER)).not.toContainEqual(["error", "could not open the link"]);
});
