/**
 * Pieces shared by the lists of fuzzy matches: the omnibox and the Tab completion list.
 */

import { theme } from "../theme.ts";
import type { Theme } from "../themes/scheme.ts";
import { glyphs } from "./glyphs.ts";

/**
 * Splits a fitted label into runs of matched and unmatched characters, for the
 * highlight. A label cut short (`cut`, as in "Server: Reconn...") drops the
 * matches past the cut.
 */
export function highlightRuns(
  label: string,
  cut: boolean,
  highlights: readonly number[] = [],
): { text: string; hit: boolean }[] {
  const shown = cut ? label.length - glyphs.ellipsis.length : label.length;
  const hits = new Set(highlights.filter((p) => p < shown));
  const runs: { text: string; hit: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const hit = hits.has(i);
    const last = runs.at(-1);
    if (last && last.hit === hit) last.text += label[i];
    else runs.push({ text: label[i]!, hit });
  }
  return runs;
}

/**
 * The first of `count` rows a list shows in `rows` rows, so the selected one stays in
 * view: the selection sits in the middle once the list scrolls, and the window stops at
 * both ends.
 */
export function windowStart(selected: number, count: number, rows: number): number {
  if (count <= rows) return 0;
  return Math.min(Math.max(0, selected - Math.floor(rows / 2)), count - rows);
}

/**
 * The color of a list row's label in theme `t`: its own `color`, or else the text color.
 * The selected row and the row under the mouse draw plain text bright, as the sidebar
 * does for the active channel: the text color is too faint on the selection and on the
 * hover color in some themes (#73, #493).
 */
export function rowLabelColor(t: Theme, row: RowLook, color?: string): string {
  return color ?? (row === "plain" ? t.fgPrimary : t.fgBright);
}

/** How a row of a list or of the sidebar looks: plain, under the mouse, or selected. */
export type RowLook = "plain" | "hovered" | "selected";

/** The look of a row: the selection wins over the mouse. */
export function rowLook(selected: boolean, hovered: boolean): RowLook {
  return selected ? "selected" : hovered ? "hovered" : "plain";
}

/**
 * The selection marker and the label of a list row, with the characters the query
 * matched in bold orange, as in VS Code and fzf. Goes inside a <text>.
 *
 *   "re" in a selected "Server: Reconnect"  ->  "> Server: Reconnect", "Re" in orange
 */
export function MatchLabel({
  label,
  full,
  highlights,
  color,
  selected,
  hovered = false,
}: {
  /** The label as it fits in the row, maybe cut short. */
  label: string;
  /** The whole label: when it differs from `label`, the label was cut. */
  full: string;
  highlights?: readonly number[];
  /** The label's own color. Without one, it has the text color: see rowLabelColor. */
  color?: string;
  selected: boolean;
  /** Under the mouse. */
  hovered?: boolean;
}) {
  const fg = rowLabelColor(theme, rowLook(selected, hovered), color);
  return (
    <>
      <span fg={selected ? theme.accent : theme.bgOverlay}>{selected ? glyphs.selectedRow : " "}</span>
      <span fg={fg}> </span>
      {highlightRuns(label, label !== full, highlights).map((run, i) => (
        <span key={i} fg={run.hit ? theme.orange : fg}>
          {selected || run.hit ? <strong>{run.text}</strong> : run.text}
        </span>
      ))}
    </>
  );
}
