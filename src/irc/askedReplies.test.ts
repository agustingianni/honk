import { expect, test } from "bun:test";
import { AskedReplies } from "./askedReplies.ts";

test("a reply you asked for is answered once", () => {
  const asked = new AskedReplies();
  asked.ask("topic", "#honk");
  expect(asked.answered("topic", "#honk")).toBe(true);
  expect(asked.answered("topic", "#honk")).toBe(false);
});

test("a reply you did not ask for is not answered", () => {
  const asked = new AskedReplies();
  asked.ask("topic", "#honk");
  expect(asked.answered("modes", "#honk")).toBe(false);
  expect(asked.answered("topic", "#rust")).toBe(false);
  expect(asked.answered("topic", "#honk")).toBe(true);
});

test("the follow-up may be the next numeric only", () => {
  const asked = new AskedReplies();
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
  const asked = new AskedReplies();
  asked.ask("topic", "#honk");
  asked.ask("modes", "#honk");
  asked.ask("modes", "#rust");
  asked.failed("#honk");
  expect(asked.answered("topic", "#honk")).toBe(false);
  expect(asked.answered("modes", "#honk")).toBe(false);
  expect(asked.answered("modes", "#rust")).toBe(true);
});

test("clear forgets the asks and the follow-up", () => {
  const asked = new AskedReplies();
  asked.ask("topic", "#honk");
  asked.expectNext("modes", "#rust");
  asked.clear();
  expect(asked.answered("topic", "#honk")).toBe(false);
  asked.numeric();
  expect(asked.isNext("modes", "#rust")).toBe(false);
});

test("WHO, WHOWAS and NAMES asks are kept apart from each other and from the others (#365)", () => {
  const asked = new AskedReplies();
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
