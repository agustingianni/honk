/**
 * The shape of honk's own long messages, such as a rejected certificate: first what
 * happened, then what to do, each on a line of its own. A command or config snippet gets
 * a line of its own too, with two more spaces of indent and no period, so a drag over it
 * copies only the command. The chat shows each "\n" as a new row under the text (#488):
 *
 *   The TLS certificate of irc.example.org:6697 was rejected: it has expired.
 *   honk stopped reconnecting.
 *   Check the host and port, then type:
 *     /connect
 *
 * A server's text inside such a message goes through oneLine (safeText.ts) first.
 */

/**
 * The lines of one of honk's own messages, joined with "\n". The chat shows each one on a
 * row of its own, under the text (see LinkedText): first what happened, then what to do.
 */
export function lines(...rows: string[]): string {
  return rows.join("\n");
}

/**
 * A command or config snippet on a line of its own, after the sentence that leads to it:
 * two more spaces of indent and no period, so a drag over it copies only the command.
 *
 *   "To forget it, type:" + command("/close") -> "To forget it, type:\n  /close"
 */
export function command(text: string): string {
  return `\n  ${text}`;
}

/**
 * `text` with a period at its end, unless it ends with a command line, which never gets one:
 *
 *   sentence("port 22 is below 1024") -> "port 22 is below 1024."
 *   sentence("It is off.\nTo allow it, type:\n  /on") -> unchanged
 */
export function sentence(text: string): string {
  return /\.$|\n {2}[^\n]*$/.test(text) ? text : `${text}.`;
}
