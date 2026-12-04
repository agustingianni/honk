import type { Renderable, Selection } from "@opentui/core";
import type { ChatMessage } from "../types.ts";
import { noticeLabel } from "./display.ts";
import { plainSegments } from "./format.tsx";
import { chatTime } from "./timeFormat.ts";

/**
 * The Line that each drawn chat row shows, by the row's box. MessageRow sets it;
 * a row that goes away leaves with its box. Not looked up by the row's id
 * (rowId): a folded run shows a Line made for the screen, which no Buffer holds,
 * and the rows of a Context view are found the same way.
 */
export const rowLines = new WeakMap<Renderable, ChatMessage>();

/**
 * `msg` as irssi logs it, with the time in the format the screen shows:
 *
 *   14:02 <kai> hello
 *   14:04 * fern waves
 *   14:05 -NickServ- You are now identified
 *   14:06 -!- alice joined #honk
 *
 * Formatting codes are left out. Each line of a multiline message gets the time
 * and the nick again, so every line says who wrote it.
 */
export function logLine(msg: ChatMessage): string {
  const from = msg.from ?? "";
  const prefix =
    msg.kind === "message"
      ? `<${from}>`
      : msg.kind === "action"
        ? `* ${from}`
        : msg.kind === "notice"
          ? noticeLabel(msg.from)
          : "-!-";
  const start = `${chatTime(new Date(msg.timestamp))}${prefix} `;
  const text = plainSegments(msg.text)
    .map((seg) => seg.text)
    .join("");
  return text
    .split("\n")
    .map((line) => start + line)
    .join("\n");
}

/** The row box that `r` is drawn in, if any. */
function rowOf(r: Renderable): Renderable | undefined {
  for (let p: Renderable | null = r; p; p = p.parent) if (rowLines.has(p)) return p;
  return undefined;
}

/** The chat rows that hold selected text, top to bottom. */
export function selectedRows(selection: Selection): Renderable[] {
  const rows = new Set<Renderable>();
  for (const piece of selection.selectedRenderables) {
    if (piece.isDestroyed || piece.getSelectedText() === "") continue;
    const row = rowOf(piece);
    if (row) rows.add(row);
  }
  return [...rows].sort((a, b) => a.y - b.y);
}

/**
 * The text to copy for a selection of several Lines: each Line as a log line
 * (see logLine). Null for a selection of one Line or none, which copies the
 * selected text as it is.
 */
export function selectionLog(selection: Selection): string | null {
  const rows = selectedRows(selection);
  if (rows.length < 2) return null;
  return rows.map((row) => logLine(rowLines.get(row)!)).join("\n");
}
