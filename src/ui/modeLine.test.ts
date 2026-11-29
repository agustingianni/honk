import { expect, test } from "bun:test";
import { nickColor, prefixColor, theme } from "../theme.ts";
import { modeText } from "../irc/eventText.ts";
import { modeSegments } from "./modeLine.ts";

const colored = (by: string, args: string[], prefix = "(ov)@+", chanmodes = "beI,k,l,imnpst") =>
  modeSegments(by, args, { prefix, chanmodes })
    .filter((s) => s.text.trim() !== "")
    .map((s) => [s.text.trim(), s.fg]);

test("a rank is in its prefix color, and the nicks in theirs", () => {
  expect(colored("alice", ["+ov-v", "bob", "carol", "dave"])).toEqual([
    ["alice", nickColor("alice")],
    ["sets", undefined],
    ["+", undefined],
    ["o", prefixColor("@")],
    ["v", prefixColor("+")],
    ["-", undefined],
    ["v", prefixColor("+")],
    ["bob", nickColor("bob")],
    ["carol", nickColor("carol")],
    ["dave", nickColor("dave")],
  ]);
});

test("other modes and their arguments keep the line's color", () => {
  expect(colored("gander", ["+bl", "*!*@spam", "50"])).toEqual([
    ["gander", nickColor("gander")],
    ["sets", undefined],
    ["+", undefined],
    ["b", undefined],
    ["l", undefined],
    ["*!*@spam", undefined],
    ["50", undefined],
  ]);
});

test("the server's PREFIX decides: on libera +q is a quiet, not an owner", () => {
  const quiet = colored("alice", ["+q", "spammer!*@*"], "(ov)@+", "eIbq,k,flj,CFLMPQScgimnprstuz");
  expect(quiet.slice(3)).toEqual([["q", undefined], ["spammer!*@*", undefined]]);
  const owner = colored("alice", ["+q", "bob"], "(qaohv)~&@%+");
  expect(owner.slice(3)).toEqual([["q", prefixColor("~")], ["bob", nickColor("bob")]]);
});

test("the text reads as the plain line does", () => {
  const args = ["+ov", "bob", "carol"];
  expect(modeSegments("alice", args).map((s) => s.text).join("")).toBe(modeText("alice", args.join(" ")));
});

test("your own nick is in the accent color, as everywhere else", () => {
  const segs = modeSegments("ChanServ", ["+o", "Goose"], undefined, (n) => n.toLowerCase() === "goose");
  expect(segs.at(-1)).toEqual({ text: "Goose", fg: theme.accent });
});
