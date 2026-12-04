// The "keys" of the config file: which keys run honk's actions.
//
//   "keys": { "nextBuffer": ["alt+down", "ctrl+g"], "closeBuffer": "none", "pin1": "alt+&" }
//
// "<leader>w" is a key in two parts: the leader key (Ctrl+X, or "keys.leader"), then W.
//
// An action left out keeps its default keys. [], "none" or false leave it with no
// key. A string is a list too: "alt+down,ctrl+g". This is the syntax of opencode's
// key config (@opentui/keymap), so a config would still work if honk moved to it.
// keys.ts holds the actions and their defaults.

// A cycle with config.ts, which is fine: ConfigError is only used when a check fails.
import { ConfigError, isNameList } from "./configValues.ts";
import {
  ACTIONS,
  type Action,
  applyBindings,
  checkKey,
  clashingAction,
  DEFAULT_BINDINGS,
  isAction,
  type KeyOverrides,
  parseKey,
  resolveBindings,
} from "./keys.ts";
import { docsUrl } from "./docsUrl.ts";

const EXAMPLE = '{"closeBuffer": ["ctrl+g"]}';

/**
 * The keys a config value names, or undefined when it is not a key list.
 *
 *   keyList("alt+down,ctrl+g") -> ["alt+down", "ctrl+g"]
 *   keyList("alt+,")           -> ["alt+,"]   (a comma right after "+" is the comma key)
 *   keyList("ctrl++,alt+x")    -> ["ctrl++", "alt+x"]
 *   keyList("none")            -> []
 */
function keyList(value: unknown): string[] | undefined {
  if (value === false || value === "none") return [];
  const items: unknown[] = Array.isArray(value) ? value : [value];
  if (!isNameList(items)) return undefined;
  // A comma right after a lone "+" is the comma key: "alt+," but not "ctrl++,alt+x".
  return items.flatMap((k) => k.split(/(?<!(?<!\+)\+),/)).map((k) => k.trim()).filter((k) => k !== "");
}

/** The action whose name is closest to `name`, for "Did you mean", or undefined. */
function closestAction(name: string): Action | undefined {
  let best: { action: Action; distance: number } | undefined;
  for (const action of ACTIONS) {
    const distance = editDistance(name.toLowerCase(), action.toLowerCase());
    if (distance <= 3 && (!best || distance < best.distance)) best = { action, distance };
  }
  return best?.action;
}

/** How many single-letter edits turn `a` into `b`. */
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = row;
  }
  return prev[b.length]!;
}

/**
 * Checks the "keys" of the config file at `path` and returns them, with each key in
 * lowercase. Throws a ConfigError that says what is wrong:
 *
 *   readKeys(path, { closeBufer: [] })        -> '"keys.closeBufer" is not an action. Did you mean "closeBuffer"?'
 *   readKeys(path, { closeBuffer: ["ctrl+w"] }) -> '"keys.closeBuffer" has "ctrl+w", which deletes a word in the input'
 */
export function readKeys(path: string, value: unknown): KeyOverrides {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ConfigError(`${path}: "keys" must be an object, such as ${EXAMPLE}`);
  }
  const out: Partial<Record<Action, string[]>> = {};
  for (const [name, keys] of Object.entries(value)) {
    const where = `${path}: "keys.${name}"`;
    if (!isAction(name)) {
      const near = closestAction(name);
      throw new ConfigError(`${where} is not an action.${near ? ` Did you mean "${near}"?` : ""} See ${docsUrl("using/keys/#change-the-keys")}`);
    }
    const list = keyList(keys);
    if (!list) throw new ConfigError(`${where} must be a list of keys, such as ["ctrl+g"], or "none" for no key`);
    const scope = DEFAULT_BINDINGS[name].scope;
    const own: string[] = [];
    for (const text of list) {
      const checked = checkKey(text, scope);
      if ("problem" in checked) throw new ConfigError(`${where} has "${text}", which ${checked.problem}`);
      if (name === "leader" && checked.spec.leader) {
        throw new ConfigError(`${where} has "${text}": the leader key is one key, such as "ctrl+x", with no <leader> before it`);
      }
      const other = clashingAction({ ...out, [name]: own }, checked.spec, scope);
      if (other) throw new ConfigError(`${where} has "${text}", which "keys.${other}" has too`);
      own.push(text.toLowerCase());
    }
    out[name] = own;
  }
  // The omnibox reaches every action, so a key may not quietly take its last key.
  if (!("omnibox" in out)) {
    const [last, ...others] = DEFAULT_BINDINGS.omnibox.keys.map((key) => ({ key, taker: clashingAction(out, parseKey(key)!, "app") }));
    if (last?.taker && others.every((k) => k.taker)) {
      throw new ConfigError(
        `${path}: "keys.${last.taker}" has "${last.key}", which opens the omnibox. Give "keys.omnibox" another key too`,
      );
    }
  }
  return out;
}

/**
 * Puts the config's keys in use when they differ from `current`, the keys in use now.
 * Returns whether they did, for /reload to say "changed the keys".
 */
export function applyKeys(current: KeyOverrides, next: KeyOverrides): boolean {
  if (Bun.deepEquals(current, next)) return false;
  applyBindings(resolveBindings(next));
  return true;
}
