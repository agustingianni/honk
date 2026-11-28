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
