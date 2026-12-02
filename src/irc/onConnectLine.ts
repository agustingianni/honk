/**
 * The words honk fills in, in a line of a server's "onConnect". There is one: `$nick`,
 * your nick on that server when the line runs, which with altNicks may not be the
 * configured one. Only the exact lowercase word: no other case, no longer word, and no
 * escape, so a password with "$" in it never changes.
 *
 *   withNick("/mode $nick +x", "goose_")    -> "/mode goose_ +x"
 *   withNick("/msg bot hi $nick:", "goose_") -> "/msg bot hi goose_:"
 *   withNick("/msg bot $nickname", "goose_") -> "/msg bot $nickname"
 *   withNick("/oper goose pa$$word", "goose_") -> "/oper goose pa$$word"
 */
export function withNick(line: string, nick: string): string {
  // A function, not a string: "$&" or "$$" in a nick would be replacement patterns.
  return line.replace(/\$nick(?![A-Za-z0-9_])/g, () => nick);
}
