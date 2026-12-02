// The leader key (Ctrl+X by default) waits LEADER_TIMEOUT_MS for the key after it.
// The state lives here, not in a component: every key handler reads it at the moment
// a key comes, and two keys can come in one read, before React renders. useKeys skips
// the key after the leader, unless the handler asks for it (App's).

import type { KeyEvent } from "@opentui/core";
import { useSyncExternalStore } from "react";
import { LEADER_TIMEOUT_MS } from "../keys.ts";

let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
// The keys that came while the leader waited. Every handler sees each key, in the
// order the handlers were mounted, and App's stops the leader when it sees the key.
// A handler after App's must still know the key came after the leader.
const afterLeader = new WeakSet<KeyEvent>();

function changed(): void {
  for (const listener of listeners) listener();
}

/** Whether the leader key was pressed and waits for the key after it. */
export function isLeaderWaiting(): boolean {
  return timer !== undefined;
}

/**
 * Whether `key` came while the leader waited, so it is the key after the leader. The
 * same answer for every handler that asks, also after the leader stopped.
 */
export function cameAfterLeader(key: KeyEvent): boolean {
  if (isLeaderWaiting()) afterLeader.add(key);
  return afterLeader.has(key);
}

/** Starts waiting for the key after the leader, for LEADER_TIMEOUT_MS. */
export function startLeader(): void {
  clearTimeout(timer);
  timer = setTimeout(stopLeader, LEADER_TIMEOUT_MS);
  changed();
}

/** Stops waiting: the key after the leader came, the wait ran out, or the view changed. */
export function stopLeader(): void {
  if (timer === undefined) return;
  clearTimeout(timer);
  timer = undefined;
  changed();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** isLeaderWaiting, for a component that draws it, such as the status bar. */
export function useLeaderWaiting(): boolean {
  return useSyncExternalStore(subscribe, isLeaderWaiting);
}
