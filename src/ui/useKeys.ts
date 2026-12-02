import type { KeyEvent } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { cameAfterLeader } from "./leader.ts";

/**
 * useKeyboard for a handler that says whether it used the key. A used key is kept
 * from the focused input, which has keys of its own: opentui runs these handlers
 * first and then gives the key to the input unless it is prevented. Without that,
 * Ctrl+K opens the omnibox and also deletes the input from the cursor to the end.
 *
 * While the leader key waits (see leader.ts), the key after it belongs to the one
 * handler that asks for it with `{ afterLeader: true }`: App's. The others skip it,
 * so Ctrl+X Up switches the buffer and does not also move a completion list.
 *
 *   useKeys((key) => {
 *     if (!matches(key, "toggleSidebar")) return false;
 *     toggleSidebar();
 *     return true;
 *   });
 */
export function useKeys(handler: (key: KeyEvent) => boolean, options: { afterLeader?: boolean } = {}): void {
  useKeyboard((key) => {
    if (!options.afterLeader && cameAfterLeader(key)) return;
    if (handler(key)) key.preventDefault();
  });
}
