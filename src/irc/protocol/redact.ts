/**
 * A line for the trace, sent or received (an echo), with passwords hidden: PASS, OPER,
 * NickServ IDENTIFY (all after our account name: a password may have spaces) and the
 * SASL payload. `sasl` is the mechanism in use: its name in "AUTHENTICATE PLAIN" stays.
 *
 *   redact("PRIVMSG NickServ :IDENTIFY goose correct horse", "goose", undefined)
 *   -> "PRIVMSG NickServ :IDENTIFY goose <hidden>"
 */

import type { Mechanism } from "./sasl.ts";

export function redact(line: string, account: string, sasl: Mechanism | undefined): string {
  const prefix = /^(@\S+ )?(:\S+ )?/.exec(line)?.[0] ?? "";
  const body = line.slice(prefix.length);
  const hide = (kept: string) => `${prefix}${kept}<hidden>`;
  if (/^PASS /i.test(body)) return hide(body.slice(0, 5));
  const oper = /^OPER \S+ /i.exec(body);
  if (oper) return hide(oper[0]);
  const identify = /^(?:PRIVMSG NickServ :|NS |NICKSERV )IDENTIFY /i.exec(body);
  if (identify) {
    const rest = body.slice(identify[0].length);
    return hide(identify[0] + (rest.startsWith(`${account} `) ? `${account} ` : ""));
  }
  const auth = /^AUTHENTICATE (\S+)$/.exec(body)?.[1];
  if (auth !== undefined && auth !== "+" && auth !== sasl?.name) return hide("AUTHENTICATE ");
  return line;
}

/**
 * Services commands whose arguments can hold a password, a registration code or an
 * email address (NickServ, ChanServ and SaslServ on Atheme, Anope and Ergo).
 */
const SECRET_COMMAND =
  /^(identify|id|login|auth|register|verify|confirm|ghost|recover|regain|release|group|drop|setpass|set\s+pass(?:word)?)\s+\S/i;

/**
 * Your line `text` to `target` as the Log keeps it: to a services nick (one that ends in
 * "Serv", such as NickServ, maybe with "@" and its server), the arguments of a command
 * that can hold a password are "(hidden)". Other lines stay as they are.
 *
 *   hidePasswords("NickServ", "IDENTIFY goose hunter2")     -> "IDENTIFY (hidden)"
 *   hidePasswords("NickServ", "SET PASSWORD correct horse") -> "SET PASSWORD (hidden)"
 *   hidePasswords("alice", "identify yourself")             -> "identify yourself"
 */
export function hidePasswords(target: string, text: string): string {
  if (!/^\w*serv(@|$)/i.test(target)) return text;
  const command = SECRET_COMMAND.exec(text)?.[1];
  return command === undefined ? text : `${command} (hidden)`;
}
