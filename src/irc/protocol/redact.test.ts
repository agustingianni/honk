import { expect, test } from "bun:test";
import { hidePasswords } from "./redact.ts";

test("the arguments of a login or a registration to a services nick are hidden", () => {
  expect(hidePasswords("NickServ", "IDENTIFY goose hunter2")).toBe("IDENTIFY (hidden)");
  expect(hidePasswords("NickServ", "identify hunter2")).toBe("identify (hidden)");
  expect(hidePasswords("NickServ", "REGISTER hunter2 me@example.org")).toBe("REGISTER (hidden)");
  expect(hidePasswords("NickServ", "GHOST goose hunter2")).toBe("GHOST (hidden)");
  expect(hidePasswords("NickServ", "SET PASSWORD correct horse")).toBe("SET PASSWORD (hidden)");
  expect(hidePasswords("ChanServ", "IDENTIFY #honk hunter2")).toBe("IDENTIFY (hidden)");
  expect(hidePasswords("SaslServ", "LOGIN goose hunter2")).toBe("LOGIN (hidden)");
  // A target with the services server, as libera asks for.
  expect(hidePasswords("NickServ@services.libera.chat", "ID hunter2")).toBe("ID (hidden)");
});

test("other lines to a services nick, and lines to anyone else, stay as they are", () => {
  expect(hidePasswords("NickServ", "INFO goose")).toBe("INFO goose");
  expect(hidePasswords("NickServ", "SET EMAIL me@example.org")).toBe("SET EMAIL me@example.org");
  expect(hidePasswords("NickServ", "REGISTER")).toBe("REGISTER");
  expect(hidePasswords("alice", "identify yourself, please")).toBe("identify yourself, please");
  expect(hidePasswords("#honk", "IDENTIFY goose hunter2")).toBe("IDENTIFY goose hunter2");
});
