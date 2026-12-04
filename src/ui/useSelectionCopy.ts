import { Renderable, type KeyEvent, type Selection } from "@opentui/core";
import { useRenderer, useSelectionHandler } from "@opentui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { clipboardText, type CopyResult, type CopyText } from "../clipboard.ts";
import { isUnmovedSelection } from "./Clickable.tsx";

/** How long the status line shows how a copy went. */
const NOTICE_MS = 2000;

/** How a copy went, and how many characters it copied. */
export interface Copied {
  readonly result: CopyResult;
  readonly chars: number;
}

/** True if `r` is `container` or inside it. */
function isInside(r: Renderable, container: Renderable | null): boolean {
  for (let p: Renderable | null = r; p; p = p.parent) if (p === container) return true;
  return false;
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
 * - Shift+Up and Shift+Down move the end of the selection one row and copy
 *   again. After a triple-click they add or remove whole lines. The end stays
 *   on the screen: the pane does not scroll.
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

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const copy = useCallback((): boolean => {
    const selection = renderer.getSelection();
    if (!selection || isUnmovedSelection(selection)) return false;
    const text = clipboardText(selection.getSelectedText());
    if (!text) return false;
    const done: Promise<void> = (queue.current = queue.current
      .then(() => copyText(text))
      .catch((): CopyResult => "failed")
      .then((result) => {
        if (queue.current === done) setNotice({ result, chars: [...text].length });
      }));
    return true;
  }, [renderer, copyText]);

  // OpenTUI sends this when the mouse button goes up after a selection.
  useSelectionHandler(() => void copy());

  useEffect(() => {
    const onKey = (key: KeyEvent) => {
      const selection = renderer.getSelection();
      if (!selection) return;
      const input = renderer.currentFocusedEditor;
      const inInput = !!input?.hasSelection() && selection.selectedRenderables.includes(input);
      if (!inInput && key.shift && (key.name === "up" || key.name === "down") && hasText(selection)) {
        const { x, y } = selection.focus;
        const row = Math.max(0, Math.min(renderer.height - 1, y + (key.name === "up" ? -1 : 1)));
        const under = Renderable.renderablesByNumber.get(renderer.hitTest(x, row));
        // Each update widens the selection's container by one level only. A
        // mouse drag sends many updates; one key sends one, so repeat it until
        // the container holds the row under the new end.
        for (let i = 0; i < 32; i++) {
          renderer.updateSelection(under, x, row, { finishDragging: true });
          if (!under || isInside(under, renderer.getSelectionContainer())) break;
        }
        copy();
        key.stopPropagation();
        return;
      }
      let handled: boolean;
      if (key.ctrl && key.name === "c") handled = copy();
      else if (key.name === "escape") handled = hasText(selection);
      else {
        if (inInput) return;
        handled = false;
      }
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
