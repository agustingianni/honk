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

test("the follow-up is taken by the next numeric only", () => {
  const asked = new AskedReplies();
  asked.expectNext("modes", "#honk");
  expect(asked.takeNext()).toEqual({ kind: "modes", channel: "#honk" });
  // Another numeric came between: the 329 that follows it is not the follow-up.
  expect(asked.takeNext()).toBeUndefined();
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
  expect(asked.takeNext()).toBeUndefined();
});
