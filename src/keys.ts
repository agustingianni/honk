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

import type { KeyEvent } from "@opentui/core";
import { glyphs } from "./ui/glyphs.ts";

/**
 * Where an action's key works, so two actions may share a key when they never
 * work at the same time.
 *
 * - "app": also with the omnibox open. Not while the image preview is open: any
 *   key closes it.
 * - "main": the chat view, with no omnibox, image preview or Context view open.
 * - "channelList": the channel list in the omnibox.
 */
export type Scope = "app" | "main" | "channelList";

export interface Binding {
  /** Keys such as "alt+w" or "ctrl+k". The first one is the one hints name. */
  keys: readonly string[];
  scope: Scope;
  /** What the key does, to finish "To ... with Option+W". */
  does: string;
  /** The slash command that does the same, for text that names a way to do it when the key is unbound. */
  command?: string;
}

export const DEFAULT_BINDINGS = {
  omnibox: { keys: ["ctrl+k"], scope: "app", does: "open the omnibox" },
  search: { keys: ["ctrl+f"], scope: "app", does: "search your chat logs", command: "/search" },
  preview: { keys: ["ctrl+o"], scope: "main", does: "show the newest image link", command: "/preview" },
  toggleSidebar: { keys: ["ctrl+b"], scope: "main", does: "show or hide the sidebar" },
  toggleUserList: { keys: ["alt+u"], scope: "main", does: "show or hide the user list" },
  listChannels: { keys: ["alt+l"], scope: "main", does: "open the channel list", command: "/list" },
  closeBuffer: { keys: ["alt+w"], scope: "main", does: "close this buffer", command: "/close" },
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
/** The actions that a slash command also does: keyOr can always name a way to do them. */
export type CommandAction = {
  [A in Action]: (typeof DEFAULT_BINDINGS)[A] extends { command: string } ? A : never;
}[Action];

export const PIN_ACTIONS = ["pin1", "pin2", "pin3", "pin4", "pin5", "pin6", "pin7", "pin8", "pin9"] as const satisfies readonly Action[];

/**
 * Keys honk keeps for itself, and why. A binding must not use one of these in a scope
 * where it works. Only the clash checks read this list: the handlers test these keys
 * themselves. Ctrl+K, Ctrl+F and Ctrl+B are missing on purpose: the input has them
 * too, but honk's own actions take them.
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
  { key: "alt+a", scope: "app", why: "moves to the start of the input" },
  { key: "alt+e", scope: "app", why: "moves to the end of the input" },
  { key: "ctrl+-", scope: "app", why: "undoes an edit in the input" },
  { key: "ctrl+.", scope: "app", why: "redoes an edit in the input" },
  ...["left", "right", "home", "end", "backspace", "delete"].flatMap((name) =>
    ["", "shift+"].map((shift) => ({ key: `${shift}${name}`, scope: "app" as const, why: "moves or edits in the input" })),
  ),
  ...["left", "right", "backspace", "delete"].flatMap((name) =>
    ["ctrl+", "alt+"].map((mod) => ({ key: `${mod}${name}`, scope: "app" as const, why: "moves or deletes a word in the input" })),
  ),
  { key: "ctrl+shift+a", scope: "app", why: "selects to the start of the input" },
  { key: "ctrl+shift+e", scope: "app", why: "selects to the end of the input" },
  { key: "ctrl+shift+d", scope: "app", why: "deletes the input line" },
];

/** The keys a terminal can send by name, besides a single character such as "w" or "!". */
const NAMED_KEYS = new Set([
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "insert", "delete",
  "backspace", "tab", "escape", "return", "space",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);

/**
 * Why a terminal cannot send `spec` to honk as honk would read it, or why it would get
 * in the way of typing, or undefined when it is fine to bind.
 *
 *   keyProblem(parseKey("alt+w")!)   -> undefined
 *   keyProblem(parseKey("w")!)       -> "types a character: add ctrl or alt"
 *   keyProblem(parseKey("ctrl+1")!)  -> "most terminals can't send Ctrl with a digit or a symbol"
 */
export function keyProblem(spec: KeySpec): string | undefined {
  const char = [...spec.name].length === 1;
  if (!char && !NAMED_KEYS.has(spec.name)) return "is not a key";
  if ((char || spec.name === "space") && !spec.ctrl && !spec.alt) return "types a character: add ctrl or alt";
  const letter = /^[a-z]$/.test(spec.name);
  if (spec.ctrl && char && !letter) return "most terminals can't send Ctrl with a digit or a symbol";
  if (spec.shift && letter) return "most terminals send Shift with a letter as the letter alone";
  if (spec.shift && char && !letter) return 'with Shift, write the character it types, such as "alt+!" for Alt+Shift+1';
  return undefined;
}

/** The reason `spec` is a key honk keeps in `scope`, or undefined. */
export function fixedReason(spec: KeySpec, scope: Scope): string | undefined {
  return FIXED_KEYS.find((f) => scopesOverlap(scope, f.scope) && sameKey(parseKey(f.key)!, spec))?.why;
}

export function isAction(name: string): name is Action {
  return Object.hasOwn(DEFAULT_BINDINGS, name);
}

/** The keys a config sets, by action. An action it leaves out keeps its default keys. */
export type KeyOverrides = Readonly<Partial<Record<Action, readonly string[]>>>;

/**
 * The bindings with `overrides`: an action named there gets those keys. A key the
 * overrides give one action is taken from the default keys of any other action that
 * works at the same time, so { "closeBuffer": ["alt+l"] } leaves the channel list
 * with no key. Assumes keyConfig.ts checked the overrides.
 */
export function resolveBindings(overrides: KeyOverrides): Bindings {
  const taken = (Object.keys(overrides) as Action[]).flatMap((action) =>
    (overrides[action] ?? []).map((key) => ({ spec: parseKey(key)!, scope: DEFAULT_BINDINGS[action].scope })),
  );
  const out = {} as Record<Action, Binding>;
  for (const action of Object.keys(DEFAULT_BINDINGS) as Action[]) {
    const binding: Binding = DEFAULT_BINDINGS[action];
    const own = overrides[action];
    const keys =
      own ??
      binding.keys.filter((key) => !taken.some((t) => scopesOverlap(t.scope, binding.scope) && sameKey(t.spec, parseKey(key)!)));
    out[action] = { ...binding, keys };
  }
  return out;
}

/** A key such as "alt+w", taken apart. */
export interface KeySpec {
  name: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

// The same names @opentui/keymap reads (opencode's key config uses it), so a config
// would still work if honk moved to it.
const MODIFIERS: Readonly<Record<string, "ctrl" | "alt" | "shift">> = {
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  meta: "alt",
  shift: "shift",
};
const NAME_ALIASES: Readonly<Record<string, string>> = { enter: "return", esc: "escape", pgup: "pageup", pgdown: "pagedown", plus: "+" };

/**
 * Takes "alt+w" or "ctrl+shift+up" apart, or returns undefined for a key it cannot
 * read: an unknown modifier, a modifier twice, or no key name. "ctrl++" and
 * "ctrl+plus" are the plus key.
 *
 *   parseKey("ctrl+shift+up") -> { name: "up", ctrl: true, alt: false, shift: true }
 *   parseKey("option+enter")  -> { name: "return", ctrl: false, alt: true, shift: false }
 *   parseKey("hyper+w")       -> undefined
 */
export function parseKey(text: string): KeySpec | undefined {
  const lower = text.trim().toLowerCase();
  const plus = lower === "+" || lower.endsWith("++");
  const parts = (plus ? lower.slice(0, -1) : lower).split("+");
  const last = parts.pop();
  const name = plus ? "+" : last && (NAME_ALIASES[last] ?? last);
  if (!name || (plus && last !== "")) return undefined;
  const spec: KeySpec = { name, ctrl: false, alt: false, shift: false };
  for (const part of parts) {
    const mod = MODIFIERS[part];
    if (!mod || spec[mod]) return undefined;
    spec[mod] = true;
  }
  return spec;
}

/** The parts of a key event that matches looks at, so tests can build one. */
export type KeyPress = Pick<KeyEvent, "name" | "ctrl" | "meta" | "shift"> & Partial<Pick<KeyEvent, "option">>;

/**
 * Whether `key` is `spec`, with exactly its modifiers: Shift+Alt+Up is not Alt+Up,
 * so it only scrolls the chat (Shift+Up) and does not also switch the buffer. Alt
 * arrives as meta or option, depending on the terminal. Without the kitty keyboard
 * protocol, Alt+W with caps lock or Shift arrives as "W" with no Shift: like
 * @opentui/keymap, honk reads it as Alt+W.
 */
function keyIs(key: KeyPress, spec: KeySpec): boolean {
  return (
    key.name.toLowerCase() === spec.name &&
    key.ctrl === spec.ctrl &&
    (key.meta || !!key.option) === spec.alt &&
    key.shift === spec.shift
  );
}

/** Whether two keys are the same key, as keyIs reads them: for the clash checks. */
export function sameKey(a: KeySpec, b: KeySpec): boolean {
  return a.name === b.name && sameModifiers(a, b);
}

/** Whether two scopes can be active at the same time. */
export function scopesOverlap(a: Scope, b: Scope): boolean {
  return a === b || a === "app" || b === "app";
}

// The bindings in use, and their keys taken apart once, not at every key press.
// index.tsx and /reload set them from the "keys" of the config file.
let current: Bindings = DEFAULT_BINDINGS;
let parsed = parseAll(current);

/** The keys of each action that parseKey can read. Config checks will refuse the others. */
function parseAll(bindings: Bindings): Record<Action, KeySpec[]> {
  const out = {} as Record<Action, KeySpec[]>;
  for (const action of Object.keys(bindings) as Action[]) {
    out[action] = bindings[action].keys.flatMap((text) => parseKey(text) ?? []);
  }
  return out;
}

/** Sets the bindings in use. index.tsx calls it once; tests reset with applyBindings(). */
export function applyBindings(bindings: Bindings = DEFAULT_BINDINGS): void {
  current = bindings;
  parsed = parseAll(bindings);
}

/** What `action` does: "close this buffer". */
export function does(action: Action): string {
  return current[action].does;
}

function specs(action: Action): KeySpec[] {
  return parsed[action];
}

/** The action that has exactly the key `spec`, or undefined. */
export function actionFor(spec: KeySpec): Action | undefined {
  return (Object.keys(parsed) as Action[]).find((action) => specs(action).some((s) => sameKey(s, spec)));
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
let mac = false;

export function applyPlatform(name: NodeJS.Platform): void {
  mac = name === "darwin";
}

export function isMac(): boolean {
  return mac;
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
  if (spec.alt) text = `${mac ? "Option" : "Alt"}+${text}`;
  if (spec.ctrl) text = form === "short" && !spec.alt && !spec.shift ? `^${text}` : `Ctrl+${text}`;
  return text;
}

/** The name of the first key of `action`, such as "Option+W", or undefined when it has no key. */
export function keyName(action: Action, form: "long" | "short" = "long"): string | undefined {
  const [spec] = specs(action);
  return spec && formatKey(spec, form);
}

/**
 * How to do `action`, for a sentence: its key, or its slash command when it has no
 * key. Config can change an action's keys, not its command.
 *
 *   keyOr("search") -> "Ctrl+F", or "/search" with the key unbound
 */
export function keyOr(action: CommandAction, form: "long" | "short" = "long"): string {
  return keyName(action, form) ?? DEFAULT_BINDINGS[action].command;
}

function sameModifiers(a: KeySpec, b: KeySpec): boolean {
  return a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;
}

/**
 * One hint for the keys of pins 1 to `last`: "Alt+1" for one pin, "Alt+1-3" when they
 * are the same modifiers on the digits 1 to `last`. Otherwise undefined: no one key
 * names them all.
 */
export function pinRangeName(last: number): string | undefined {
  const keys = PIN_ACTIONS.slice(0, last).map((action) => specs(action)[0]);
  const [first] = keys;
  if (!first) return undefined;
  if (last === 1) return formatKey(first, "short");
  const digits = keys.every((spec, i) => spec?.name === String(i + 1) && sameModifiers(spec, first));
  return digits ? formatKey(first, "short", `1-${last}`) : undefined;
}

/**
 * One hint for the keys that go to the buffer above and below: "Alt+Up/Down" (with the
 * arrows from glyphs) when they are the same modifiers on Up and Down, otherwise both
 * names, or whichever one has a key.
 */
export function switchBufferName(): string | undefined {
  const [prev] = specs("previousBuffer");
  const [next] = specs("nextBuffer");
  if (prev && next && prev.name === "up" && next.name === "down" && sameModifiers(prev, next)) {
    return formatKey(prev, "short", glyphs.upDown);
  }
  const names = [prev, next].flatMap((spec) => (spec ? [formatKey(spec, "short")] : []));
  return names.length > 0 ? names.join(" ") : undefined;
}
