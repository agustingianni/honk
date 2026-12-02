/**
 * Sending one message in several lines with IRCv3 draft/multiline (#178). The receive
 * side is in history.ts (multilineMessage).
 *
 *   multilineLimits("max-bytes=4096,max-lines=100") -> { maxBytes: 4096, maxLines: 100 }
 *   multilineLines("PRIVMSG", "#honk", "ml1", [{ text: "one", concat: false }, { text: "two", concat: false }])
 *   -> ["BATCH +ml1 draft/multiline #honk",
 *       "@batch=ml1 PRIVMSG #honk one",
 *       "@batch=ml1 PRIVMSG #honk two",
 *       "BATCH -ml1"]
 */

import { MULTILINE_BATCH } from "./history.ts";
import { formatMessage } from "./message.ts";
import { byteLength, splitText } from "./splitter.ts";

/** What one multiline message may hold, from the cap value. No maxLines: only bytes count. */
export interface MultilineLimits {
  readonly maxBytes: number;
  readonly maxLines?: number;
}

/** One line of a batch. A `concat` line joins the line before it without a "\n". */
export interface MultilinePart {
  readonly text: string;
  readonly concat: boolean;
}

/**
 * The limits in the value of draft/multiline. Undefined without a valid max-bytes,
 * which the spec requires: honk then sends no batch.
 */
export function multilineLimits(value: string | undefined): MultilineLimits | undefined {
  const keys = new Map<string, number>();
  for (const pair of (value ?? "").split(",")) {
    const [k = "", v = ""] = pair.split("=");
    if (/^[1-9]\d*$/.test(v)) keys.set(k, Number(v));
  }
  const maxBytes = keys.get("max-bytes");
  if (maxBytes === undefined) return undefined;
  const maxLines = keys.get("max-lines");
  return maxLines === undefined ? { maxBytes } : { maxBytes, maxLines };
}

/**
 * The bytes of a multiline message as the limit counts them: its lines joined with
 * "\n". Counting the "\n" too is on the safe side of the spec's "total byte length".
 */
export function multilineBytes(text: string): number {
  return byteLength(text);
}

/**
 * The parts of `text` in a batch: one per line, and a line longer than `budget` bytes
 * cut into parts that join with draft/multiline-concat.
 *
 *   multilineParts("ab cd\nef", 3) -> [{ "ab ", false }, { "cd", true }, { "ef", false }]
 */
export function multilineParts(text: string, budget: number): MultilinePart[] {
  return text.split("\n").flatMap((line) => splitText(line, budget).map((part, i) => ({ text: part, concat: i > 0 })));
}

/** True when `parts` fit in one message under `limits`. */
export function fitsMultiline(text: string, parts: readonly MultilinePart[], limits: MultilineLimits): boolean {
  return parts.length <= (limits.maxLines ?? Infinity) && multilineBytes(text) <= limits.maxBytes;
}

/** The wire lines of one batch with reference `ref`, as in the example at the top. */
export function multilineLines(
  command: "PRIVMSG" | "NOTICE",
  target: string,
  ref: string,
  parts: readonly MultilinePart[],
): string[] {
  return [
    formatMessage("BATCH", [`+${ref}`, MULTILINE_BATCH, target]),
    ...parts.map((p) =>
      formatMessage(command, [target, p.text], p.concat ? { batch: ref, "draft/multiline-concat": "" } : { batch: ref }),
    ),
    formatMessage("BATCH", [`-${ref}`]),
  ];
}
