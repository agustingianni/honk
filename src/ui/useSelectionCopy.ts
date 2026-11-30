import type { KeyEvent, Selection } from "@opentui/core";
import { useRenderer, useSelectionHandler } from "@opentui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { withoutBidiControls } from "../bidi.ts";
import type { CopyResult, CopyText } from "../clipboard.ts";

/** How long the status line shows the copy notice. */
const NOTICE_MS = 2000;

const NOTICES: Record<CopyResult, string> = {
  copied: "Copied",
  sent: "Sent to the terminal clipboard",
  failed: "Could not copy",
};

/**
 * A press on text always starts a selection, so a plain click leaves one too:
 * still at its start, in "cell" mode, with no text.
 */
function isUnmoved(selection: Selection): boolean {
  return selection.isStart && selection.behavior === "cell";
}

/**
 * Copies selected text as opencode does, and returns a short notice for the
 * status line ("Copied"), or null. The text is what the screen shows: the chat
 * draws the time and the nick with a space after each, so a drag from the time
 * copies "14:02 kai hello".
 *
 * - Releasing a drag, a double-click or a triple-click copies the selection.
 *   It stays on screen: clearing it would also reset OpenTUI's click count, and
 *   double-click and triple-click would stop working.
 * - With text selected, Ctrl+C copies it (the input's own selection, made with
 *   Shift+arrows, is copied only here) and clears it, so honk does not quit.
 *   A second Ctrl+C quits as usual.
 * - Esc clears the selection. Any other key clears it and then does its normal
 *   job, except in the input, which keeps its own selection for Shift+arrows.
 *
 * A key handled here stops: no other key handler in honk sees it.
 */
export function useSelectionCopy(copyText: CopyText): string | null {
  const renderer = useRenderer();
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = useCallback((): boolean => {
    const selection = renderer.getSelection();
    if (!selection || isUnmoved(selection)) return false;
    const text = selection.getSelectedText();
    if (!text) return false;
    // Other programs show text with bidi, and the text comes from other people.
    void copyText(withoutBidiControls(text)).then((result) => {
      clearTimeout(timer.current);
      setNotice(NOTICES[result]);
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
      if (key.ctrl && key.name === "c") handled = editing ? copy() : !isUnmoved(selection) && selection.getSelectedText() !== "";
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
