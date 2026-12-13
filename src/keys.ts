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
  /**
   * Keys such as "alt+w", "ctrl+o" or "<leader>w" (the leader key, then W). The first
   * one is the one hints name, but on macOS a key after the leader goes first (hintSpec).
   */
  keys: readonly string[];
  scope: Scope;
  /** What the key does, to finish "To ... with Option+W". */
  does: string;
  /** The slash command that does the same, for text that names a way to do it when the key is unbound. */
  command?: string;
}

export const DEFAULT_BINDINGS = {
  // The first key of a key in two parts, such as Ctrl+X W: "<leader>w" in the keys
  // below. The second part may be a plain key, so it reaches honk in every terminal,
  // also where Alt types characters (a default Mac terminal) or Alt+Up arrives as Up
  // (Terminal.app). opencode has the same leader, Ctrl+X.
  leader: { keys: ["ctrl+x"], scope: "main", does: "start a key in two parts, such as Ctrl+X W" },
  omnibox: { keys: ["ctrl+o"], scope: "app", does: "open the omnibox" },
  search: { keys: ["ctrl+f"], scope: "app", does: "search your chat logs", command: "/search" },
  // No key: /preview, or a click on an image link.
  preview: { keys: [], scope: "main", does: "show the newest image link", command: "/preview" },
  toggleSidebar: { keys: ["ctrl+b"], scope: "main", does: "show or hide the sidebar" },
  toggleUserList: { keys: ["alt+u", "<leader>u"], scope: "main", does: "show or hide the user list" },
  // Alt+H, not Alt+F: Alt+F moves forward a word in the input.
  toggleHideRead: { keys: ["alt+h", "<leader>h"], scope: "main", does: "show only the pinned and unread buffers in the sidebar, or all of them" },
  settings: { keys: ["<leader>,"], scope: "main", does: "open the settings", command: "/settings" },
  listChannels: { keys: ["alt+l", "<leader>l"], scope: "main", does: "open the channel list", command: "/list" },
  mentions: { keys: ["alt+m", "<leader>m"], scope: "main", does: "list your unread mentions", command: "/mentions" },
  closeBuffer: { keys: ["alt+w", "<leader>w"], scope: "main", does: "close this buffer", command: "/close" },
  previousBuffer: { keys: ["alt+up", "<leader>up"], scope: "main", does: "go to the buffer above" },
  nextBuffer: { keys: ["alt+down", "<leader>down"], scope: "main", does: "go to the buffer below" },
  pin1: { keys: ["alt+1", "<leader>1"], scope: "main", does: "go to pin 1" },
  pin2: { keys: ["alt+2", "<leader>2"], scope: "main", does: "go to pin 2" },
  pin3: { keys: ["alt+3", "<leader>3"], scope: "main", does: "go to pin 3" },
  pin4: { keys: ["alt+4", "<leader>4"], scope: "main", does: "go to pin 4" },
  pin5: { keys: ["alt+5", "<leader>5"], scope: "main", does: "go to pin 5" },
  pin6: { keys: ["alt+6", "<leader>6"], scope: "main", does: "go to pin 6" },
  pin7: { keys: ["alt+7", "<leader>7"], scope: "main", does: "go to pin 7" },
  pin8: { keys: ["alt+8", "<leader>8"], scope: "main", does: "go to pin 8" },
  pin9: { keys: ["alt+9", "<leader>9"], scope: "main", does: "go to pin 9" },
  reloadChannels: { keys: ["ctrl+r"], scope: "channelList", does: "ask the server for the list again" },
  smallChannels: { keys: ["ctrl+s"], scope: "channelList", does: "show or hide the small channels" },
} as const satisfies Record<string, Binding>;

export type Action = keyof typeof DEFAULT_BINDINGS;
export type Bindings = Readonly<Record<Action, Binding>>;
/** The actions that a slash command also does: keyOr can always name a way to do them. */
export type CommandAction = {
  [A in Action]: (typeof DEFAULT_BINDINGS)[A] extends { command: string } ? A : never;
}[Action];

/** Every action, in table order. */
export const ACTIONS = Object.keys(DEFAULT_BINDINGS) as Action[];

export const PIN_ACTIONS = ["pin1", "pin2", "pin3", "pin4", "pin5", "pin6", "pin7", "pin8", "pin9"] as const satisfies readonly Action[];

/**
 * Keys honk keeps for itself, and why. A binding must not use one of these in a scope
 * where it works. Only the clash checks read this list: the handlers test these keys
 * themselves. Ctrl+F and Ctrl+B are missing on purpose: the input has them too, but
 * honk's own actions take them.
 */
export const FIXED_KEYS: readonly { key: string; scope: Scope; why: string; alsoAfterLeader?: true }[] = [
  // These stay out also after the leader key: honk or the terminal acts on them first,
  // or they arrive as another key.
  { key: "ctrl+c", scope: "app", why: "clears the input, quits on a second press, closes the omnibox or image preview, or copies the selection", alsoAfterLeader: true },
  { key: "ctrl+z", scope: "app", why: "suspends honk in most terminals", alsoAfterLeader: true },
  // The same bytes as other keys in a terminal without the kitty keyboard protocol.
  { key: "ctrl+h", scope: "app", why: "is Backspace in most terminals", alsoAfterLeader: true },
  { key: "ctrl+i", scope: "app", why: "is Tab in most terminals", alsoAfterLeader: true },
  { key: "ctrl+m", scope: "app", why: "is Enter in most terminals", alsoAfterLeader: true },
  { key: "ctrl+j", scope: "app", why: "is a newline in most terminals", alsoAfterLeader: true },
  { key: "ctrl+[", scope: "app", why: "is Esc in most terminals", alsoAfterLeader: true },
  { key: "escape", scope: "app", why: "closes the omnibox, a list or a view" },
  { key: "return", scope: "app", why: "sends the input or picks a row" },
  { key: "tab", scope: "main", why: "completes a nick, channel or command" },
  { key: "shift+tab", scope: "main", why: "steps back in the completion list" },
  { key: "up", scope: "app", why: "walks through the lines you sent, or moves the selection" },
  { key: "down", scope: "app", why: "walks through the lines you sent, puts a draft away, or moves the selection" },
  { key: "ctrl+p", scope: "app", why: "walks through the lines you sent, or moves the selection" },
  { key: "ctrl+n", scope: "app", why: "walks through the lines you sent, puts a draft away, or moves the selection" },
  { key: "shift+up", scope: "main", why: "scrolls the chat, or extends a chat selection" },
  { key: "shift+down", scope: "main", why: "scrolls the chat, or extends a chat selection" },
  { key: "pageup", scope: "main", why: "scrolls the chat" },
  { key: "pagedown", scope: "main", why: "scrolls the chat" },
  // The input's own keys, as in a shell.
  { key: "ctrl+a", scope: "app", why: "moves to the start of the input" },
  { key: "ctrl+e", scope: "app", why: "moves to the end of the input" },
  { key: "ctrl+d", scope: "app", why: "deletes a character in the input" },
  { key: "ctrl+w", scope: "app", why: "deletes a word in the input" },
  { key: "ctrl+u", scope: "app", why: "deletes to the start of the input" },
  { key: "ctrl+k", scope: "app", why: "deletes to the end of the input" },
  { key: "ctrl+y", scope: "app", why: "pastes the text deleted last in the input" },
  { key: "alt+b", scope: "app", why: "moves back a word in the input" },
  { key: "alt+f", scope: "app", why: "moves forward a word in the input" },
  { key: "alt+d", scope: "app", why: "deletes a word forward in the input" },
  { key: "alt+a", scope: "app", why: "moves to the start of the row in the input" },
  { key: "alt+e", scope: "app", why: "moves to the end of the row in the input" },
  { key: "ctrl+-", scope: "app", why: "undoes an edit in the input" },
  { key: "ctrl+.", scope: "app", why: "redoes an edit in the input" },
  ...["left", "right", "home", "end", "backspace", "delete"].flatMap((name) =>
    ["", "shift+"].map((shift) => ({ key: `${shift}${name}`, scope: "app" as const, why: "moves or edits in the input" })),
  ).filter((k) => k.key !== "shift+left" && k.key !== "shift+right"),
  { key: "shift+left", scope: "app", why: "moves in the input, or extends a chat selection" },
  { key: "shift+right", scope: "app", why: "moves in the input, or extends a chat selection" },
  ...["left", "right", "backspace", "delete"].flatMap((name) =>
    ["ctrl+", "alt+"].map((mod) => ({ key: `${mod}${name}`, scope: "app" as const, why: "moves or deletes a word in the input" })),
  ),
  ...["left", "right"].map((name) => ({ key: `alt+shift+${name}`, scope: "app" as const, why: "selects a word in the input" })),
  { key: "alt+return", scope: "app", why: "sends the input" },
  { key: "alt+shift+a", scope: "app", why: "selects to the start of the line in the input" },
  { key: "alt+shift+e", scope: "app", why: "selects to the end of the line in the input" },
  { key: "alt+shift+b", scope: "app", why: "selects a word back in the input" },
  { key: "alt+shift+f", scope: "app", why: "selects a word forward in the input" },
  { key: "ctrl+shift+a", scope: "app", why: "selects to the start of the input" },
  { key: "ctrl+shift+e", scope: "app", why: "selects to the end of the input" },
  { key: "ctrl+shift+d", scope: "app", why: "deletes the input line" },
];

/** A key such as "alt+w", taken apart. */
export interface KeySpec {
  name: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  /** The key after the leader key: "<leader>w" is Ctrl+X, then W. */
  leader?: boolean;
}

/** How a key after the leader key starts, as in @opentui/keymap: "<leader>w". */
const LEADER = "<leader>";

// The same names @opentui/keymap reads (opencode's key config uses it), so a config
// would still work if honk moved to it.
// Maps, not objects: a key such as "alt+constructor" must not find Object.prototype.
const MODIFIERS = new Map<string, "ctrl" | "alt" | "shift">([
  ["ctrl", "ctrl"],
  ["control", "ctrl"],
  ["alt", "alt"],
  ["option", "alt"],
  ["meta", "alt"],
  ["shift", "shift"],
]);
/** Modifiers @opentui/keymap knows that reach honk only through the kitty keyboard protocol. */
const UNSEEN_MODIFIERS = new Set(["super", "cmd", "command", "hyper"]);
const NAME_ALIASES = new Map([
  ["enter", "return"],
  ["esc", "escape"],
  ["pgup", "pageup"],
  ["pgdown", "pagedown"],
  ["plus", "+"],
]);

/**
 * Takes "alt+w" or "ctrl+shift+up" apart, or returns undefined for a key it cannot
 * read: an unknown modifier, a modifier twice, or no key name. "ctrl++" and
 * "ctrl+plus" are the plus key.
 *
 *   parseKey("ctrl+shift+up") -> { name: "up", ctrl: true, alt: false, shift: true }
 *   parseKey("option+enter")  -> { name: "return", ctrl: false, alt: true, shift: false }
 *   parseKey("<leader>w")     -> { name: "w", ctrl: false, alt: false, shift: false, leader: true }
 *   parseKey("hyper+w")       -> undefined
 */
export function parseKey(text: string): KeySpec | undefined {
  let lower = text.toLowerCase();
  const leader = lower.startsWith(LEADER);
  if (leader) lower = lower.slice(LEADER.length);
  // A last "+" with nothing before it, or after another "+", is the plus key.
  const parts = lower.replace(/(^|\+)\+$/, "$1plus").split("+");
  const last = parts.pop();
  const name = last && (NAME_ALIASES.get(last) ?? last);
  if (!name) return undefined;
  const spec: KeySpec = { name, ctrl: false, alt: false, shift: false, ...(leader && { leader: true }) };
  for (const part of parts) {
    const mod = MODIFIERS.get(part);
    if (!mod || spec[mod]) return undefined;
    spec[mod] = true;
  }
  return spec;
}

/** The keys a terminal can send by name, besides a single character such as "w" or "!". */
const NAMED_KEYS = new Set([
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown", "insert", "delete",
  "backspace", "tab", "escape", "return", "space",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`),
]);

/** A key and where it works, for the clash rule. */
interface ScopedKey {
  spec: KeySpec;
  scope: Scope;
}

/** Whether two keys clash: the same key, in scopes that can be active at the same time. */
function clash(a: ScopedKey, b: ScopedKey): boolean {
  return sameKey(a.spec, b.spec) && scopesOverlap(a.scope, b.scope);
}

const FIXED_SPECS = FIXED_KEYS.map((f) => ({ ...f, spec: parseKey(f.key)! }));

/** Whether the key named `name`, with no Ctrl or Alt, types into the input: "w", "!", "space". */
export function typesText(name: string): boolean {
  return [...name].length === 1 || name === "space";
}

/**
 * Reads `text` as a key for an action that works in `scope`. Gives the key, or the
 * end of a sentence that says why it can't be bound: a terminal can't send it to
 * honk as honk would read it, it types a character, or honk or the input uses it.
 *
 *   checkKey("alt+w", "main")  -> { spec: { name: "w", alt: true, ... } }
 *   checkKey("w", "main")      -> { problem: "types a character: add ctrl or alt, or start it with <leader>" }
 *   checkKey("<leader>w", "main") -> { spec: { name: "w", leader: true, ... } }
 *   checkKey("ctrl+w", "main") -> { problem: "deletes a word in the input" }
 */
export function checkKey(text: string, scope: Scope): { spec: KeySpec } | { problem: string } {
  const lower = text.toLowerCase();
  if (lower.split("+").some((part) => UNSEEN_MODIFIERS.has(part))) {
    return { problem: "honk does not take yet: Super, Cmd and Hyper reach honk only in a terminal with the kitty keyboard protocol" };
  }
  const spec = parseKey(lower);
  const char = spec !== undefined && [...spec.name].length === 1;
  if (!spec || (!char && !NAMED_KEYS.has(spec.name))) {
    return { problem: 'is not a key. Write keys such as "alt+w" or "ctrl+shift+up"' };
  }
  const letter = /^[a-z]$/.test(spec.name);
  // After the leader key, a plain key types nothing: honk takes it.
  if (spec.leader && spec.name === "escape") return { problem: "cancels the leader key" };
  if (spec.leader && scope === "channelList") return { problem: "can't work: the leader key works only in the chat view, not in the channel list" };
  if (!spec.leader && typesText(spec.name) && !spec.ctrl && !spec.alt) {
    return { problem: "types a character: add ctrl or alt, or start it with <leader>" };
  }
  if (spec.ctrl && char && !letter) return { problem: "most terminals can't send Ctrl with a digit or a symbol" };
  if (spec.ctrl && spec.shift && letter) return { problem: "most terminals send Ctrl+Shift with a letter as Ctrl alone" };
  // Tab, Enter and Esc arrive as themselves, whatever Ctrl or Shift is held. Shift+Tab
  // has a sequence of its own.
  const plain = ["tab", "return", "escape"].includes(spec.name) && !(spec.shift && !spec.ctrl && spec.name === "tab");
  if (plain && (spec.ctrl || spec.shift)) {
    return { problem: `most terminals send as plain ${formatKey({ ...spec, ctrl: false, shift: false, alt: false })}` };
  }
  if (spec.shift && char && !letter) return { problem: 'with Shift, write the character it types, such as "alt+!" for Alt+Shift+1' };
  // After the leader, the input and honk's other keys never see the key, so only the
  // fixed keys that come first, or arrive as another key, are in the way.
  const bare = { ...spec, leader: false };
  const fixed = FIXED_SPECS.find((f) => (!spec.leader || f.alsoAfterLeader) && clash(f, { spec: bare, scope }));
  return fixed ? { problem: fixed.why } : { spec };
}

export function isAction(name: string): name is Action {
  return Object.hasOwn(DEFAULT_BINDINGS, name);
}

/** The keys a config sets, by action. An action it leaves out keeps its default keys. */
export type KeyOverrides = Readonly<Partial<Record<Action, readonly string[]>>>;

/** The action in `keys` that already has a key clashing with `key` in `scope`, or undefined. */
export function clashingAction(keys: KeyOverrides, key: KeySpec, scope: Scope): Action | undefined {
  return ACTIONS.find((action) =>
    (keys[action] ?? []).some((text) => {
      const spec = parseKey(text);
      return spec !== undefined && clash({ spec, scope: DEFAULT_BINDINGS[action].scope }, { spec: key, scope });
    }),
  );
}

/**
 * The bindings with `overrides`: an action named there gets those keys. A key the
 * overrides give one action is taken from the default keys of any other action that
 * works at the same time, so { "closeBuffer": ["alt+l"] } leaves the channel list
 * with no key.
 */
export function resolveBindings(overrides: KeyOverrides): Bindings {
  const out = {} as Record<Action, Binding>;
  for (const action of ACTIONS) {
    const binding: Binding = DEFAULT_BINDINGS[action];
    const keys =
      overrides[action] ??
      binding.keys.filter((text) => {
        const spec = parseKey(text);
        return spec === undefined || clashingAction(overrides, spec, binding.scope) === undefined;
      });
    out[action] = { ...binding, keys };
  }
  return out;
}

/** The parts of a key event that matches looks at, so tests can build one. */
export type KeyPress = Pick<KeyEvent, "name" | "ctrl" | "meta" | "shift"> & Partial<Pick<KeyEvent, "option">>;

/**
 * Whether `key` is `spec`, with exactly its modifiers: Shift+Alt+Up is not Alt+Up,
 * so it only scrolls the chat (Shift+Up) and does not also switch the buffer. Alt
 * arrives as meta or option, depending on the terminal. Without the kitty keyboard
 * protocol, Alt+Shift+W arrives as "W" with Shift, which matches "alt+shift+w", as in
 * @opentui/keymap. With caps lock on, Alt+W arrives the same way, so it does not
 * match "alt+w".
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

/**
 * The keys of each action that parseKey can read. Config checks will refuse the
 * others. With no leader key, the keys after it can't be pressed, so they go too.
 */
function parseAll(bindings: Bindings): Record<Action, KeySpec[]> {
  const out = {} as Record<Action, KeySpec[]>;
  for (const action of ACTIONS) {
    out[action] = bindings[action].keys.flatMap((text) => parseKey(text) ?? []);
  }
  if (out.leader.length === 0) {
    for (const action of ACTIONS) out[action] = out[action].filter((spec) => !spec.leader);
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
  return ACTIONS.find((action) => specs(action).some((s) => sameKey(s, spec)));
}

/**
 * Whether `key` is one of the keys of `action`. `afterLeader` says whether the leader
 * key came just before: then only the keys after it count, such as "<leader>w".
 */
export function matches(key: KeyPress, action: Action, afterLeader = false): boolean {
  return specs(action).some((spec) => !!spec.leader === afterLeader && keyIs(key, spec));
}

/** The pin, 1 to 9, whose key `key` is, or undefined. */
export function pinFor(key: KeyPress, afterLeader = false): number | undefined {
  const i = PIN_ACTIONS.findIndex((action) => matches(key, action, afterLeader));
  return i === -1 ? undefined : i + 1;
}

/** How long the leader key waits for the key after it, as in opencode. */
export const LEADER_TIMEOUT_MS = 2000;

/**
 * How long the leader waits after a click on its hint, "^X more": on a phone, finding
 * and tapping the next hint takes longer than a key.
 */
export const LEADER_CLICK_TIMEOUT_MS = 10_000;

/** How long Up or Down alone repeats Ctrl+X Up or Ctrl+X Down (see leader.ts). */
export const REPEAT_TIMEOUT_MS = 1000;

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
  home: "Home",
  end: "End",
  insert: "Insert",
  delete: "Delete",
  backspace: "Backspace",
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
 *   formatKey(parseKey("<leader>w")!, "short")    -> "^X W"
 */
export function formatKey(spec: KeySpec, form: "long" | "short" = "long", name = keyLabel(spec.name)): string {
  if (spec.leader) {
    const [leader] = specs("leader");
    const rest = formatKey({ ...spec, leader: false }, form, name);
    return leader ? `${formatKey(leader, form)} ${rest}` : rest;
  }
  let text = spec.shift ? `Shift+${name}` : name;
  if (spec.alt) text = `${mac ? "Option" : "Alt"}+${text}`;
  if (spec.ctrl) text = form === "short" && !spec.alt && !spec.shift ? `^${text}` : `Ctrl+${text}`;
  return text;
}

/**
 * The key hints name for `action`: its first key. On macOS, its first key after the
 * leader comes first, when it has one: a Mac terminal types characters for Option
 * keys by default, so Option+W does nothing there, and Ctrl+X W always works.
 */
function hintSpec(action: Action): KeySpec | undefined {
  return (mac && leaderSpec(action)) || specs(action)[0];
}

/** `action`'s first key after the leader, such as "<leader>w", or undefined. */
function leaderSpec(action: Action): KeySpec | undefined {
  return specs(action).find((spec) => spec.leader);
}

/**
 * The name of the key hints name for `action`, such as "Option+W", or undefined when
 * it has no key. With `afterLeader`, the name of its key after the leader, without
 * the leader, for the status bar while the leader key waits: "W", not "^X W".
 */
export function keyName(action: Action, form: "long" | "short" = "long", afterLeader = false): string | undefined {
  const spec = pick(action, afterLeader);
  return spec && formatKey(spec, form);
}

/** The name of `action`'s first key after the leader, such as "Ctrl+X W", or undefined. */
export function leaderKeyName(action: Action, form: "long" | "short" = "long"): string | undefined {
  const spec = leaderSpec(action);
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

/**
 * The key a hint names for `action`, or with `afterLeader`, its key after the leader
 * without the leader, for the status bar while the leader key waits: "W", not "^X W".
 */
function pick(action: Action, afterLeader: boolean): KeySpec | undefined {
  if (!afterLeader) return hintSpec(action);
  const spec = leaderSpec(action);
  return spec && { ...spec, leader: false };
}

function sameModifiers(a: KeySpec, b: KeySpec): boolean {
  return a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && !!a.leader === !!b.leader;
}

/**
 * One hint for the keys of pins 1 to `last`: "Alt+1" for one pin, "Alt+1-3" when they
 * are the same modifiers on the digits 1 to `last`. Otherwise undefined: no one key
 * names them all. With `afterLeader`, their keys after the leader, without it: "1-3".
 */
export function pinRangeName(last: number, afterLeader = false): string | undefined {
  const keys = PIN_ACTIONS.slice(0, last).map((action) => pick(action, afterLeader));
  const [first] = keys;
  if (!first) return undefined;
  if (last === 1) return formatKey(first, "short");
  const digits = keys.every((spec, i) => spec?.name === String(i + 1) && sameModifiers(spec, first));
  return digits ? formatKey(first, "short", `1-${last}`) : undefined;
}

/**
 * One hint for the keys that go to the buffer above and below, in parts, each with its
 * action: "Alt+↑" and "/↓" (arrows from glyphs) when they are the same modifiers on Up
 * and Down, otherwise both names, "Alt+K" and " Alt+J", or whichever one has a key.
 * With `afterLeader`, their keys after the leader, without it.
 */
export function switchBufferParts(afterLeader = false): { text: string; action: Action }[] {
  const prev = pick("previousBuffer", afterLeader);
  const next = pick("nextBuffer", afterLeader);
  if (prev && next && prev.name === "up" && next.name === "down" && sameModifiers(prev, next)) {
    const [up, down] = glyphs.upDown.split("/");
    return [
      { text: formatKey(prev, "short", up), action: "previousBuffer" },
      { text: `/${down}`, action: "nextBuffer" },
    ];
  }
  const parts = ([[prev, "previousBuffer"], [next, "nextBuffer"]] as const).flatMap(([spec, action]) =>
    spec ? [{ text: formatKey(spec, "short"), action }] : [],
  );
  return parts.map((part, i) => (i === 0 ? part : { ...part, text: ` ${part.text}` }));
}

/** switchBufferParts as one name, "Alt+↑/↓", or undefined with no key. */
export function switchBufferName(afterLeader = false): string | undefined {
  const parts = switchBufferParts(afterLeader);
  return parts.length > 0 ? parts.map((part) => part.text).join("") : undefined;
}
