import { expect, test } from "bun:test";
import { hideSecrets } from "./probe.ts";

test.each([
  // REGISTER puts the password first, then an email: hide both.
  ["PRIVMSG NickServ :REGISTER labpass goose@lab.localhost", "PRIVMSG NickServ :REGISTER <hidden>"],
  ["PRIVMSG NickServ :REGISTER labpass", "PRIVMSG NickServ :REGISTER <hidden>"],
  ["PRIVMSG NickServ :register pässwörd-日本 umlaut@lab.localhost", "PRIVMSG NickServ :register <hidden>"],
  // IDENTIFY puts the account first: keep it.
  ["PRIVMSG NickServ :IDENTIFY goose labpass", "PRIVMSG NickServ :IDENTIFY goose <hidden>"],
  ["PASS labpass", "PASS <hidden>"],
  ["AUTHENTICATE Z29vc2UAZ29vc2UAbGFicGFzcw==", "AUTHENTICATE <hidden>"],
  ["AUTHENTICATE PLAIN", "AUTHENTICATE PLAIN"],
  ["PRIVMSG #lab :REGISTER labpass", "PRIVMSG #lab :REGISTER labpass"],
])("hideSecrets(%p) is %p", (line, want) => {
  expect(hideSecrets(line)).toBe(want);
});
