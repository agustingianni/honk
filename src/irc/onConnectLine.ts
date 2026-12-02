/**
 * What honk reads in a line of a server's "onConnect" (#363): a "/delay" line, and the
 * word `$nick` in the other lines.
 */

/**
 * The pause of an onConnect "/delay <seconds>" line, in ms: more than 0 and at most 60
 * seconds. Undefined for any other line, null for a /delay honk can't use.
 *
 *   "/delay 2" -> 2000    "/delay 0.5" -> 500    "/delay 61" -> null    "/msg bot hi" -> undefined
 */
export function onConnectDelay(line: string): number | null | undefined {
  const arg = /^\/delay(?:\s+(.*))?$/is.exec(line.trim());
  if (!arg) return undefined;
  const text = arg[1]?.trim() ?? "";
  const seconds = /^(?:\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : NaN;
  return seconds > 0 && seconds <= 60 ? Math.round(seconds * 1000) : null;
}

/**
 * `line` with each `$nick` as `nick`, your nick on the server when the line runs (with
 * altNicks it may not be the configured one). Only that exact lowercase word, with no
 * escape, so a password with "$" in it never changes.
 *
 *   withNick("/mode $nick +x", "goose_")       -> "/mode goose_ +x"
 *   withNick("/oper goose pa$$word", "goose_") -> "/oper goose pa$$word"
 */
export function withNick(line: string, nick: string): string {
  // A function, not a string: "$&" or "$$" in a nick would be replacement patterns.
  return line.replace(/\$nick(?!\w)/g, () => nick);
}
