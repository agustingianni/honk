import type { UpdateNotice } from "../types.ts";
import { type Action, keyName, PIN_ACTIONS, pinRangeName, switchBufferName } from "../keys.ts";

export interface Hint {
  /** Drawn in the accent color, such as "^O", or the new version "v0.3.0". */
  key: string;
  label: string;
  /** Lower stays longer when space runs out. */
  priority: number;
  /**
   * What a click on the hint does: the same as its key, for people without a keyboard.
   * None for a hint that names several keys, such as "Alt+1-3 pins", and for quit.
   */
  action?: HintAction;
  /**
   * A key that names two actions, such as "Alt+↑/↓" or "Alt+K Alt+J": from `at` in
   * `key` on, and the label, a click runs this action instead of `action`.
   */
  second?: { at: number; action: HintAction };
}

/** What a hint can do on a click: an action, or "cancel" for Esc while the leader waits. */
export type HintAction = Action | "cancel";

/** The hints that fit in `room` columns, in display order, dropping the least important first. */
export function fitHints(hints: Hint[], room: number): Hint[] {
  const cost = (h: Hint) => h.key.length + 1 + h.label.length + 2;
  const kept = [...hints];
  let used = kept.reduce((n, h) => n + cost(h), 0);
  while (kept.length > 0 && used > room) {
    const drop = kept.reduce((a, b) => (b.priority > a.priority ? b : a));
    kept.splice(kept.indexOf(drop), 1);
    used -= cost(drop);
  }
  return kept;
}

export interface StatusHintOptions {
  /** False when the terminal is too narrow for the panel, so its key does nothing. */
  sidebarFits: boolean;
  nicklistFits: boolean;
  /** The server on screen has a host to ask for its Channel list, so Alt+L opens it. */
  canListChannels: boolean;
  /** How many pins the sidebar shows: Alt+1 to Alt+9 select the first nine. */
  pinCount: number;
  update: UpdateNotice | null;
}

/**
 * "Alt+1 pin", "Alt+1-3 pins", up to "Alt+1-9 pins" (see pinRangeName in keys.ts): the
 * keys that select a pin, or nothing with no pins.
 */
function pinHint(pinCount: number, priority: number, afterLeader = false): Hint[] {
  if (pinCount === 0) return [];
  const last = Math.min(pinCount, 9);
  // One pin is one key, so a click can run it.
  return last === 1
    ? hintFor(pinRangeName(1, afterLeader), "pin", priority, PIN_ACTIONS[0])
    : hintFor(pinRangeName(last, afterLeader), "pins", priority);
}

/** A hint, or none when there is no key to name (an action without a binding). */
function hintFor(key: string | undefined, label: string, priority: number, action?: HintAction): Hint[] {
  return key ? [{ key, label, priority, ...(action && { action }) }] : [];
}

/**
 * The hint for the keys that go to the buffer above and below, as switchBufferName
 * names them. A click on the part that names the key up goes up, and on the rest down:
 *
 *   Alt+↑/↓ switch       "Alt+↑" goes up, "/↓ switch" down
 *   Alt+K Alt+J switch   "Alt+K" goes up, " Alt+J switch" down
 */
function switchHint(label: string, priority: number, afterLeader = false): Hint[] {
  const key = switchBufferName(afterLeader);
  if (!key) return [];
  const up = keyName("previousBuffer", "short", afterLeader);
  if (!up) return hintFor(key, label, priority, "nextBuffer");
  if (!keyName("nextBuffer", "short", afterLeader)) return hintFor(key, label, priority, "previousBuffer");
  const at = key.startsWith(`${up} `) ? up.length : key.lastIndexOf("/");
  return [{ key, label, priority, action: "previousBuffer", second: { at, action: "nextBuffer" } }];
}

/** What the hints call each action that has one. */
const LABELS: Partial<Record<Action, string>> = {
  omnibox: "omnibox",
  search: "search",
  preview: "image",
  toggleSidebar: "sidebar",
  toggleUserList: "users",
  listChannels: "channels",
  mentions: "mentions",
  closeBuffer: "close",
};

/**
 * The hint for `action`, or none when it has no key or `shown` is false. With
 * `afterLeader`, the hint names its key after the leader, without the leader.
 */
function hint(action: Action, priority: number, shown = true, afterLeader = false): Hint[] {
  const label = LABELS[action];
  return shown && label ? hintFor(keyName(action, "short", afterLeader), label, priority, action) : [];
}

/**
 * The right side of the status bar. The keys people need most stay longest, and the
 * panel keys drop first: the panels are on screen already. A newer release shows
 * first, as "v0.3.0 available: honk upgrade". It stays longer than every key hint but
 * ^O omnibox and ^C quit, and when the long form does not fit, it shortens to
 * "v0.3.0 available".
 */
export function statusHints(o: StatusHintOptions, room: number): Hint[] {
  const withUpdate = (update: Hint | undefined): Hint[] => [
    ...(update ? [update] : []),
    ...hint("omnibox", 0),
    ...hint("search", 2.5),
    ...switchHint("switch", 2),
    ...pinHint(o.pinCount, 3.5),
    ...hintFor(keyName("leader", "short"), "more", 3, "leader"),
    ...hint("toggleSidebar", 4, o.sidebarFits),
    ...hint("toggleUserList", 4.5, o.nicklistFits),
    ...hint("listChannels", 5, o.canListChannels),
    { key: "^C", label: "quit", priority: 1 },
  ];

  if (!o.update) return fitHints(withUpdate(undefined), room);

  const short: Hint = { key: o.update.latest, label: "available", priority: 1.5 };
  if (o.update.upgradeable) {
    const long: Hint = { ...short, label: "available: honk upgrade" };
    const fitted = fitHints(withUpdate(long), room);
    if (fitted.includes(long)) return fitted;
  }
  return fitHints(withUpdate(short), room);
}

/**
 * The right side of the status bar while the leader key waits for its second key: the
 * keys that can come next, without the leader, such as
 * "^X then  ↑/↓ switch  1-3 pins  U users  W close  Esc cancel".
 */
export function leaderHints(o: Omit<StatusHintOptions, "update">, room: number): Hint[] {
  return fitHints(
    [
      ...hintFor(keyName("leader", "short"), "then", 0),
      ...switchHint("switch", 1, true),
      ...pinHint(o.pinCount, 2, true),
      ...hint("omnibox", 3, true, true),
      ...hint("search", 3, true, true),
      ...hint("preview", 3, true, true),
      ...hint("toggleSidebar", 3, o.sidebarFits, true),
      ...hint("toggleUserList", 3, o.nicklistFits, true),
      ...hint("listChannels", 3, o.canListChannels, true),
      // A newer key: it drops first when the bar is short.
      ...hint("mentions", 3.5, true, true),
      ...hint("closeBuffer", 3, true, true),
      { key: "Esc", label: "cancel", priority: 1.5, action: "cancel" },
    ],
    room,
  );
}

/**
 * The right side of the status bar while Ctrl+X Up or Ctrl+X Down repeats: the keys
 * that switch again without the leader: "↑/↓ switch again". Any other key ends it.
 */
export function repeatHints(room: number): Hint[] {
  return fitHints(switchHint("switch again", 0, true), room);
}
