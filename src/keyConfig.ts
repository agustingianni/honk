// The "keys" of the config file: which keys run honk's actions.
//
//   "keys": { "nextBuffer": ["alt+down", "ctrl+g"], "closeBuffer": "none", "pin1": "alt+&" }
//
// An action left out keeps its default keys. [], "none" or false leave it with no
// key. A string is a list too: "alt+down,ctrl+g". This is the syntax of opencode's
// key config (@opentui/keymap), so a config would still work if honk moved to it.
// keys.ts holds the actions and their defaults.

// A cycle with config.ts, which is fine: ConfigError is only used when a check fails.
import { ConfigError } from "./config.ts";
import {
  type Action,
  DEFAULT_BINDINGS,
  fixedReason,
  isAction,
  type KeyOverrides,
  keyProblem,
  type KeySpec,
  parseKey,
  sameKey,
  scopesOverlap,
} from "./keys.ts";

const EXAMPLE = '{"closeBuffer": ["ctrl+x"]}';

/**
 * The keys a config value names, or undefined when it is not a key list.
 *
 *   keyList("alt+down,ctrl+g") -> ["alt+down", "ctrl+g"]
 *   keyList("alt+,")           -> ["alt+,"]   (a comma right after "+" is the comma key)
 *   keyList("none")            -> []
 */
function keyList(value: unknown): string[] | undefined {
  if (value === false || value === "none") return [];
  const items: unknown[] = Array.isArray(value) ? value : [value];
  if (!items.every((k) => typeof k === "string")) return undefined;
  return (items as string[]).flatMap((k) => k.split(/(?<!\+),/)).map((k) => k.trim()).filter((k) => k !== "");
}

/** The action whose name is closest to `name`, for "Did you mean", or undefined. */
function closestAction(name: string): Action | undefined {
  let best: { action: Action; distance: number } | undefined;
  for (const action of Object.keys(DEFAULT_BINDINGS) as Action[]) {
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
  const seen: { action: Action; key: string; spec: KeySpec }[] = [];
  for (const [name, keys] of Object.entries(value)) {
    const where = `${path}: "keys.${name}"`;
    if (!isAction(name)) {
      const near = closestAction(name);
      throw new ConfigError(`${where} is not an action.${near ? ` Did you mean "${near}"?` : ""} See "Keys" in the README`);
    }
    const list = keyList(keys);
    if (!list) throw new ConfigError(`${where} must be a list of keys, such as ["ctrl+x"], or "none" for no key`);
    const scope = DEFAULT_BINDINGS[name].scope;
    out[name] = [];
    for (const text of list) {
      const key = text.toLowerCase();
      if (/(^|\+)(super|cmd|command|hyper)\+/.test(key)) {
        throw new ConfigError(`${where} has "${text}": honk can't see Super, Cmd or Hyper yet. It needs the kitty keyboard protocol, which honk does not turn on`);
      }
      const spec = parseKey(key);
      if (!spec) throw new ConfigError(`${where} has "${text}", which is not a key. Write keys such as "alt+w" or "ctrl+shift+up"`);
      const problem = keyProblem(spec);
      if (problem) throw new ConfigError(`${where} has "${text}", which ${problem}`);
      const fixed = fixedReason(spec, scope);
      if (fixed) throw new ConfigError(`${where} has "${text}", which ${fixed}`);
      const other = seen.find((s) => sameKey(s.spec, spec) && scopesOverlap(DEFAULT_BINDINGS[s.action].scope, scope));
      if (other) throw new ConfigError(`${where} has "${text}", which "keys.${other.action}" has too`);
      seen.push({ action: name, key, spec });
      out[name].push(key);
    }
  }
  return out;
}
