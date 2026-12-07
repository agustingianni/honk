import { expect, test } from "bun:test";
import { AskedReplies } from "./askedReplies.ts";
import { whoRow } from "./replies.ts";

/** A server whose casemapping folds only A-Z. */
const newAsked = () => new AskedReplies({ fold: (name) => name.toLowerCase() });

test("a reply you asked for is answered once", () => {
  const asked = newAsked();
  asked.ask("topic", "#honk");
  expect(asked.answered("topic", "#honk")).toBe(true);
  expect(asked.answered("topic", "#honk")).toBe(false);
});

test("a reply you did not ask for is not answered", () => {
  const asked = newAsked();
  asked.ask("topic", "#honk");
  expect(asked.answered("modes", "#honk")).toBe(false);
  expect(asked.answered("topic", "#rust")).toBe(false);
  expect(asked.answered("topic", "#honk")).toBe(true);
});

test("the follow-up may be the next numeric only", () => {
  const asked = newAsked();
  asked.expectNext("modes", "#honk");
  asked.numeric();
  expect(asked.isNext("modes", "#honk")).toBe(true);
  expect(asked.isNext("topic", "#honk")).toBe(false);
  expect(asked.isNext("modes", "#rust")).toBe(false);
  // Another numeric came between: the 329 after it is not the follow-up.
  asked.numeric();
  expect(asked.isNext("modes", "#honk")).toBe(false);
});

test("an error that names the channel ends every ask for it, and only for it", () => {
  const asked = newAsked();
  asked.ask("topic", "#honk");
  asked.ask("modes", "#honk");
  asked.ask("modes", "#rust");
  asked.failed("#honk");
  expect(asked.answered("topic", "#honk")).toBe(false);
  expect(asked.answered("modes", "#honk")).toBe(false);
  expect(asked.answered("modes", "#rust")).toBe(true);
});

test("clear forgets the asks and the follow-up", () => {
  const asked = newAsked();
  asked.ask("topic", "#honk");
  asked.expectNext("modes", "#rust");
  asked.clear();
  expect(asked.answered("topic", "#honk")).toBe(false);
  asked.numeric();
  expect(asked.isNext("modes", "#rust")).toBe(false);
});

test("a list you asked for keeps its entries until its end takes them; one you did not keeps none", () => {
  const asked = newAsked();
  asked.ask("bans", "#honk");
  asked.collect("bans", "#honk", ["#honk", "*!*@a.host"]);
  asked.collect("bans", "#rust", ["#rust", "*!*@b.host"]);
  asked.collect("excepts", "#honk", ["#honk", "*!*@c.host"]);
  expect(asked.take("bans", "#honk")).toEqual([["#honk", "*!*@a.host"]]);
  expect(asked.take("bans", "#honk")).toBeUndefined();
  expect(asked.take("bans", "#rust")).toBeUndefined();
});

test("an error that names the channel drops the entries a list kept so far", () => {
  const asked = newAsked();
  asked.ask("excepts", "#honk");
  asked.collect("excepts", "#honk", ["#honk", "*!*@a.host"]);
  asked.failed("#honk");
  asked.ask("excepts", "#honk");
  expect(asked.take("excepts", "#honk")).toEqual([]);
});

test("WHO, WHOWAS and NAMES asks are kept apart from each other and from the others (#365)", () => {
  const asked = newAsked();
  asked.ask("who", "#honk");
  asked.ask("names", "#honk");
  asked.ask("whowas", "bob");
  expect(asked.answered("topic", "#honk")).toBe(false);
  expect(asked.answered("who", "#honk")).toBe(true);
  expect(asked.answered("who", "#honk")).toBe(false);
  // "406 bob :There was no such nickname": the 369 after it is not answered.
  asked.failed("bob");
  expect(asked.answered("whowas", "bob")).toBe(false);
  expect(asked.answered("names", "#honk")).toBe(true);
});

test("kept shows what a list kept so far, and the ask goes on until take (#365)", () => {
  const asked = newAsked();
  expect(asked.kept("whowas", "bob")).toBeUndefined();
  asked.ask("whowas", "bob");
  expect(asked.kept("whowas", "bob")).toEqual([]);
  asked.collect("whowas", "bob", ["314", "bob", "~b", "host", "*", "Bob"]);
  expect(asked.kept("whowas", "bob")).toEqual([["314", "bob", "~b", "host", "*", "Bob"]]);
  expect(asked.take("whowas", "bob")).toEqual([["314", "bob", "~b", "host", "*", "Bob"]]);
  expect(asked.kept("whowas", "bob")).toBeUndefined();
});

test("an ask is answered whatever case the server names it in", () => {
  const asked = newAsked();
  asked.ask("topic", "#Honk");
  expect(asked.answered("topic", "#HONK")).toBe(true);
  asked.expectNext("modes", "#honk");
  asked.numeric();
  expect(asked.isNext("modes", "#HONK")).toBe(true);
});

/** The WhoRow of "352 goose #honk ~u h fake.irc <nick> H :0 <nick>". */
const row = (nick: string) => whoRow(["#honk", "~u", "h", "fake.irc", nick, "H", `0 ${nick}`], "@+");

test("the rows of a WHO you asked for come with its 315; a WHO you did not ask for gives none", () => {
  const asked = newAsked();
  asked.whoRow(row("alice"));
  expect(asked.whoEnd("#honk")).toBeUndefined();
  asked.ask("who", "#honk");
  asked.whoRow(row("bob"));
  // The rows of the unasked WHO went with its 315: only bob is left.
  expect(asked.whoEnd("#HONK")).toEqual([row("bob")]);
});

test("clear forgets the rows of a WHO cut off before its 315", () => {
  const asked = newAsked();
  asked.whoRow(row("alice"));
  asked.clear();
  asked.ask("who", "#honk");
  expect(asked.whoEnd("#honk")).toEqual([]);
});
