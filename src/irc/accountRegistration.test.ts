import { describe, expect, test } from "bun:test";
import { AccountRegistrations } from "./accountRegistration.ts";

/** AccountRegistrations whose lines go to `shown`, and logins to `logins`. */
function setup() {
  const shown: string[] = [];
  const logins: string[] = [];
  const registrations = new AccountRegistrations({
    show: (_id, text) => void shown.push(text),
    login: (id, account, password) => void logins.push(`${id} ${account} ${password}`),
    fold: (_id, name) => name.toLowerCase(),
  });
  return { shown, logins, registrations };
}

describe("AccountRegistrations", () => {
  test("REGISTER SUCCESS shows the server's text and keeps the login", () => {
    const { shown, logins, registrations } = setup();
    registrations.asked("lab", "hunter2");
    registrations.reply("lab", "REGISTER", ["SUCCESS", "goose", "Account successfully registered"]);
    expect(shown).toEqual(["Registered the account goose: Account successfully registered."]);
    expect(logins).toEqual(["lab goose hunter2"]);
  });

  test("VERIFICATION_REQUIRED says how to verify; VERIFY SUCCESS then keeps the login", () => {
    const { shown, logins, registrations } = setup();
    registrations.asked("lab", "hunter2");
    registrations.reply("lab", "REGISTER", ["VERIFICATION_REQUIRED", "goose", "Account created, pending verification"]);
    expect(logins).toEqual([]);
    registrations.reply("lab", "VERIFY", ["SUCCESS", "goose", "Account successfully registered"]);
    expect(shown).toEqual([
      "The account goose waits for a code: Account created, pending verification.",
      "When you have the code, type /verify goose <code>",
      "Verified the account goose: Account successfully registered.",
    ]);
    expect(logins).toEqual(["lab goose hunter2"]);
  });

  test("after a FAIL REGISTER, or with no /register in this run, a success logs nothing in", () => {
    const { logins, registrations } = setup();
    registrations.asked("lab", "hunter2");
    registrations.failed("lab");
    registrations.reply("lab", "REGISTER", ["SUCCESS", "goose", "ok"]);
    registrations.reply("other", "VERIFY", ["SUCCESS", "goose", "ok"]);
    expect(logins).toEqual([]);
  });

  test("a failed second /register keeps the password of the account that waits for its code", () => {
    const { logins, registrations } = setup();
    registrations.asked("lab", "pw1");
    registrations.reply("lab", "REGISTER", ["VERIFICATION_REQUIRED", "goose", "check your email"]);
    registrations.asked("lab", "pw2");
    registrations.failed("lab");
    registrations.reply("lab", "VERIFY", ["SUCCESS", "Goose", "ok"]);
    expect(logins).toEqual(["lab Goose pw1"]);
  });

  test("each account waits with its own password", () => {
    const { logins, registrations } = setup();
    registrations.asked("lab", "pw1");
    registrations.reply("lab", "REGISTER", ["VERIFICATION_REQUIRED", "goose", "check your email"]);
    registrations.asked("lab", "pw2");
    registrations.reply("lab", "REGISTER", ["VERIFICATION_REQUIRED", "goose2", "check your email"]);
    registrations.reply("lab", "VERIFY", ["SUCCESS", "goose", "ok"]);
    expect(logins).toEqual(["lab goose pw1"]);
  });

  test("a REGISTER sent before the connection ended gets no answer, so its password is dropped", () => {
    const { logins, registrations } = setup();
    registrations.asked("lab", "pw1");
    registrations.connectionLost("lab");
    registrations.asked("lab", "pw2");
    registrations.reply("lab", "REGISTER", ["SUCCESS", "goose", "ok"]);
    expect(logins).toEqual(["lab goose pw2"]);
  });
});
