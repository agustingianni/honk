import { expect, test } from "bun:test";
import { withNick } from "./onConnectLine.ts";

test("$nick becomes the nick, also before a comma or a colon", () => {
  expect(withNick("/mode $nick +x", "goose_")).toBe("/mode goose_ +x");
  expect(withNick("/msg bot hi $nick, $nick: $nick", "goose_")).toBe("/msg bot hi goose_, goose_: goose_");
});

test("a longer word or another case stays as typed", () => {
  for (const line of ["/msg bot $nickname", "/msg bot $NICK", "/msg bot $Nick", "/msg bot $nick_2", "/msg bot $nick9"]) {
    expect(withNick(line, "goose_")).toBe(line);
  }
});

test("$ is no escape: $$ stays as typed, and a password with $ in it does not change", () => {
  expect(withNick("/oper goose pa$$word", "goose_")).toBe("/oper goose pa$$word");
  expect(withNick("/oper goose $$", "goose_")).toBe("/oper goose $$");
  // "$$nick" is a "$" and then $nick.
  expect(withNick("/msg bot $$nick", "goose_")).toBe("/msg bot $goose_");
});

test("a nick with $ in it is put in as it is", () => {
  expect(withNick("/mode $nick +x", "a$&b")).toBe("/mode a$&b +x");
});
