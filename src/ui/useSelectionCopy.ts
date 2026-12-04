import { Renderable, ScrollBoxRenderable, type CliRenderer, type KeyEvent, type Selection } from "@opentui/core";
import { useRenderer, useSelectionHandler } from "@opentui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { clipboardText, type CopyResult, type CopyText } from "../clipboard.ts";
import { isUnmovedSelection } from "./Clickable.tsx";
import { rowLines, selectedRows, selectionLog } from "./logCopy.ts";
import { clamp } from "./panelWidths.ts";

/** How long the status line shows how a copy went. */
const NOTICE_MS = 2000;

/** How a copy went, and how many characters it copied. */
export interface Copied {
  readonly result: CopyResult;
  readonly chars: number;
}

/** Each Shift+arrow: its step, and whether it moves by rows (up, down) or cells. */
const ARROWS = new Map<string, readonly [step: number, rows: boolean]>([
  ["up", [-1, true]],
  ["down", [1, true]],
  ["left", [-1, false]],
  ["right", [1, false]],
]);

/** True if `r` is `container` or inside it. */
function isInside(r: Renderable, container: Renderable | null): boolean {
  for (let p: Renderable | null = r; p; p = p.parent) if (p === container) return true;
  return false;
}

/** The renderable drawn at the screen cell (x, y), if any. */
function renderableAt(renderer: CliRenderer, x: number, y: number): Renderable | undefined {
  return Renderable.renderablesByNumber.get(renderer.hitTest(x, y));
}

/**
 * The scroll box that holds selected text, such as the chat pane, or null. Any
 * selected piece counts: a drag may also take the header above the pane.
 */
function scrollBoxOf(selection: Selection): ScrollBoxRenderable | null {
  for (const piece of selection.selectedRenderables) {
    for (let r: Renderable | null = piece; r; r = r.parent) {
      if (r instanceof ScrollBoxRenderable && !r.isDestroyed) return r;
    }
  }
  return null;
}

/** Moves the end of the selection to the cell (x, y) inside `pane`. */
function moveFocus(renderer: CliRenderer, pane: ScrollBoxRenderable, x: number, y: number): void {
  const under = renderableAt(renderer, x, y) ?? pane;
  // Each update widens the selection's container by one level only. A mouse
  // drag sends many updates; one key sends one, so repeat it until the
  // container holds the cell under the new end.
  for (let i = 0; i < 32; i++) {
    renderer.updateSelection(under, x, y, { finishDragging: true });
    if (isInside(under, renderer.getSelectionContainer())) break;
  }
}

/**
 * Moves the end of the selection `step` cells at a time (-1 left, 1 right) on its
 * row until the selected text changes, inside `pane`. A wide character takes two
 * cells, and empty cells add nothing, so a press may go more than one cell. It
 * stays on the row: at the edge of the pane it does nothing. After a double-click
 * the end snaps to whole words; after a triple-click to whole lines, so nothing
 * changes. Returns false, with the end where it was, when the text cannot change.
 */
function extendByCells(renderer: CliRenderer, selection: Selection, pane: ScrollBoxRenderable, step: number): boolean {
  const { x, y } = selection.focus;
  const left = Math.trunc(pane.x);
  const right = left + pane.width - 1;
  const top = Math.trunc(pane.y);
  // The end is on a row outside the chat, such as the header, or the selection
  // snaps to whole lines (a triple-click): no step on the row can change the text.
  if (y < top || y > top + pane.height - 1 || selection.behavior === "line") return false;
  const before = copyKey(selection);
  // A drag may end past the pane, over the scrollbar or a side panel: start inside it.
  for (let col = clamp(x + step, left, right); col >= left && col <= right; col += step) {
    // An empty cell, such as past the end of a line, adds no text: skip it
    // without the move, which walks and copies the whole selection.
    if (!renderableAt(renderer, col, y)?.selectable) continue;
    moveFocus(renderer, pane, col, y);
    if (copyKey(selection) !== before) return true;
  }
  if (selection.focus.x !== x) moveFocus(renderer, pane, x, y);
  return false;
}

/**
 * Moves the end of the selection `step` rows at a time (-1 up, 1 down) until the
 * selected text changes, inside `pane`. A wrapped message, or a row with no text,
 * takes more than one row. At the edge of the pane it scrolls the pane one row at
 * a time, and keeps the end on the edge row; the start of the selection moves
 * with its text. Scrolling at the top loads older Lines, as any scroll does.
 * Returns false, with the end where it was, when the text cannot change.
 */
async function extendByRows(
  renderer: CliRenderer,
  selection: Selection,
  pane: ScrollBoxRenderable,
  step: number,
): Promise<boolean> {
  const { x, y } = selection.focus;
  const top = Math.trunc(pane.y);
  const bottom = top + pane.height - 1;
  const edge = step < 0 ? top : bottom;
  const before = copyKey(selection);
  const moveTo = (row: number) => moveFocus(renderer, pane, x, row);
  // The selection was cleared or replaced, or the pane went away, while a press waited.
  const gone = () => renderer.getSelection() !== selection || pane.isDestroyed;
  const changed = () => !gone() && copyKey(selection) !== before;
  for (let row = y + step; row >= top && row <= bottom; row += step) {
    moveTo(row);
    if (changed()) return true;
  }
  // At the edge: scroll, wait for ChatPane to draw (or load) the rows and lay them
  // out, then put the end on the edge row again. A pane of empty rows at most.
  const scrollStart = pane.scrollTop;
  for (let i = 0; i < pane.height; i++) {
    const scrollTop = pane.scrollTop;
    pane.scrollTop += step;
    if (pane.scrollTop === scrollTop) break;
    // Loading older Lines at the top draws them one render later.
    for (let wait = 0; wait < 2; wait++) {
      await renderer.idle();
      if (gone()) return false;
      moveTo(edge);
      if (changed()) return true;
    }
  }
  // Nothing changed: put the pane and the end back where they were.
  if (pane.scrollTop !== scrollStart) {
    pane.scrollTop = scrollStart;
    await renderer.idle();
    if (gone()) return false;
  }
  if (selection.focus.y !== y) moveTo(y);
  return false;
}

/**
 * What a copy of `selection` depends on: its first and last Line when it holds
 * several (see selectionLog), else its text. A Shift+arrow press moves the end
 * until this changes, so a press never stops inside a wrapped Line or on a divider.
 */
function copyKey(selection: Selection): string {
  const rows = selectedRows(selection);
  if (rows.length < 2) return selection.getSelectedText();
  return `${rows.length} ${rowLines.get(rows[0]!)!.id} ${rowLines.get(rows.at(-1)!)!.id}`;
}

/** The start of a selection, as OpenTUI keeps it: an offset from a renderable, so it scrolls with it. */
type Anchor = { renderable: Renderable; relativeX: number; relativeY: number };

/** What fitToLines changed in a selection, to put back. */
const widened = new WeakMap<Selection, { anchor: Anchor; behavior: Selection["behavior"] }>();

/**
 * Makes the highlight show what a copy takes. A selection of several Lines copies
 * them whole, with their time and nick (see selectionLog): it turns to whole lines,
 * from the top-left cell of its first Line to the bottom-right cell of its last.
 * Back on one Line, its start and behavior are as they were.
 */
function fitToLines(renderer: CliRenderer, selection: Selection): void {
  const pane = scrollBoxOf(selection);
  // OpenTUI has no way to move the start of a selection, so this writes its
  // private field. Without it, only the highlight misses the time and nick.
  const anchor = (selection as unknown as { _anchor?: Partial<Anchor> })._anchor;
  if (!pane || !(anchor?.renderable instanceof Renderable) || typeof anchor.relativeX !== "number") return;
  const start = anchor as Anchor;
  const rows = selectedRows(selection);
  const saved = widened.get(selection);
  if (rows.length < 2) {
    if (!saved) return;
    widened.delete(selection);
    Object.assign(start, saved.anchor);
    selection.behavior = saved.behavior;
    moveFocus(renderer, pane, selection.focus.x, selection.focus.y);
    return;
  }
  if (!saved) widened.set(selection, { anchor: { ...start }, behavior: selection.behavior });
  selection.behavior = "line";
  const first = rows[0]!;
  const last = rows.at(-1)!;
  const topLeft = { x: Math.trunc(first.x), y: Math.trunc(first.y) };
  const bottomRight = { x: Math.trunc(last.x + last.width) - 1, y: Math.trunc(last.y + last.height) - 1 };
  const { anchor: from, focus } = selection;
  const down = from.y < focus.y || (from.y === focus.y && from.x <= focus.x);
  // The start goes on its Line's row, so it scrolls with the Line: a drag may
  // start outside the pane, such as on the header, which does not scroll.
  Object.assign(
    start,
    down
      ? { renderable: first, relativeX: 0, relativeY: 0 }
      : { renderable: last, relativeX: Math.trunc(last.width) - 1, relativeY: Math.trunc(last.height) - 1 },
  );
  const to = down ? bottomRight : topLeft;
  if (focus.x !== to.x || focus.y !== to.y) moveFocus(renderer, pane, to.x, to.y);
  else renderer.updateSelection(renderableAt(renderer, to.x, to.y), to.x, to.y, { finishDragging: true });
}

/** True if the selection holds text: it moved, and some piece of it is not empty. */
export function hasText(selection: Selection): boolean {
  return !isUnmovedSelection(selection) && selection.selectedRenderables.some((r) => r.getSelectedText() !== "");
}

/**
 * Copies selected text as opencode does. Returns how the last copy went, for the
 * status line, for a moment after it, or null.
 *
 * - Releasing a drag, a double-click or a triple-click copies the selection.
 *   It stays on screen: clearing it would also reset OpenTUI's click count, and
 *   double-click and triple-click would stop working.
 * - With text selected, Ctrl+C copies it again (the input's own selection, made
 *   with Shift+arrows, is copied only here) and clears it, so honk does not quit.
 *   A second Ctrl+C quits as usual.
 * - In the chat, Shift+Up and Shift+Down move the end of the selection one row
 *   (more when a row adds no text) and copy again, instead of scrolling. After a
 *   triple-click they add or remove whole lines. At the edge of the pane they
 *   scroll it, and load older Lines at the top. Shift+Left and Shift+Right move
 *   the end one character on its row (by words after a double-click), unless the
 *   input holds text: then they clear the selection and select in the input.
 * - Esc clears the selection. Any other key clears it and then does its normal
 *   job, except in the input, which keeps its own selection for Shift+arrows.
 *
 * Its key listener goes first, and a key it handles stops there: no other key
 * handler in honk, and no input, sees it.
 */
export function useSelectionCopy(copyText: CopyText): Copied | null {
  const renderer = useRenderer();
  // A new object for each copy, so the same result twice still restarts the timer.
  const [notice, setNotice] = useState<Copied | null>(null);
  // Copies run one after another, and only the newest one sets the notice: a
  // triple-click copies the word, then the message, and the message must win.
  const queue = useRef(Promise.resolve());
  // Shift+arrow presses in the chat, one after another.
  const extending = useRef(Promise.resolve());
  const waiting = useRef(false);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const copy = useCallback((): boolean => {
    const selection = renderer.getSelection();
    if (!selection || isUnmovedSelection(selection)) return false;
    const text = clipboardText(selectionLog(selection) ?? selection.getSelectedText());
    if (!text) return false;
    const done: Promise<void> = (queue.current = queue.current.then(async () => {
      // Holding Shift+Down copies on each repeat: skip a copy that a newer one replaces.
      if (queue.current !== done) return;
      const result = await copyText(text).catch((): CopyResult => "failed");
      if (queue.current === done) setNotice({ result, chars: [...text].length });
    }));
    return true;
  }, [renderer, copyText]);

  // OpenTUI sends this when the mouse button goes up after a selection.
  useSelectionHandler((selection) => {
    fitToLines(renderer, selection);
    copy();
  });

  useEffect(() => {
    // The chat pane to extend `selection` in, if it is still the selection and holds text.
    const paneFor = (selection: Selection) =>
      renderer.getSelection() === selection && hasText(selection) ? scrollBoxOf(selection) : null;
    const onKey = (key: KeyEvent) => {
      const selection = renderer.getSelection();
      if (!selection) return;
      const input = renderer.currentFocusedEditor;
      const inInput = !!input?.hasSelection() && selection.selectedRenderables.includes(input);
      const [step, rows] = ARROWS.get(key.name) ?? [0, false];
      const plainShift = key.shift && !key.ctrl && !key.meta && !key.option;
      // Once you type in the input, Shift+Left and Shift+Right select there, as in
      // any text field. Shift+Up and Shift+Down have no job in the input.
      const inputTakesIt = step !== 0 && !rows && !!input && input.plainText !== "";
      if (step && plainShift && !inInput && !inputTakesIt && paneFor(selection)) {
        key.stopPropagation();
        // One press at a time, as a press that scrolls waits for a render. While
        // one waits, more presses (a held key) are dropped, so the end stops when
        // the key does.
        if (waiting.current) return;
        waiting.current = true;
        extending.current = extending.current
          .then(() => {
            waiting.current = false;
            // The selection or the pane may have changed while the press waited.
            const pane = paneFor(selection);
            if (!pane) return false;
            return rows ? extendByRows(renderer, selection, pane, step) : extendByCells(renderer, selection, pane, step);
          })
          .then((moved) => {
            if (!moved) return;
            fitToLines(renderer, selection);
            copy();
          })
          .catch(() => {});
        return;
      }
      let handled = false;
      if (key.ctrl && key.name === "c") handled = copy();
      else if (key.name === "escape") handled = hasText(selection);
      else if (inInput) return;
      renderer.clearSelection();
      if (handled) key.stopPropagation();
    };
    renderer.keyInput.prependListener("keypress", onKey);
    return () => {
      renderer.keyInput.off("keypress", onKey);
    };
  }, [renderer, copy]);

  return notice;
}
