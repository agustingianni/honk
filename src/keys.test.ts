import { afterEach, expect, test } from "bun:test";
import { docsPage } from "./docsPages.ts";
import { glyphs } from "./ui/glyphs.ts";
import {
  ACTIONS,
  leaderKeyName,
  type Action,
  checkKey,
  applyBindings,
  applyPlatform,
  type Binding,
  type Bindings,
  DEFAULT_BINDINGS,
  FIXED_KEYS,
  formatKey,
  keyName,
  keyOr,
  type KeyPress,
  matches,
  parseKey,
  PIN_ACTIONS,
  pinFor,
  pinRangeName,
  sameKey,
  scopesOverlap,
  switchBufferName,
} from "./keys.ts";
import { description, SLASH_COMMANDS } from "./irc/commands.ts";
import { optionKeyHint } from "./optionKeyHint.ts";
import { InputRenderable, parseKeypress } from "@opentui/core";
import { createTestRenderer } from "@opentui/core/testing";

afterEach(() => {
  applyBindings();
  applyPlatform("linux");
});

const press = (name: string, mods: Partial<KeyPress> = {}): KeyPress => ({
  name,
  ctrl: false,
  meta: false,
  shift: false,
  ...mods,
});


/** The defaults with `changes` applied, as a config override would. */
function withKeys(changes: Partial<Record<Action, string[]>>): Bindings {
  const out = { ...DEFAULT_BINDINGS } as Record<Action, (typeof DEFAULT_BINDINGS)[Action]>;
  for (const [action, keys] of Object.entries(changes) as [Action, string[]][]) {
    out[action] = { ...DEFAULT_BINDINGS[action], keys } as never;
  }
  return out;
}

test("parseKey takes a key apart and refuses what it cannot read", () => {
  expect(parseKey("ctrl+shift+up")).toEqual({ name: "up", ctrl: true, alt: false, shift: true });
  expect(parseKey("Alt+W")).toEqual({ name: "w", ctrl: false, alt: true, shift: false });
  expect(parseKey("escape")).toEqual({ name: "escape", ctrl: false, alt: false, shift: false });
  expect(parseKey("hyper+w")).toBeUndefined();
  expect(parseKey("alt+alt+w")).toBeUndefined();
  expect(parseKey("ctrl+")).toBeUndefined();
});

test("Alt arrives as meta or as option, and the modifiers must be exactly the key's", () => {
  expect(matches(press("w", { meta: true }), "closeBuffer")).toBe(true);
  expect(matches(press("w", { option: true }), "closeBuffer")).toBe(true);
  expect(matches(press("w", { ctrl: true }), "closeBuffer")).toBe(false);
  expect(matches(press("w", { ctrl: true, meta: true }), "closeBuffer")).toBe(false);
  // Shift+Alt+Up scrolls the chat (Shift+Up), and must not also switch the buffer.
  expect(matches(press("up", { meta: true, option: true, shift: true }), "previousBuffer")).toBe(false);
  expect(matches(press("up", { meta: true, option: true }), "previousBuffer")).toBe(true);
  expect(matches(press("w"), "closeBuffer")).toBe(false);
  expect(matches(press("o", { ctrl: true }), "omnibox")).toBe(true);
});

test("pinFor reads Alt+1 to Alt+9", () => {
  expect(pinFor(press("1", { meta: true }))).toBe(1);
  expect(pinFor(press("9", { option: true }))).toBe(9);
  expect(pinFor(press("0", { meta: true }))).toBeUndefined();
  expect(pinFor(press("1"))).toBeUndefined();
});

test("keys are named Alt, or Option on macOS, and Ctrl in a long or a short form", () => {
  expect(keyName("closeBuffer")).toBe("Alt+W");
  expect(keyName("search")).toBe("Ctrl+F");
  expect(keyName("search", "short")).toBe("^F");
  expect(formatKey(parseKey("ctrl+shift+f")!, "short")).toBe("Ctrl+Shift+F");
  expect(formatKey(parseKey("alt+pageup")!)).toBe("Alt+PageUp");
  applyPlatform("darwin");
  expect(formatKey(parseKey("alt+w")!)).toBe("Option+W");
  // On macOS a hint names the key after the leader: Option types characters there.
  expect(keyName("closeBuffer")).toBe("Ctrl+X W");
  expect(keyName("search")).toBe("Ctrl+F");
});

test("a key after the leader: Ctrl+X, then a plain key", () => {
  expect(parseKey("<leader>w")).toEqual({ name: "w", ctrl: false, alt: false, shift: false, leader: true });
  expect(parseKey("<Leader>Up")).toEqual({ name: "up", ctrl: false, alt: false, shift: false, leader: true });
  // Only right after the leader: a plain "1" is a character, and Ctrl+X 1 is pin 1.
  expect(pinFor(press("1"))).toBeUndefined();
  expect(pinFor(press("1"), true)).toBe(1);
  expect(matches(press("w"), "closeBuffer", true)).toBe(true);
  expect(matches(press("w", { meta: true }), "closeBuffer", true)).toBe(false);
  expect(matches(press("x", { ctrl: true }), "leader")).toBe(true);
  expect(leaderKeyName("closeBuffer")).toBe("Ctrl+X W");
  expect(leaderKeyName("closeBuffer", "short")).toBe("^X W");
  expect(pinRangeName(3, true)).toBe("1-3");
  expect(switchBufferName(true)).toBe(glyphs.upDown);
  expect(keyName("closeBuffer", "short", true)).toBe("W");
  expect(checkKey("<leader>w", "main")).toEqual({ spec: parseKey("<leader>w")! });
  // The input never gets a key after the leader, so the input's keys are fine there.
  expect(checkKey("<leader>ctrl+w", "main")).toEqual({ spec: parseKey("<leader>ctrl+w")! });
  expect(checkKey("<leader>esc", "main")).toEqual({ problem: "cancels the leader key" });
});

test("with no leader key, the keys after it are gone", () => {
  applyBindings(withKeys({ leader: [] }));
  expect(keyName("closeBuffer")).toBe("Alt+W");
  expect(leaderKeyName("closeBuffer")).toBeUndefined();
  expect(pinFor(press("1"), true)).toBeUndefined();
  expect(keyName("closeBuffer", "short", true)).toBeUndefined();
});

test("the pin and switch hints join their keys when they can", () => {
  expect(pinRangeName(1)).toBe("Alt+1");
  expect(pinRangeName(3)).toBe("Alt+1-3");
  expect(switchBufferName()).toMatch(/^Alt\+/);

  applyBindings(withKeys({ pin2: ["ctrl+2"] }));
  expect(pinRangeName(3)).toBeUndefined();
  expect(pinRangeName(1)).toBe("Alt+1");
  applyBindings(withKeys({ pin1: [] }));
  expect(pinRangeName(3)).toBeUndefined();

  applyBindings(withKeys({ nextBuffer: ["ctrl+down"] }));
  expect(switchBufferName()).toBe("Alt+Up ^Down");
  applyBindings(withKeys({ previousBuffer: [], nextBuffer: [] }));
  expect(switchBufferName()).toBeUndefined();
});

test("a changed binding changes both the key that works and its name", () => {
  applyBindings(withKeys({ closeBuffer: ["ctrl+g"] }));
  expect(matches(press("g", { ctrl: true }), "closeBuffer")).toBe(true);
  expect(matches(press("w", { meta: true }), "closeBuffer")).toBe(false);
  expect(keyName("closeBuffer")).toBe("Ctrl+G");
  applyBindings(withKeys({ closeBuffer: [] }));
  expect(keyName("closeBuffer")).toBeUndefined();
});

test("the Option character hint follows the bindings", () => {
  applyPlatform("darwin");
  expect(optionKeyHint("∑")).toContain("To close this buffer with Option+W");
  applyBindings(withKeys({ closeBuffer: ["ctrl+g"] }));
  expect(optionKeyHint("∑")).toBeUndefined();
});

test("every default key can be read", () => {
  for (const action of ACTIONS) {
    for (const key of DEFAULT_BINDINGS[action].keys) expect([action, parseKey(key)]).not.toEqual([action, undefined]);
  }
  for (const { key } of FIXED_KEYS) expect([key, parseKey(key)]).not.toEqual([key, undefined]);
});

test("no two actions that work at the same time share a key", () => {
  const all = ACTIONS.flatMap((action) =>
    DEFAULT_BINDINGS[action].keys.map((key) => ({ action, scope: DEFAULT_BINDINGS[action].scope, spec: parseKey(key)! })),
  );
  const clashes = all.flatMap((a, i) =>
    all
      .slice(i + 1)
      .filter((b) => scopesOverlap(a.scope, b.scope) && sameKey(a.spec, b.spec))
      .map((b) => `${a.action} and ${b.action}`),
  );
  expect(clashes).toEqual([]);
});

test("every default key is one honk would take from the config", () => {
  const refused = ACTIONS.flatMap((action) => {
    const { keys, scope } = DEFAULT_BINDINGS[action];
    return keys.flatMap((key) => {
      const checked = checkKey(key, scope);
      return "problem" in checked ? [`${action} uses ${key}, which ${checked.problem}`] : [];
    });
  });
  expect(refused).toEqual([]);
});

test("the config refuses every key opentui's input uses, but the two honk's actions take", async () => {
  const { renderer } = await createTestRenderer({ width: 20, height: 2 });
  const input = new InputRenderable(renderer, {});
  // A private field: if opentui renames it, this fails here, not quietly.
  const map = (input as unknown as { _keyBindingsMap: Map<string, string> })._keyBindingsMap;
  expect(map.size).toBeGreaterThan(20);
  const taken = new Set(["ctrl+f", "ctrl+b"]);
  const allowed = [...map.keys()].flatMap((id) => {
    const [name, ctrl, shift, meta, superKey] = id.split(":");
    if (superKey === "1") return [];
    const text = [ctrl === "1" && "ctrl", meta === "1" && "alt", shift === "1" && "shift", name].filter(Boolean).join("+");
    return taken.has(text) || "problem" in checkKey(text, "main") ? [] : [text];
  });
  expect(allowed).toEqual([]);
  renderer.destroy();
});

test("the Keys page names every default key", () => {
  const readme = docsPage("using/keys");
  const pins = new Set<string>(PIN_ACTIONS);
  // An action with no default key, such as preview, is named by its slash command.
  const missing = ACTIONS.filter((action) => {
    const name = keyName(action) ?? (DEFAULT_BINDINGS[action] as Binding).command;
    return !pins.has(action) && (name === undefined || !readme.includes(name));
  });
  expect(missing).toEqual([]);
  expect(readme).toContain(`${keyName("pin1")} to ${keyName("pin9")}`);
});

test("keyOr names the slash command when the key is unbound", () => {
  expect(keyOr("search")).toBe("Ctrl+F");
  expect(keyOr("search", "short")).toBe("^F");
  applyBindings(withKeys({ search: [] }));
  expect(keyOr("search")).toBe("/search");
});

test("/help names the key of a command while it has one", () => {
  const close = SLASH_COMMANDS.find((c) => c.name === "close")!;
  expect(description(close)).toBe("Close a channel or DM. Also Alt+W. In *status, close the server, and forget one you added");
  applyBindings(withKeys({ closeBuffer: [] }));
  expect(description(close)).toBe("Close a channel or DM. In *status, close the server, and forget one you added");
});

test("with caps lock, Alt+W arrives as \"W\" with Shift, so it is not \"alt+w\", as in @opentui/keymap", () => {
  expect(matches(parseKeypress("\x1bW")!, "closeBuffer")).toBe(false);
  expect(matches(parseKeypress("\x1bw")!, "closeBuffer")).toBe(true);
});

test("the Keys page lists every action name for the config", () => {
  const page = docsPage("using/keys");
  const start = page.search(/^## Change the keys$/m);
  expect(start).toBeGreaterThan(-1);
  const table = page.slice(start);
  const pins = new Set<string>(PIN_ACTIONS);
  const missing = ACTIONS.filter((action) => !pins.has(action) && !table.includes(`| \`${action}\` |`));
  expect(missing).toEqual([]);
  expect(table).toContain("| `pin1` to `pin9` |");
});
