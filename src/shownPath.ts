import { homedir } from "node:os";

/**
 * A path with the home folder as "~", as lines in honk show it.
 *
 *   shownPath("/home/goose/.config/honk/config.json", "/home/goose") -> "~/.config/honk/config.json"
 */
export function shownPath(path: string, home = homedir()): string {
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}
