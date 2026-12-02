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
import { parseKv, wholeNumber } from "./isupport.ts";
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
  const kv = parseKv(value ?? "");
  const maxBytes = wholeNumber(kv.get("max-bytes"));
  if (!maxBytes) return undefined;
  const maxLines = wholeNumber(kv.get("max-lines"));
  return maxLines ? { maxBytes, maxLines } : { maxBytes };
}

/**
 * The parts of `text` in a batch: one per line, and a line longer than `budget` bytes
 * cut into parts that join with draft/multiline-concat.
 *
 *   multilineParts("ab cd\nef", 3) -> [{ "ab ", false }, { "cd", true }, { "ef", false }]
 */
export function multilineParts(text: string, budget: number): MultilinePart[] {
  return text.split("\n").flatMap((line) => concatParts(splitText(line, budget)));
}

/** The parts of one line, cut as splitText cuts it: each one after the first joins it. */
function concatParts(parts: readonly string[]): MultilinePart[] {
  return parts.map((text, i) => ({ text, concat: i > 0 }));
}

/**
 * `parts` cut into batches that each fit `limits`, as WeeChat cuts them. A batch is
 * filled line by line. A line that doesn't fit the rest of a batch starts the next one,
 * if it fits an empty batch. A line bigger than a batch fills the current one and goes
 * on in the next. The first part of a batch never joins with draft/multiline-concat,
 * so a client sees where the line was cut. Bytes count the "\n" between lines too.
 *
 *   max-lines 2: "a", "b", "c" -> [["a", "b"], ["c"]]
 *   max-lines 2: "a", then "b1"+"b2"+"b3" (one line in 3 parts) -> [["a", "b1"], ["b2", +"b3"]]
 *
 * Each part must fit max-bytes on its own (multilineParts with a budget of at most max-bytes).
 */
export function multilineBatches(parts: readonly MultilinePart[], limits: MultilineLimits): MultilinePart[][] {
  const maxLines = limits.maxLines ?? Infinity;
  const lines: MultilinePart[][] = [];
  for (const p of parts) {
    if (p.concat && lines.length > 0) lines.at(-1)!.push(p);
    else lines.push([p]);
  }
  const batches: MultilinePart[][] = [];
  let batch: MultilinePart[] = [];
  let bytes = 0;
  const next = () => {
    if (batch.length > 0) batches.push(batch);
    batch = [];
    bytes = 0;
  };
  for (const line of lines) {
    const size = line.reduce((n, p) => n + byteLength(p.text), 0);
    const fitsEmpty = line.length <= maxLines && size <= limits.maxBytes;
    if (batch.length > 0 && fitsEmpty && (batch.length + line.length > maxLines || bytes + 1 + size > limits.maxBytes)) next();
    for (const p of line) {
      const cost = byteLength(p.text) + (batch.length > 0 && !p.concat ? 1 : 0);
      if (batch.length > 0 && (batch.length + 1 > maxLines || bytes + cost > limits.maxBytes)) next();
      batch.push(batch.length > 0 ? p : { text: p.text, concat: false });
      bytes += batch.length > 1 ? cost : byteLength(p.text);
    }
  }
  next();
  return batches;
}

/** The text of one batch, as a client with draft/multiline joins it. */
export function batchText(parts: readonly MultilinePart[]): string {
  return parts.map((p, i) => (i === 0 || p.concat ? p.text : `\n${p.text}`)).join("");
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
