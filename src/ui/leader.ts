// The leader key (Ctrl+X by default) waits LEADER_TIMEOUT_MS for the key after it.
// The state lives here, not in a component: every key handler reads it at the moment
// a key comes, and two keys can come in one read, before React renders. useKeys skips
// the key after the leader, unless the handler asks for it (App's).
//
// After Ctrl+X Up or Ctrl+X Down, honk repeats, as tmux does with "bind -r": for
// REPEAT_TIMEOUT_MS, Up and Down alone switch the buffer again, and each one restarts
// the wait. Such a key counts as a key after the leader. Any other key ends the
// repeat and does what it always does.
//
//   Ctrl+X Down   next buffer, and the repeat starts
//   Down          next buffer
//   Up            the buffer above
//   h             types "h": the repeat is over

import type { KeyEvent } from "@opentui/core";
import { useSyncExternalStore } from "react";
import { type Action, LEADER_TIMEOUT_MS, matches, REPEAT_TIMEOUT_MS } from "../keys.ts";

/** The actions whose key after the leader repeats without the leader. */
const REPEATABLE: Action[] = ["previousBuffer", "nextBuffer"];

let timer: ReturnType<typeof setTimeout> | undefined;
let repeatTimer: ReturnType<typeof setTimeout> | undefined;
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
 * Whether `key` alone runs `action` again during the repeat: a repeatable action's key
 * after the leader, but not a letter or other character, which must still type, also
 * when the config binds one, such as "<leader>n".
 */
function repeats(key: KeyEvent, action: Action): boolean {
  const character = key.name.length === 1 && !key.ctrl && !key.meta;
  return REPEATABLE.includes(action) && !character && matches(key, action, true);
}

/** Whether a repeatable key after the leader came, and its key alone repeats it. */
export function isRepeating(): boolean {
  return repeatTimer !== undefined;
}

/**
 * Whether `key` came while the leader waited, so it is the key after the leader, or
 * is a repeatable key during the repeat. The same answer for every handler that asks,
 * also after the leader stopped. Any other key during the repeat ends it.
 */
export function cameAfterLeader(key: KeyEvent): boolean {
  if (isLeaderWaiting()) afterLeader.add(key);
  else if (isRepeating() && !afterLeader.has(key)) {
    if (REPEATABLE.some((action) => repeats(key, action))) afterLeader.add(key);
    else stopRepeat();
  }
  return afterLeader.has(key);
}

/** Starts waiting for the key after the leader, for LEADER_TIMEOUT_MS. */
export function startLeader(): void {
  clearTimeout(timer);
  timer = setTimeout(stopLeader, LEADER_TIMEOUT_MS);
  changed();
}

/**
 * Stops waiting: the key after the leader came, the wait ran out, or the view changed.
 * Also ends a repeat.
 */
export function stopLeader(): void {
  stopRepeat();
  if (timer === undefined) return;
  clearTimeout(timer);
  timer = undefined;
  changed();
}

/**
 * Starts or restarts the repeat, for REPEAT_TIMEOUT_MS, when `action` repeats: the key
 * after the leader that ran it then runs it again alone.
 */
export function repeatAfterLeader(action: Action, key: KeyEvent): void {
  if (!repeats(key, action)) return;
  clearTimeout(repeatTimer);
  repeatTimer = setTimeout(stopRepeat, REPEAT_TIMEOUT_MS);
  changed();
}

function stopRepeat(): void {
  if (repeatTimer === undefined) return;
  clearTimeout(repeatTimer);
  repeatTimer = undefined;
  changed();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export type LeaderState = "off" | "waiting" | "repeating";

function leaderState(): LeaderState {
  return isLeaderWaiting() ? "waiting" : isRepeating() ? "repeating" : "off";
}

/** What the leader does now, for a component that draws it, such as the status bar. */
export function useLeaderState(): LeaderState {
  return useSyncExternalStore(subscribe, leaderState);
}
