import type { UpdateNotice } from "../types.ts";
import { type Action, keyName, pinRangeName, switchBufferName } from "../keys.ts";

export interface Hint {
  /** Drawn in the accent color, such as "^K", or the new version "v0.3.0". */
  key: string;
  label: string;
  /** Lower stays longer when space runs out. */
  priority: number;
}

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
 * keys that select a pin, or nothing with no pins. It drops first.
 */
function pinHint(pinCount: number): Hint[] {
  if (pinCount === 0) return [];
  const last = Math.min(pinCount, 9);
  const key = pinRangeName(last);
  return key ? [{ key, label: last === 1 ? "pin" : "pins", priority: 5 }] : [];
}

function switchHint(): Hint[] {
  const key = switchBufferName();
  return key ? [{ key, label: "switch", priority: 2 }] : [];
}

/** A hint for `action`, or none when it has no key (or `shown` is false). */
function hint(action: Action, label: string, priority: number, shown = true): Hint[] {
  const key = shown ? keyName(action, "short") : undefined;
  return key ? [{ key, label, priority }] : [];
}

/**
 * The right side of the status bar. A newer release shows first, as
 * "v0.3.0 available: honk upgrade". It stays longer than every key hint but
 * ^K omnibox and ^C quit, and when the long form does not fit, it shortens to
 * "v0.3.0 available".
 */
export function statusHints(o: StatusHintOptions, room: number): Hint[] {
  const withUpdate = (update: Hint | undefined): Hint[] => [
    ...(update ? [update] : []),
    ...hint("omnibox", "omnibox", 0),
    ...hint("toggleSidebar", "sidebar", 3, o.sidebarFits),
    ...hint("toggleUserList", "users", 4, o.nicklistFits),
    ...hint("listChannels", "channels", 4.5, o.canListChannels),
    ...switchHint(),
    ...pinHint(o.pinCount),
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
