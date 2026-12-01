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

import { wholeNumber } from "./protocol/isupport.ts";
import { parseKv } from "./protocol/registration.ts";
import { reasonOf } from "./replies.ts";

export { ACCOUNT_REGISTRATION_CAP } from "./protocol/registration.ts";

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
  // Split at the first space, with no regex: one that backtracks over many spaces is slow.
  const line = words.trim();
  const space = line.search(/\s/);
  const email = space === -1 ? line : line.slice(0, space);
  const password = space === -1 ? "" : line.slice(space).trim();
  if (!password) return usage("register");
  if (email !== "*" && !/^[^@:\s]+@\S+$/.test(email)) {
    return `The first word must be your email address, or * for none. ${usage("register")}`;
  }
  const keys = parseKv(capValue);
  if (email === "*" && keys.has("email-required")) {
    return "This server needs an email address: /register <email> <password>";
  }
  const min = wholeNumber(keys.get("min-password-length")) ?? 0;
  const max = wholeNumber(keys.get("max-password-length")) ?? 0;
  const bytes = byteLength(password);
  if (min > 0 && bytes < min) return `The password is too short: this server needs at least ${min} bytes.`;
  if (max > 0 && bytes > max) return `The password is too long: this server takes at most ${max} bytes.`;
  return ["*", email, password];
}

export interface AccountRegistrationHost {
  /** Shows a line in the Buffer you are in, or in *status when you are on another server. */
  show(serverId: string, text: string): void;
  /** The account is made and we are logged in to it: keep the login for this run. */
  login(serverId: string, account: string, password: string): void;
  /** The name as the server compares names, to find an account by name: see nameKey. */
  fold(serverId: string, name: string): string;
}

/**
 * The /register of each server that waits for its answer, and the answers: REGISTER
 * SUCCESS, REGISTER VERIFICATION_REQUIRED and VERIFY SUCCESS. A FAIL shows as any other
 * standard reply does (describeStandardReply); `failed` drops its password.
 *
 * Each REGISTER gets one answer, in order, so the passwords sent wait in a queue. One
 * that gets VERIFICATION_REQUIRED then waits for VERIFY SUCCESS, by account:
 *
 *   /register a@b pw1 -> VERIFICATION_REQUIRED goose  (pw1 waits for goose)
 *   /register a@b pw2 -> FAIL REGISTER ACCOUNT_EXISTS  (pw2 is dropped)
 *   /verify goose 1   -> VERIFY SUCCESS goose          (logs in with pw1)
 */
export class AccountRegistrations {
  /** The passwords of the REGISTER lines sent on this connection, oldest first, by server. */
  private readonly sent = new Map<string, string[]>();
  /** The password of each account that waits for VERIFY, by server and folded account. */
  private readonly unverified = new Map<string, Map<string, string>>();

  constructor(private readonly host: AccountRegistrationHost) {}

  /** You sent REGISTER with `password`. */
  asked(serverId: string, password: string): void {
    const queue = this.sent.get(serverId) ?? [];
    queue.push(password);
    this.sent.set(serverId, queue);
  }

  /** FAIL REGISTER: the oldest REGISTER made no account, so its password is not needed. */
  failed(serverId: string): void {
    this.sent.get(serverId)?.shift();
  }

  /** The connection ended: a REGISTER sent on it gets no answer. An account that waits for VERIFY still does. */
  connectionLost(serverId: string): void {
    this.sent.delete(serverId);
  }

  /** The server is closed: nothing will answer. */
  forget(serverId: string): void {
    this.sent.delete(serverId);
    this.unverified.delete(serverId);
  }

  /**
   * A REGISTER or VERIFY line from the server: "REGISTER SUCCESS goose :Account
   * successfully registered". Another status is shown with the server's text.
   */
  reply(serverId: string, command: "REGISTER" | "VERIFY", params: readonly string[]): void {
    const [status = "", account = "", text = ""] = params;
    const reason = reasonOf(text);
    const says = reason ? `: ${reason}.` : ".";
    const key = this.host.fold(serverId, account);
    // The answer to the oldest REGISTER, whatever it says.
    const password = command === "REGISTER" ? this.sent.get(serverId)?.shift() : undefined;
    if (status === "VERIFICATION_REQUIRED") {
      if (password !== undefined) {
        const waiting = this.unverified.get(serverId) ?? new Map<string, string>();
        waiting.set(key, password);
        this.unverified.set(serverId, waiting);
      }
      this.host.show(serverId, `The account ${account} waits for a code${says}`);
      this.host.show(serverId, `When you have the code, type /verify ${account} <code>`);
      return;
    }
    if (status !== "SUCCESS") return this.host.show(serverId, `${command} ${status} ${account}${says}`);
    this.host.show(serverId, `${command === "REGISTER" ? "Registered" : "Verified"} the account ${account}${says}`);
    const login = command === "REGISTER" ? password : this.unverified.get(serverId)?.get(key);
    this.unverified.get(serverId)?.delete(key);
    if (login !== undefined) this.host.login(serverId, account, login);
  }
}
