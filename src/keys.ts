// The keys honk binds to actions, in one table, and how hints and help name them.
//
// Every key handler asks `matches(key, "closeBuffer")` instead of testing the key
// itself, and every hint asks `keyName("closeBuffer")`, so a hint always names the
// key that works. The action names are meant to become config keys, as in
// { "keys": { "closeBuffer": ["ctrl+w"] } }, so choose them as names users type.
//
// Keys that honk does not let you rebind (Esc, Enter, Tab, the keys that edit the
// input) are not in the table. FIXED_KEYS lists them, so a binding can be checked
// against them.

import { glyphs } from "./ui/glyphs.ts";

/**
 * Where an action's key works, so two actions may share a key when they never
 * work at the same time.
 *
 * - "app": everywhere, also with the omnibox open.
 * - "main": the chat view, the input focused, no omnibox open.
 * - "channelList": the channel list in the omnibox.
 */
export type Scope = "app" | "main" | "channelList";

export interface Binding {
  /** Keys such as "alt+w" or "ctrl+k". The first one is the one hints name. */
  keys: readonly string[];
  scope: Scope;
  /** What the key does, to finish "To ... with Option+W". */
  does: string;
}

export const DEFAULT_BINDINGS = {
  omnibox: { keys: ["ctrl+k"], scope: "app", does: "open the omnibox" },
  search: { keys: ["ctrl+f"], scope: "app", does: "search your chat logs" },
  preview: { keys: ["ctrl+o"], scope: "main", does: "show the newest image link" },
  toggleSidebar: { keys: ["ctrl+b"], scope: "main", does: "show or hide the sidebar" },
  toggleUserList: { keys: ["alt+u"], scope: "main", does: "show or hide the user list" },
  listChannels: { keys: ["alt+l"], scope: "main", does: "open the channel list" },
  closeBuffer: { keys: ["alt+w"], scope: "main", does: "close this buffer" },
  previousBuffer: { keys: ["alt+up"], scope: "main", does: "go to the buffer above" },
  nextBuffer: { keys: ["alt+down"], scope: "main", does: "go to the buffer below" },
  pin1: { keys: ["alt+1"], scope: "main", does: "go to pin 1" },
  pin2: { keys: ["alt+2"], scope: "main", does: "go to pin 2" },
  pin3: { keys: ["alt+3"], scope: "main", does: "go to pin 3" },
  pin4: { keys: ["alt+4"], scope: "main", does: "go to pin 4" },
  pin5: { keys: ["alt+5"], scope: "main", does: "go to pin 5" },
  pin6: { keys: ["alt+6"], scope: "main", does: "go to pin 6" },
  pin7: { keys: ["alt+7"], scope: "main", does: "go to pin 7" },
  pin8: { keys: ["alt+8"], scope: "main", does: "go to pin 8" },
  pin9: { keys: ["alt+9"], scope: "main", does: "go to pin 9" },
  reloadChannels: { keys: ["ctrl+r"], scope: "channelList", does: "ask the server for the list again" },
  smallChannels: { keys: ["ctrl+s"], scope: "channelList", does: "show or hide the small channels" },
} as const satisfies Record<string, Binding>;

export type Action = keyof typeof DEFAULT_BINDINGS;
export type Bindings = Readonly<Record<Action, Binding>>;

export const PIN_ACTIONS = ["pin1", "pin2", "pin3", "pin4", "pin5", "pin6", "pin7", "pin8", "pin9"] as const;

/**
 * Keys honk keeps for itself, and why. A binding must not use one of these in a scope
 * where it works. Ctrl+K, Ctrl+F and Ctrl+B are missing on purpose: the input has
 * them too, but honk's own actions take them.
 */
export const FIXED_KEYS: readonly { key: string; scope: Scope; why: string }[] = [
  { key: "ctrl+c", scope: "app", why: "quits, or copies the selection" },
  { key: "ctrl+z", scope: "app", why: "suspends honk in most terminals" },
  // The same bytes as other keys in a terminal without the kitty keyboard protocol.
  { key: "ctrl+h", scope: "app", why: "is Backspace in most terminals" },
  { key: "ctrl+i", scope: "app", why: "is Tab in most terminals" },
  { key: "ctrl+m", scope: "app", why: "is Enter in most terminals" },
  { key: "ctrl+j", scope: "app", why: "is a newline in most terminals" },
  { key: "ctrl+[", scope: "app", why: "is Esc in most terminals" },
  { key: "escape", scope: "app", why: "closes the omnibox, a list or a view" },
  { key: "return", scope: "app", why: "sends the input or picks a row" },
  { key: "tab", scope: "main", why: "completes a nick, channel or command" },
  { key: "up", scope: "app", why: "walks through the lines you sent, or moves the selection" },
  { key: "down", scope: "app", why: "walks through the lines you sent, or moves the selection" },
  { key: "ctrl+p", scope: "app", why: "walks through the lines you sent, or moves the selection" },
  { key: "ctrl+n", scope: "app", why: "walks through the lines you sent, or moves the selection" },
  { key: "shift+up", scope: "main", why: "scrolls the chat" },
  { key: "shift+down", scope: "main", why: "scrolls the chat" },
  { key: "pageup", scope: "main", why: "scrolls the chat" },
  { key: "pagedown", scope: "main", why: "scrolls the chat" },
  // The input's own keys, as in a shell.
  { key: "ctrl+a", scope: "app", why: "moves to the start of the input" },
  { key: "ctrl+e", scope: "app", why: "moves to the end of the input" },
  { key: "ctrl+d", scope: "app", why: "deletes a character in the input" },
  { key: "ctrl+w", scope: "app", why: "deletes a word in the input" },
  { key: "ctrl+u", scope: "app", why: "deletes to the start of the input" },
  { key: "alt+b", scope: "app", why: "moves back a word in the input" },
  { key: "alt+f", scope: "app", why: "moves forward a word in the input" },
  { key: "alt+d", scope: "app", why: "deletes a word forward in the input" },
];

/** A key such as "alt+w", taken apart. */
export interface KeySpec {
  name: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

const MODIFIERS = ["ctrl", "alt", "shift"] as const;

/**
 * Takes "alt+w" or "ctrl+shift+up" apart, or returns undefined for a key it cannot
 * read: an unknown modifier, a modifier twice, or no key name.
 *
 *   parseKey("ctrl+shift+up") -> { name: "up", ctrl: true, alt: false, shift: true }
 *   parseKey("hyper+w")       -> undefined
 */
export function parseKey(text: string): KeySpec | undefined {
  // "ctrl++" would be the plus key; split on "+" only before the last part.
  const parts = text.toLowerCase().split("+");
  const name = parts.pop();
  if (!name) return undefined;
  const spec: KeySpec = { name, ctrl: false, alt: false, shift: false };
  for (const part of parts) {
    if (!(MODIFIERS as readonly string[]).includes(part)) return undefined;
    const mod = part as (typeof MODIFIERS)[number];
    if (spec[mod]) return undefined;
    spec[mod] = true;
  }
  return spec;
}

/** The parts of a key event that matches looks at, so tests can build one. */
export interface KeyPress {
  name: string;
  ctrl: boolean;
  meta: boolean;
  option?: boolean;
  shift: boolean;
}

/**
 * Whether `key` is `spec`. Alt arrives as meta or option, depending on the terminal.
 * A modifier the spec does not name is ignored, as honk's key checks always did:
 * Alt+W also matches with Shift held, which caps lock can cause.
 */
export function keyIs(key: KeyPress, spec: KeySpec): boolean {
  if (key.name !== spec.name) return false;
  if (spec.ctrl && !key.ctrl) return false;
  if (spec.alt && !(key.meta || key.option)) return false;
  if (spec.shift && !key.shift) return false;
  return true;
}

/**
 * Whether two keys are the same key, for the check that no two actions share one.
 * Exact: "alt+w" and "ctrl+w" differ, although Ctrl+Alt+W is both to keyIs.
 */
export function sameKey(a: KeySpec, b: KeySpec): boolean {
  return a.name === b.name && sameModifiers(a, b);
}

/** Whether two scopes can be active at the same time. */
export function scopesOverlap(a: Scope, b: Scope): boolean {
  return a === b || a === "app" || b === "app";
}

// The bindings in use. Today always the defaults; config overrides will set them.
let current: Bindings = DEFAULT_BINDINGS;

/** Sets the bindings in use. index.tsx calls it once; tests reset with applyBindings(). */
export function applyBindings(bindings: Bindings = DEFAULT_BINDINGS): void {
  current = bindings;
}

export function currentBindings(): Bindings {
  return current;
}

/** The keys of `action` that parseKey can read. Config checks will refuse the others. */
function specs(action: Action): KeySpec[] {
  return current[action].keys.flatMap((text) => parseKey(text) ?? []);
}

/** Whether `key` is one of the keys of `action`. */
export function matches(key: KeyPress, action: Action): boolean {
  return specs(action).some((spec) => keyIs(key, spec));
}

/** The pin, 1 to 9, whose key `key` is, or undefined. */
export function pinFor(key: KeyPress): number | undefined {
  const i = PIN_ACTIONS.findIndex((action) => matches(key, action));
  return i === -1 ? undefined : i + 1;
}

// Mac keyboards label the Alt key Option, so hints and help say "Option+L" on macOS
// and "Alt+L" elsewhere. honk sees the OS it runs on, not the keyboard's: over SSH
// from a Mac to Linux, it says "Alt+L".

/** Whether honk runs on macOS. index.tsx sets it with applyPlatform; tests keep false. */
const platform = { mac: false };

export function applyPlatform(name: NodeJS.Platform): void {
  platform.mac = name === "darwin";
}

export function isMac(): boolean {
  return platform.mac;
}

/** "Alt+L", or "Option+L" on macOS. */
export function altKey(key: string): string {
  return `${platform.mac ? "Option" : "Alt"}+${key}`;
}

const KEY_NAMES: Record<string, string> = {
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  pageup: "PageUp",
  pagedown: "PageDown",
  return: "Enter",
  escape: "Esc",
  tab: "Tab",
  space: "Space",
};

function keyLabel(name: string): string {
  return KEY_NAMES[name] ?? name.toUpperCase();
}

/**
 * How hints name a key. "long" spells Ctrl out, for sentences: "Ctrl+F". "short"
 * writes it as a caret, for the status bar and the omnibox: "^F". Alt is "Alt+W", or
 * "Option+W" on macOS, in both.
 *
 *   formatKey(parseKey("ctrl+shift+f")!, "long") -> "Ctrl+Shift+F"
 *   formatKey(parseKey("ctrl+b")!, "short")       -> "^B"
 */
export function formatKey(spec: KeySpec, form: "long" | "short" = "long", name = keyLabel(spec.name)): string {
  let text = spec.shift ? `Shift+${name}` : name;
  if (spec.alt) text = altKey(text);
  if (spec.ctrl) text = form === "short" && !spec.alt && !spec.shift ? `^${text}` : `Ctrl+${text}`;
  return text;
}

/** The name of the first key of `action`, such as "Option+W", or undefined when it has no key. */
export function keyName(action: Action, form: "long" | "short" = "long"): string | undefined {
  const [spec] = specs(action);
  return spec && formatKey(spec, form);
}

function sameModifiers(a: KeySpec, b: KeySpec): boolean {
  return a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;
}

/**
 * One hint for the keys of pins 1 to `last`: "Alt+1" for one pin, "Alt+1-3" when they
 * are the same modifiers on the digits 1 to `last`. Otherwise the key of pin 1, or
 * undefined when it has none.
 */
export function pinRangeName(last: number, form: "long" | "short" = "short"): string | undefined {
  const keys = PIN_ACTIONS.slice(0, last).map((action) => specs(action)[0]);
  const [first] = keys;
  if (!first) return undefined;
  const digits = keys.every((spec, i) => spec?.name === String(i + 1) && sameModifiers(spec, first));
  if (last === 1 || !digits) return formatKey(first, form);
  return formatKey(first, form, `1-${last}`);
}

/**
 * One hint for the keys that go to the buffer above and below: "Alt+Up/Down" (with the
 * arrows from glyphs) when they are the same modifiers on Up and Down, otherwise both
 * names, or whichever one has a key.
 */
export function switchBufferName(form: "long" | "short" = "short"): string | undefined {
  const [prev] = specs("previousBuffer");
  const [next] = specs("nextBuffer");
  if (prev && next && prev.name === "up" && next.name === "down" && sameModifiers(prev, next)) {
    return formatKey(prev, form, glyphs.upDown);
  }
  const names = [prev, next].flatMap((spec) => (spec ? [formatKey(spec, form)] : []));
  return names.length > 0 ? names.join(" ") : undefined;
}

/** "Also Option+W", or undefined when the action has no key. For the help of a slash command. */
export function alsoKey(action: Action): string | undefined {
  const name = keyName(action);
  return name && `Also ${name}`;
}
