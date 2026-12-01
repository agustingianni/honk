/**
 * Making an account on the server from honk, with IRCv3 draft/account-registration
 * (https://ircv3.net/specs/extensions/account-registration):
 *
 *   /register goose@example.org hunter2 -> REGISTER * goose@example.org hunter2
 *   <- REGISTER VERIFICATION_REQUIRED goose :Account created, pending verification; ...
 *   /verify goose 39281                 -> VERIFY goose 39281
 *   <- VERIFY SUCCESS goose :Account successfully registered
 *
 * "*" is your nick: the account is named after it. honk keeps the password in memory
 * only, from /register until the account is made, so that a reconnect logs in to it
 * with SASL. It never goes to the screen, the Log or the input history.
 */

import { usage } from "./commands.ts";
import { byteLength } from "./protocol/splitter.ts";
import type { MessageKind } from "../types.ts";

export { ACCOUNT_REGISTRATION_CAP } from "./protocol/registration.ts";

/**
 * The keys of the cap's value, with their values ("" for a key alone):
 *
 *   capKeys("before-connect,email-required,min-password-length=8")
 *   -> Map { "before-connect" => "", "email-required" => "", "min-password-length" => "8" }
 */
export function capKeys(value: string): Map<string, string> {
  const keys = new Map<string, string>();
  for (const token of value.split(",")) {
    if (!token) continue;
    const eq = token.indexOf("=");
    keys.set(eq === -1 ? token : token.slice(0, eq), eq === -1 ? "" : token.slice(eq + 1));
  }
  return keys;
}

/**
 * The params of REGISTER for the words after "/register", or why nothing goes out. The
 * first word is the email address, or "*" for none; the rest of the line is the
 * password. `capValue` is the value of the cap the server offered. A text never holds
 * the password.
 *
 *   registerParams("goose@example.org hunter2", "") -> ["*", "goose@example.org", "hunter2"]
 *   registerParams("* hunter2", "email-required")   -> "This server needs an email address: ..."
 */
export function registerParams(words: string, capValue: string): string[] | string {
  const m = /^(\S+)\s+(.+)$/.exec(words.trim());
  if (!m) return usage("register");
  const [, email = "", password = ""] = m;
  if (email !== "*" && !/^[^@:\s]+@\S+$/.test(email)) {
    return `The first word must be your email address, or * for none. ${usage("register")}`;
  }
  const keys = capKeys(capValue);
  if (email === "*" && keys.has("email-required")) {
    return "This server needs an email address: /register <email> <password>";
  }
  const min = Number(keys.get("min-password-length"));
  const max = Number(keys.get("max-password-length"));
  const bytes = byteLength(password);
  if (min > 0 && bytes < min) return `The password is too short: this server needs at least ${min} bytes.`;
  if (max > 0 && bytes > max) return `The password is too long: this server takes at most ${max} bytes.`;
  return ["*", email, password];
}

export interface AccountRegistrationHost {
  /** Shows a line in the Buffer you are in, or in *status when you are on another server. */
  show(serverId: string, kind: MessageKind, text: string): void;
  /** The account is made and we are logged in to it: keep the login for this run. */
  login(serverId: string, account: string, password: string): void;
}

/** Without the server's text: "Account successfully registered." -> "Account successfully registered". */
const reasonOf = (text: string) => text.trim().replace(/\.+$/, "");

/**
 * The /register of each server that waits for its answer, and the answers: REGISTER
 * SUCCESS, REGISTER VERIFICATION_REQUIRED and VERIFY SUCCESS. A FAIL shows as any other
 * standard reply does (describeStandardReply), and `failed` forgets the password.
 */
export class AccountRegistrations {
  /** The password of the last /register, by server, until the account is made. */
  private readonly passwords = new Map<string, string>();

  constructor(private readonly host: AccountRegistrationHost) {}

  /** You sent REGISTER with `password`. */
  asked(serverId: string, password: string): void {
    this.passwords.set(serverId, password);
  }

  /** FAIL REGISTER: the account was not made, so its password is not needed. */
  failed(serverId: string): void {
    this.passwords.delete(serverId);
  }

  /** The server is closed: nothing will answer. */
  forget(serverId: string): void {
    this.passwords.delete(serverId);
  }

  /**
   * A REGISTER or VERIFY line from the server: "REGISTER SUCCESS goose :Account
   * successfully registered". Another status is shown with the server's text.
   */
  reply(serverId: string, command: "REGISTER" | "VERIFY", params: readonly string[]): void {
    const [status = "", account = "", text = ""] = params;
    const reason = reasonOf(text);
    const says = reason ? `: ${reason}.` : ".";
    if (status === "VERIFICATION_REQUIRED") {
      this.host.show(serverId, "system", `The account ${account} waits for a code${says}`);
      this.host.show(serverId, "system", `When you have the code, type /verify ${account} <code>`);
      return;
    }
    if (status !== "SUCCESS") return this.host.show(serverId, "system", `${command} ${status} ${account}${says}`);
    this.host.show(serverId, "system", `${command === "REGISTER" ? "Registered" : "Verified"} the account ${account}${says}`);
    const password = this.passwords.get(serverId);
    if (password === undefined) return;
    this.passwords.delete(serverId);
    this.host.login(serverId, account, password);
  }
}
