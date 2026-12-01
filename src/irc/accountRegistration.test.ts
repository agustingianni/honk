import { describe, expect, test } from "bun:test";
import { AccountRegistrations, capKeys } from "./accountRegistration.ts";

/** AccountRegistrations whose lines go to `shown` as "kind: text", and logins to `logins`. */
function setup() {
  const shown: string[] = [];
  const logins: string[] = [];
  const registrations = new AccountRegistrations({
    show: (_id, kind, text) => void shown.push(`${kind}: ${text}`),
    login: (id, account, password) => void logins.push(`${id} ${account} ${password}`),
  });
  return { shown, logins, registrations };
}

describe("AccountRegistrations", () => {
  test("capKeys reads the keys of the cap value, with their values", () => {
    expect([...capKeys("before-connect,email-required,min-password-length=8")]).toEqual([
      ["before-connect", ""],
      ["email-required", ""],
      ["min-password-length", "8"],
    ]);
    expect(capKeys("").size).toBe(0);
  });

  test("REGISTER SUCCESS shows the server's text and keeps the login", () => {
    const { shown, logins, registrations } = setup();
    registrations.asked("lab", "hunter2");
    registrations.reply("lab", "REGISTER", ["SUCCESS", "goose", "Account successfully registered"]);
    expect(shown).toEqual(["system: Registered the account goose: Account successfully registered."]);
    expect(logins).toEqual(["lab goose hunter2"]);
  });

  test("VERIFICATION_REQUIRED says how to verify; VERIFY SUCCESS then keeps the login", () => {
    const { shown, logins, registrations } = setup();
    registrations.asked("lab", "hunter2");
    registrations.reply("lab", "REGISTER", ["VERIFICATION_REQUIRED", "goose", "Account created, pending verification"]);
    expect(logins).toEqual([]);
    registrations.reply("lab", "VERIFY", ["SUCCESS", "goose", "Account successfully registered"]);
    expect(shown).toEqual([
      "system: The account goose waits for a code: Account created, pending verification.",
      "system: When you have the code, type /verify goose <code>",
      "system: Verified the account goose: Account successfully registered.",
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
});
