import { EditBufferRenderable, type KeyEvent, type Selection } from "@opentui/core";
import { useRenderer, useSelectionHandler } from "@opentui/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { withoutBidiControls } from "../bidi.ts";
import type { CopyResult, CopyText } from "../clipboard.ts";
import { selectionText } from "./chatCopy.ts";
import { isUnmovedSelection } from "./Clickable.tsx";

/** How long the status line shows the copy notice. */
const NOTICE_MS = 2000;

const NOTICES: Record<CopyResult, string> = {
  copied: "Copied",
  sent: "Sent to the terminal clipboard",
  failed: "Could not copy",
};

/**
 * True for text selected inside an input, with Shift+arrows or the mouse. The
 * input keeps that selection in the renderer too, and handles its own keys.
 */
function inEditor(selection: Selection): boolean {
  return selection.selectedRenderables.some((r) => r instanceof EditBufferRenderable);
}

/**
 * Copies selected text, as opencode and Claude Code do, and returns a short
 * notice for the status line ("Copied"), or null.
 *
 * - Releasing a drag, a double-click, or a triple-click copies what it selected.
 * - Ctrl+C copies when text is selected and clears the selection, so a second
 *   Ctrl+C does its normal job. With nothing selected, it does its normal job.
 * - Esc clears the selection. Any other key clears it and then does its normal job.
 *   Inside an input, only Ctrl+C is handled here; the input handles the rest.
 *
 * The selection stays on screen after a copy on release: clearing it would
 * also reset OpenTUI's click count, and double-click and triple-click would
 * stop working.
 *
 * A key handled here gets `preventDefault()`, and the app's key handlers skip it.
 */
export function useSelectionCopy(copyText: CopyText): string | null {
  const renderer = useRenderer();
  const [notice, setNotice] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copySelection = useCallback((): boolean => {
    const selection = renderer.getSelection();
    if (!selection || isUnmovedSelection(selection)) return false;
    const text = selectionText(selection);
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
  useSelectionHandler(() => copySelection());

  // This listener goes before the ones from useKeyboard, so they can see that
  // it handled the key.
  useEffect(() => {
    const onKey = (key: KeyEvent) => {
      const selection = renderer.getSelection();
      if (!selection) return;
      const ctrlC = key.ctrl && key.name === "c";
      if (inEditor(selection)) {
        if (ctrlC && copySelection()) {
          renderer.clearSelection();
          key.preventDefault();
        }
        return;
      }
      const handled = ctrlC
        ? copySelection()
        : key.name === "escape" && !isUnmovedSelection(selection) && selection.getSelectedText() !== "";
      renderer.clearSelection();
      if (handled) key.preventDefault();
    };
    renderer.keyInput.prependListener("keypress", onKey);
    return () => {
      renderer.keyInput.off("keypress", onKey);
    };
  }, [renderer, copySelection]);

  return notice;
}
