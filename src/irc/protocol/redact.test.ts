import { expect, test } from "bun:test";
import { hidePasswords, hideYourPasswords, redact } from "./redact.ts";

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

test("QuakeNet's Q, Undernet's X and ZNC's *nickserv count, and so do more password commands", () => {
  expect(hidePasswords("Q@CServe.quakenet.org", "AUTH goose hunter2")).toBe("AUTH (hidden)");
  expect(hidePasswords("Q", "NEWPASS old new new")).toBe("NEWPASS (hidden)");
  expect(hidePasswords("X@channels.undernet.org", "LOGIN goose hunter2")).toBe("LOGIN (hidden)");
  expect(hidePasswords("*nickserv", "set hunter2")).toBe("set (hidden)");
  expect(hidePasswords("NickServ", "SASET goose PASSWORD hunter2")).toBe("SASET goose PASSWORD (hidden)");
  expect(hidePasswords("ChanServ", "SET #honk PASSWORD hunter2")).toBe("SET #honk PASSWORD (hidden)");
  expect(hidePasswords("NickServ", "RESETPASS goose")).toBe("RESETPASS (hidden)");
  expect(hidePasswords("NickServ", "  identify hunter2")).toBe("identify (hidden)");
});

test("other lines to a services nick, and lines to anyone else, stay as they are", () => {
  expect(hidePasswords("NickServ", "INFO goose")).toBe("INFO goose");
  expect(hidePasswords("NickServ", "SET EMAIL me@example.org")).toBe("SET EMAIL me@example.org");
  expect(hidePasswords("NickServ", "REGISTER")).toBe("REGISTER");
  expect(hidePasswords("alice", "identify yourself, please")).toBe("identify yourself, please");
  expect(hidePasswords("#honk", "IDENTIFY goose hunter2")).toBe("IDENTIFY goose hunter2");
});

test("in a services DM, every Line the service did not write is yours, by the server's casemapping", () => {
  expect(hideYourPasswords("NickServ", "goose_", "GHOST goose hunter2", "rfc1459")).toBe("GHOST (hidden)");
  // The service's own Lines, in any case, stay.
  expect(hideYourPasswords("NickServ", "nickserv", "IDENTIFY is how you log in", "ascii")).toBe("IDENTIFY is how you log in");
  expect(hideYourPasswords("alice", "goose", "IDENTIFY goose hunter2", "ascii")).toBe("IDENTIFY goose hunter2");
});

test("the trace hides a password to any services nick, as the Log does", () => {
  expect(redact("PRIVMSG Q@CServe.quakenet.org :AUTH goose hunter2", "goose", undefined)).toBe(
    "PRIVMSG Q@CServe.quakenet.org :AUTH (hidden)",
  );
  expect(redact(":goose!g@h PRIVMSG NickServ :GHOST goose hunter2", "goose", undefined)).toBe(
    ":goose!g@h PRIVMSG NickServ :GHOST (hidden)",
  );
  expect(redact("PRIVMSG alice :AUTH is fine here", "goose", undefined)).toBe("PRIVMSG alice :AUTH is fine here");
});

test("the trace hides the password of REGISTER and the code of VERIFY, not the server's replies", () => {
  expect(redact("REGISTER * goose@example.org hunter2", "goose", undefined)).toBe("REGISTER * goose@example.org <hidden>");
  expect(redact("REGISTER * * :correct horse", "goose", undefined)).toBe("REGISTER * * <hidden>");
  expect(redact("VERIFY goose 39281", "goose", undefined)).toBe("VERIFY goose <hidden>");
  const replies = [
    ":fake.irc REGISTER SUCCESS goose :Account successfully registered",
    ":fake.irc REGISTER VERIFICATION_REQUIRED goose :Account created, pending verification",
    ":fake.irc VERIFY SUCCESS goose :Account successfully registered",
  ];
  for (const line of replies) expect(redact(line, "goose", undefined)).toBe(line);
  // Our own line to the account "success" has no source: it is not a reply.
  expect(redact("VERIFY success 39281", "success", undefined)).toBe("VERIFY success <hidden>");
});
