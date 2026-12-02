/**
 * Shows what the terminal sends for each key you press, and what honk reads from it.
 * It starts the terminal the way honk does: with the kitty keyboard protocol when the
 * terminal has it. Ctrl+C quits and prints every key, ready to paste into an issue.
 *
 *   bun dev/keyprobe.ts
 *   KEYPROBE_SAVE=keys.txt bun dev/keyprobe.ts   (also saves them to keys.txt)
 *
 * One line per key, such as:
 *
 *   ctrl+shift+w  "\x1b[119;6u"  kitty  -> closeBuffer
 */
import { createCliRenderer, type KeyEvent, TextRenderable } from "@opentui/core";
import { ACTIONS, matches } from "../src/keys.ts";

const renderer = await createCliRenderer({ exitOnCtrlC: false, autoFocus: false, useMouse: false });
const text = new TextRenderable(renderer, { content: "" });
renderer.root.add(text);

const lines: string[] = [];

/** "ctrl+shift+w", from the modifiers opentui read. */
function keyText(key: KeyEvent): string {
  const mods = [
    key.ctrl && "ctrl",
    (key.meta || key.option) && "alt",
    key.super && "super",
    key.hyper && "hyper",
    key.shift && "shift",
  ].filter(Boolean);
  return [...mods, key.name || "?"].join("+");
}

/** The bytes as an escape string: "\x1b[119;6u". */
function bytes(raw: string): string {
  return JSON.stringify(raw).replace(/\\u001b/g, "\\x1b");
}

function details(key: KeyEvent): string {
  const extra = [
    key.source,
    key.baseCode !== undefined && `base layout key ${String.fromCodePoint(key.baseCode)}`,
    key.capsLock && "caps lock",
  ].filter(Boolean);
  const actions = ACTIONS.filter((a) => matches(key, a));
  return `${keyText(key).padEnd(18)} ${bytes(key.raw).padEnd(22)} ${extra.join(", ")}${actions.length ? `  -> ${actions.join(", ")}` : ""}`;
}

function header(): string[] {
  const caps = renderer.capabilities;
  const env = process.env;
  return [
    `terminal: ${env.TERM_PROGRAM ?? "?"} ${env.TERM_PROGRAM_VERSION ?? ""}, TERM=${env.TERM ?? "?"}${env.TMUX ? ", inside tmux" : ""}`,
    `kitty keyboard protocol: ${caps ? (caps.kitty_keyboard ? "on" : "off") : "not known yet"}`,
  ];
}

function draw(): void {
  const room = Math.max(renderer.height - 4, 1);
  text.content = [...header(), "Press keys. Ctrl+C quits and prints them all.", "", ...lines.slice(-room)].join("\n");
}

renderer.on("capabilities", draw);
renderer.keyInput.on("keypress", async (key: KeyEvent) => {
  if (key.ctrl && key.name === "c" && !key.shift && !key.meta) {
    renderer.destroy();
    // After the terminal leaves the alternate screen, or it would hide the text.
    await renderer.closed;
    const all = `${[...header(), ...lines].join("\n")}\n`;
    process.stdout.write(all);
    if (process.env.KEYPROBE_SAVE) await Bun.write(process.env.KEYPROBE_SAVE, all);
    process.exit(0);
  }
  key.preventDefault();
  lines.push(details(key));
  draw();
});
draw();
