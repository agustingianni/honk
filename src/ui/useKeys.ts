import type { KeyEvent } from "@opentui/core";
import { useKeyboard } from "@opentui/react";

/**
 * useKeyboard for a handler that says whether it used the key. A used key is kept
 * from the focused input, which has keys of its own: opentui runs these handlers
 * first and then gives the key to the input unless it is prevented. Without that,
 * Ctrl+K opens the omnibox and also deletes the input from the cursor to the end.
 *
 *   useKeys((key) => {
 *     if (!matches(key, "toggleSidebar")) return false;
 *     toggleSidebar();
 *     return true;
 *   });
 */
export function useKeys(handler: (key: KeyEvent) => boolean): void {
  useKeyboard((key) => {
    if (handler(key)) key.preventDefault();
  });
}
