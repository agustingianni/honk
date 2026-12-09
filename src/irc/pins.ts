/**
 * The Pinned buffers: the channels and DMs you keep in the Pinned section at the top of
 * the sidebar, from any Server, in the order you pinned them. Plain functions on the
 * list, which IrcManager keeps and honk saves in state.json (see state.ts). Each one
 * returns a new list:
 *
 *   withPin([libera #rust], oftc #rust)   -> [libera #rust, oftc #rust]
 *   movedPin(that, oftc #rust, -1)        -> [oftc #rust, libera #rust]
 *
 * A pin finds its Buffer by the Buffer's key in its Server's buffers (see bufferKey),
 * and keeps the Buffer's name for state.json, also while its Server is closed.
 */

import { STATUS_BUFFER } from "./names.ts";
import type { ActiveBuffer, BufferKey, BufferName, NamedBuffer } from "../types.ts";

/** A Pinned buffer: its Server's id, its key in that Server's buffers, and its name. */
export interface Pin extends ActiveBuffer {
  name: BufferName;
}

/** Where Buffer `buffer` of `serverId` is in `list` (pins, or Buffers in screen order), or -1. */
export function pinIndex(list: readonly ActiveBuffer[], serverId: string, buffer: BufferKey): number {
  return list.findIndex((p) => p.serverId === serverId && p.buffer === buffer);
}

export function isPinned(pins: readonly ActiveBuffer[], serverId: string, buffer: BufferKey): boolean {
  return pinIndex(pins, serverId, buffer) !== -1;
}

/** `pins` with `pin` at the end. Unchanged if it is pinned already. *status is never pinned. */
export function withPin(pins: readonly Pin[], pin: Pin): Pin[] {
  if (pin.buffer === STATUS_BUFFER || isPinned(pins, pin.serverId, pin.buffer)) return [...pins];
  return [...pins, { serverId: pin.serverId, buffer: pin.buffer, name: pin.name }];
}

export function withoutPin(pins: readonly Pin[], serverId: string, buffer: BufferKey): Pin[] {
  return pins.filter((p) => p.serverId !== serverId || p.buffer !== buffer);
}

/**
 * `pins` with this pin swapped with the next one up (-1) or down (1) that is `shown`.
 * A pin that is not shown (of a server closed in this run) keeps its place. Unchanged
 * at either end.
 */
export function movedPin(
  pins: readonly Pin[],
  serverId: string,
  buffer: BufferKey,
  delta: 1 | -1,
  shown: (pin: Pin) => boolean,
): Pin[] {
  const next = [...pins];
  const at = pinIndex(pins, serverId, buffer);
  if (at === -1) return next;
  let to = at + delta;
  while (to >= 0 && to < pins.length && !shown(pins[to]!)) to += delta;
  if (to < 0 || to >= pins.length) return next;
  [next[at], next[to]] = [next[to]!, next[at]!];
  return next;
}

/**
 * `pins` after Buffer `from` became `to`, called `name` (a DM after a nick change, or
 * merged into the DM of the new nick): the pin keeps its place. If `to` was pinned too,
 * it keeps its own.
 */
export function renamedPin(pins: readonly Pin[], serverId: string, from: BufferKey, to: BufferKey, name: BufferName): Pin[] {
  if (!isPinned(pins, serverId, from)) return [...pins];
  if (isPinned(pins, serverId, to)) return withoutPin(pins, serverId, from);
  return pins.map((p) => (p.serverId === serverId && p.buffer === from ? { serverId, buffer: to, name } : p));
}

/**
 * The pins as state.json saved them (by name), each once, without *status, in their
 * order. `key` gives the key of a name.
 */
export function restoredPins(saved: readonly NamedBuffer[], key: (pin: NamedBuffer) => BufferKey): Pin[] {
  return saved.reduce<Pin[]>((pins, pin) => withPin(pins, { serverId: pin.serverId, buffer: key(pin), name: pin.buffer }), []);
}
