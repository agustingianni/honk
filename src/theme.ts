import { createContext, useContext } from "react";
import { nameKey } from "./irc/protocol/casemapping.ts";
import { builtinThemes, DEFAULT_THEME_ID, type Theme } from "./themes/index.ts";
import { colorDistance } from "./themes/scheme.ts";

// The colors in use. Components read this object directly. applyTheme copies
// another theme's colors into it, so the object itself never changes, and a
// re-render shows the new colors.
export const theme: Theme = {
  ...builtinThemes().find((t) => t.id === DEFAULT_THEME_ID)!.theme,
};

/** Goes up by one each time applyTheme runs, for caches of theme colors outside React. */
export let themeGeneration = 0;

export function applyTheme(next: Theme): void {
  Object.assign(theme, next);
  themeGeneration++;
}

/**
 * Goes up by one each time App applies a theme, or when the renderer starts to
 * measure text cells another way (see `setWidthMethod`). A component that skips
 * re-renders (memo) or caches colors (useMemo) reads it, so it renders again
 * with the new colors and cuts its text again. Other components re-render with
 * App anyway.
 */
export const ThemeVersion = createContext(0);

export function useThemeVersion(): number {
  return useContext(ThemeVersion);
}

export function nickColor(nick: string): string {
  return theme.nickPalette[nickIndex(nick)]!;
}

/**
 * Two palette colors closer than this look alike: two teals such as #4fd6be and #73daca
 * (0.034 apart). Orange and yellow (#e0af68 and #ffc777, 0.08) still tell apart. See
 * colorDistance.
 */
export const LOOK_ALIKE = 0.09;

/**
 * The colors of the servers' names in the sidebar, in its order. Each starts from the
 * color of its name as a nick. If that color is taken by a server above, or looks like
 * one that is, it moves on to the next one in the palette that looks different from all
 * of them. So the servers differ while the palette has enough different colors:
 *
 *   serverColors(["libera.chat", "OFTC", "work"])  -> #e0af68, #4fd6be, #b4f9f8
 *   ("work" is #73daca as a nick, a teal like OFTC's: it takes the next, a pale cyan)
 *
 * Once none looks different, a server takes a color no server has, then its own.
 */
export function serverColors(names: readonly string[]): string[] {
  const palette = theme.nickPalette;
  const used: string[] = [];
  return names.map((name) => {
    const start = nickIndex(name);
    // The palette from this name's own color on, around the end.
    const order = [...palette.slice(start), ...palette.slice(0, start)];
    const color =
      order.find((c) => used.every((u) => colorDistance(c, u) >= LOOK_ALIKE)) ??
      order.find((c) => !used.includes(c)) ??
      order[0]!;
    used.push(color);
    return color;
  });
}

/** Where `nick` falls in the nick palette. */
function nickIndex(nick: string): number {
  let hash = 2166136261;
  // Folded with rfc1459 and then lowercased, whatever the server's casemapping, so one
  // nick spelled two ways ("Alice^", "alice~", "Ärger", "ärger") keeps one color. This
  // folds more than some servers do, and two different nicks sharing a color is harmless.
  const lower = nameKey(nick, "rfc1459").toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    hash ^= lower.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % theme.nickPalette.length;
}

export function prefixColor(prefix: string): string {
  switch (prefix) {
    case "~":
    case "&":
      return theme.red;
    case "@":
      return theme.yellow;
    case "%":
      return theme.orange;
    case "+":
      return theme.green;
    default:
      return theme.fgMuted;
  }
}
