import type { KeyEvent, Selection } from "@opentui/core";
import { useRenderer, useSelectionHandler } from "@opentui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { clipboardText, type CopyResult, type CopyText } from "../clipboard.ts";

/** How long the status line shows how a copy went. */
const NOTICE_MS = 2000;

/**
 * A press on text always starts a selection, so a plain click leaves one too:
 * still at its start, in "cell" mode, with no text.
 */
function isUnmoved(selection: Selection): boolean {
  return selection.isStart && selection.behavior === "cell";
}

/**
 * Copies selected text as opencode does. Returns how the last copy went, for the
 * status line, for a moment after it, or null. The text is what the screen shows:
 * the chat draws the time and the nick with a space after each, so a drag from the
 * time copies "14:02 kai hello".
 *
 * - Releasing a drag, a double-click or a triple-click copies the selection.
 *   It stays on screen: clearing it would also reset OpenTUI's click count, and
 *   double-click and triple-click would stop working.
 * - With text selected, Ctrl+C copies it again (the input's own selection, made
 *   with Shift+arrows, is copied only here) and clears it, so honk does not quit.
 *   A second Ctrl+C quits as usual.
 * - Esc clears the selection. Any other key clears it and then does its normal
 *   job, except in the input, which keeps its own selection for Shift+arrows.
 *
 * A key handled here stops: no other key handler in honk sees it.
 */
export function useSelectionCopy(copyText: CopyText): CopyResult | null {
  const renderer = useRenderer();
  const [notice, setNotice] = useState<CopyResult | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // Copies run one after another, and only the newest one sets the notice: a
  // triple-click copies the word, then the message, and the message must win.
  const queue = useRef(Promise.resolve());
  const newest = useRef(0);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      newest.current++; // a copy still running sets nothing after unmount
    },
    [],
  );

  const copy = useCallback((): boolean => {
    const selection = renderer.getSelection();
    if (!selection || isUnmoved(selection)) return false;
    const text = clipboardText(selection.getSelectedText());
    if (!text) return false;
    const n = ++newest.current;
    queue.current = queue.current
      .then(() => copyText(text))
      .catch((): CopyResult => "failed")
      .then((result) => {
        if (n !== newest.current) return;
        clearTimeout(timer.current);
        setNotice(result);
        timer.current = setTimeout(() => setNotice(null), NOTICE_MS);
      });
    return true;
  }, [renderer, copyText]);

  // OpenTUI sends this when the mouse button goes up after a selection.
  useSelectionHandler(() => void copy());

  useEffect(() => {
    const onKey = (key: KeyEvent) => {
      const selection = renderer.getSelection();
      if (!selection) return;
      const focus = renderer.currentFocusedEditor;
      const editing = focus?.hasSelection() === true && selection.selectedRenderables.includes(focus);
      let handled = false;
      if (key.ctrl && key.name === "c") handled = copy();
      else if (key.name === "escape") handled = !isUnmoved(selection) && selection.getSelectedText() !== "";
      else if (editing) return;
      renderer.clearSelection();
      if (handled) key.stopPropagation();
    };
    // First, so a key handled here reaches no useKeyboard handler and no input.
    renderer.keyInput.prependListener("keypress", onKey);
    return () => {
      renderer.keyInput.off("keypress", onKey);
    };
  }, [renderer, copy]);

  return notice;
}
