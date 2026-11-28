/**
 * How honk reports a bug in itself: in its handling of a line from the server, or of
 * another protocol event. IrcManager shows the text in *status, once per key.
 */

import { commandOf } from "./ircLine.ts";

/** The longest part of a line that a report shows. An IRC message is 512 bytes. */
const MAX_LINE_IN_REPORT = 512;

/**
 * How to report what honk's handling of `line` threw: the text for *status, and a key
 * that is the same for the same bug on the same kind of line.
 *
 *   "A bug in honk: it could not handle this line from the server
 *    (no buffer, at onNumeric (manager.ts:1620:11)): :srv 470 goose #a #b :Forwarding"
 */
export function describeLineError(line: string, err: unknown): { key: string; text: string } {
  const { reason, where } = describeError(err);
  const shown =
    line.length > MAX_LINE_IN_REPORT ? `${line.slice(0, MAX_LINE_IN_REPORT)}...` : line;
  return {
    key: `${commandOf(line)} ${reason}`,
    text: `A bug in honk: it could not handle this line from the server (${reason}${where}): ${shown}`,
  };
}

/**
 * How to report what honk's handling of a protocol event threw (a state change, a
 * closed batch), as describeLineError does for a line. The key is the same for the same
 * bug on the same event.
 *
 *   "A bug in honk: it could not handle the batch-end event (no buffer, at onBatchEnd (manager.ts:1480:9))"
 */
export function describeEventError(event: string, err: unknown): { key: string; text: string } {
  const { reason, where } = describeError(err);
  return {
    key: `event ${event} ${reason}`,
    text: `A bug in honk: it could not handle the ${event} event (${reason}${where})`,
  };
}

/** What `err` says, and ", at <first stack frame>" (paths cut to the file name) or "". */
function describeError(err: unknown): { reason: string; where: string } {
  const reason = err instanceof Error ? err.message || err.name : String(err);
  // The first stack frame says which function failed.
  const frame =
    err instanceof Error
      ? err.stack
          ?.split("\n")
          .find((l) => l.trimStart().startsWith("at "))
          ?.trim()
          .replace(/[^\s(]*\//g, "")
      : undefined;
  return { reason, where: frame ? `, ${frame}` : "" };
}

/**
 * `fn`, but what it throws is dropped. For a callback that only reports something, and
 * must not turn one bug into two.
 */
export function neverThrow<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void {
  return (...args) => {
    try {
      fn(...args);
    } catch {
      // Dropped on purpose.
    }
  };
}
