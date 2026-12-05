import { expect, test } from "bun:test";
import { buffer, server } from "../testFixtures.ts";
import { Drafts } from "./drafts.ts";

const draft = (text: string) => ({ text, cursor: text.length });

test("take gives a buffer's draft once, and a buffer with none gets nothing", () => {
  const drafts = new Drafts();
  drafts.put("libera", "#rust", draft("I think the borrow"));
  expect(drafts.take("libera", "#go")).toBeUndefined();
  expect(drafts.take("oftc", "#rust")).toBeUndefined();
  expect(drafts.take("libera", "#rust")).toEqual(draft("I think the borrow"));
  expect(drafts.take("libera", "#rust")).toBeUndefined();
});

test("an empty text forgets the buffer's draft", () => {
  const drafts = new Drafts();
  drafts.put("libera", "#rust", draft("half"));
  drafts.put("libera", "#rust", draft(""));
  expect(drafts.take("libera", "#rust")).toBeUndefined();
});

test("prune forgets the drafts of closed buffers and servers, and keeps the rest", () => {
  const drafts = new Drafts();
  drafts.put("libera", "#Rust", draft("kept, the name differs only in case"));
  drafts.put("libera", "#closed", draft("gone"));
  drafts.put("libera", "", draft("the server buffer stays"));
  drafts.put("oftc", "#debian", draft("its server is gone"));
  drafts.prune([server("libera", [buffer("#rust")])]);
  expect(drafts.take("libera", "#Rust")?.text).toBe("kept, the name differs only in case");
  expect(drafts.take("libera", "#closed")).toBeUndefined();
  expect(drafts.take("libera", "")?.text).toBe("the server buffer stays");
  expect(drafts.take("oftc", "#debian")).toBeUndefined();
});
