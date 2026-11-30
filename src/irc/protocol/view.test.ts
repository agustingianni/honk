import { describe, expect, test } from "bun:test";
import { parseMessage } from "./message.ts";
import { parseCtcp, view } from "./view.ts";

const viewOf = (line: string) => {
  const m = parseMessage(line);
  return m ? view(m) : undefined;
};

describe("view", () => {
  test("MARKREAD with a time, and with * (never read)", () => {
    expect(viewOf(":goose!g@h MARKREAD #honk timestamp=2026-11-26T22:14:03.120Z")).toEqual({
      type: "markread",
      target: "#honk",
      time: Date.UTC(2026, 10, 26, 22, 14, 3, 120),
    });
    expect(viewOf(":goose!g@h MARKREAD #honk *")).toEqual({ type: "markread", target: "#honk", time: undefined });
  });

  test("RENAME gives who renamed, both names and the reason; no source is the server", () => {
    expect(viewOf(":alice!a@h RENAME #a #b :moved")).toEqual({ type: "rename", by: "alice", from: "#a", to: "#b", reason: "moved" });
    expect(viewOf("RENAME #a #b")).toEqual({ type: "rename", by: "the server", from: "#a", to: "#b", reason: "" });
  });

  test("extended-join gives the account; * is no account", () => {
    expect(viewOf(":a!a@h JOIN #c acct :Real Name")).toEqual({ type: "join", nick: "a", channel: "#c", account: "acct" });
    expect(viewOf(":a!a@h JOIN #c * :Real Name")).toEqual({ type: "join", nick: "a", channel: "#c" });
  });

  test("TOPIC gives who set it and the text; a topic cleared is empty text", () => {
    expect(viewOf(":alice!a@h TOPIC #honk :new topic")).toEqual({
      type: "topic",
      nick: "alice",
      channel: "#honk",
      text: "new topic",
    });
    expect(viewOf(":alice!a@h TOPIC #honk :")).toEqual({ type: "topic", nick: "alice", channel: "#honk", text: "" });
  });

  test("FAIL is a standard reply with its context", () => {
    expect(viewOf("FAIL MARKREAD INTERNAL_ERROR #honk :could not save")).toEqual({
      type: "standard-reply",
      level: "FAIL",
      command: "MARKREAD",
      code: "INTERNAL_ERROR",
      context: ["#honk"],
      text: "could not save",
    });
  });

  test("an unknown command has no view; a numeric does", () => {
    expect(viewOf(":s FOO bar")).toBeUndefined();
    expect(viewOf(":s 470 me #old #new :Forwarding")).toEqual({
      type: "numeric",
      code: "470",
      me: "me",
      args: ["#old", "#new", "Forwarding"],
    });
  });

  test("CTCP with and without the closing \\x01 (#172)", () => {
    expect(parseCtcp("\x01ACTION waves\x01")).toEqual({ command: "ACTION", text: "waves" });
    expect(parseCtcp("\x01action waves")).toEqual({ command: "ACTION", text: "waves" });
    expect(parseCtcp("\x01VERSION\x01")).toEqual({ command: "VERSION", text: "" });
    expect(parseCtcp("plain")).toBeUndefined();
  });
});
