/**
 * Passwords kept out of what honk writes down: redact() for the trace, and
 * hidePasswords() for the Log.
 */

import { type Casemapping, nameKey } from "./casemapping.ts";
import type { Mechanism } from "./sasl.ts";

/**
 * A line for the trace, sent or received (an echo), with passwords hidden: PASS, OPER,
 * NickServ IDENTIFY (all after our account name: a password may have spaces), the
 * SASL payload, and the password of REGISTER and the code of VERIFY
 * (draft/account-registration). `sasl` is the mechanism in use: its name in
 * "AUTHENTICATE PLAIN" stays.
 *
 *   redact("PRIVMSG NickServ :IDENTIFY goose correct horse", "goose", undefined)
 *   -> "PRIVMSG NickServ :IDENTIFY goose <hidden>"
 *   redact("REGISTER * goose@example.org :correct horse", "goose", undefined)
 *   -> "REGISTER * goose@example.org <hidden>"
 */
export function redact(line: string, account: string, sasl: Mechanism | undefined): string {
  const prefix = /^(@\S+ )?(:\S+ )?/.exec(line)?.[0] ?? "";
  const body = line.slice(prefix.length);
  const hide = (kept: string) => `${prefix}${kept}<hidden>`;
  if (/^PASS /i.test(body)) return hide(body.slice(0, 5));
  const oper = /^OPER \S+ /i.exec(body);
  if (oper) return hide(oper[0]);
  // All after the account (and the email) is the secret. The server's replies, such as
  // ":srv REGISTER SUCCESS goose :Account created", have a source and hold none. Ours
  // have none, so "VERIFY success 39281" for the account "success" is hidden too.
  const fromServer = /(?:^| ):\S+ $/.test(prefix);
  if (!(fromServer && /^(?:REGISTER|VERIFY) (?:SUCCESS|VERIFICATION_REQUIRED) /.test(body))) {
    const kept = /^(?:REGISTER \S+ \S+ |VERIFY \S+ )/i.exec(body)?.[0];
    if (kept) return hide(kept);
  }
  const identify = /^(?:PRIVMSG NickServ :|NS |NICKSERV )IDENTIFY /i.exec(body);
  if (identify) {
    const rest = body.slice(identify[0].length);
    return hide(identify[0] + (rest.startsWith(`${account} `) ? `${account} ` : ""));
  }
  const auth = /^AUTHENTICATE (\S+)$/.exec(body)?.[1];
  if (auth !== undefined && auth !== "+" && auth !== sasl?.name) return hide("AUTHENTICATE ");
  // Any other login to a services nick, as the Log hides it: "PRIVMSG Q :AUTH (hidden)".
  const msg = /^(PRIVMSG (\S+) :)(.*)$/i.exec(body);
  if (msg) return `${prefix}${msg[1]}${hidePasswords(msg[2]!, msg[3]!)}`;
  return line;
}

/**
 * A services nick: one that ends in "Serv" (NickServ, ChanServ, SaslServ), QuakeNet's Q,
 * Undernet's X, or ZNC's *nickserv, maybe with "@" and its server.
 *
 *   NickServ, NickServ@services.libera.chat, Q@CServe.quakenet.org, *nickserv
 */
const SERVICES_NICK = /^(?:\*?\w*serv|q|x)(?:@|$)/i;

/** True if `nick` is a services nick (see SERVICES_NICK). */
export function isServicesNick(nick: string): boolean {
  return SERVICES_NICK.test(nick);
}

/**
 * Services commands whose arguments can hold a password, a registration code or an
 * email address (Atheme, Anope, Ergo, QuakeNet's Q, Undernet's X). The command, and for
 * "SET #honk PASSWORD" what comes before the password, stays.
 */
const SECRET_COMMAND =
  /^\s*(identify|id|login|auth|register|verify|confirm|ghost|recover|regain|release|group|drop|setpass|resetpass|newpass|(?:sa)?set\s+(?:\S+\s+)?pass(?:word)?)\s+\S/i;

/** ZNC's *nickserv module: each of its commands ("set <password>") can hold one. */
const ANY_COMMAND = /^\s*(\S+)\s+\S/;

/**
 * Your Line `text` to `target` as the Log keeps it: to a services nick, the arguments
 * of a command that can hold a password are "(hidden)". Other Lines stay as they are.
 *
 *   hidePasswords("NickServ", "IDENTIFY goose hunter2")     -> "IDENTIFY (hidden)"
 *   hidePasswords("NickServ", "SET PASSWORD correct horse") -> "SET PASSWORD (hidden)"
 *   hidePasswords("alice", "identify yourself")             -> "identify yourself"
 */
export function hidePasswords(target: string, text: string): string {
  if (!isServicesNick(target)) return text;
  const command = (target.startsWith("*") ? ANY_COMMAND : SECRET_COMMAND).exec(text)?.[1];
  return command === undefined ? text : `${command} (hidden)`;
}

/**
 * A Line `from` someone in the DM `dm`, as the Log keeps it. In a services DM, each Line
 * the service did not write is yours, even from a nick you had before, and gets
 * hidePasswords. `casemapping` is the server's, to tell the service's own Lines.
 *
 *   hideYourPasswords("NickServ", "goose_", "GHOST goose hunter2", "rfc1459") -> "GHOST (hidden)"
 */
export function hideYourPasswords(dm: string, from: string, text: string, casemapping: Casemapping): string {
  if (!isServicesNick(dm) || nameKey(from, casemapping) === nameKey(dm, casemapping)) return text;
  return hidePasswords(dm, text);
}
