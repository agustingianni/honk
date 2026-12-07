/**
 * Which graphics protocol the image preview asks OpenTUI for.
 *
 * Outside tmux, honk passes the config's value on, and "auto" lets OpenTUI ask the
 * terminal: Kitty graphics, then Sixel, then Unicode half blocks.
 *
 * Inside tmux, OpenTUI's "auto" always draws half blocks, because tmux answers in place
 * of the terminal. honk asks tmux about the outer terminal instead (as for
 * notifications, see notifyProtocol.ts), and names a protocol, which OpenTUI then wraps
 * for tmux passthrough. Without passthrough, the sequences would never reach the
 * terminal, so honk keeps half blocks.
 *
 *   imageProtocolFor("auto", { TMUX: "..." }, () => ({ termtype: "ghostty 1.2.3", passthrough: "on" })) -> "kitty"
 *   imageProtocolFor("auto", { TMUX: "..." }, () => ({ termtype: "ghostty 1.2.3", passthrough: "off" })) -> "blocks"
 */

import type { TmuxInfo } from "../notifyProtocol.ts";
import type { ImageProtocol } from "../types.ts";

/** Terminals with Kitty graphics, by the start of their XTVERSION answer. */
const KITTY_TERMINALS = ["kitty", "ghostty", "wezterm", "rio"];
/**
 * Terminals with Sixel, by the start of their XTVERSION answer. Not "xterm": XTerm has
 * Sixel off unless it was started with it, and xterm.js (VS Code) answers "xterm.js".
 * Both then get half blocks.
 */
const SIXEL_TERMINALS = ["foot", "contour", "mlterm", "konsole"];

export function imageProtocolFor(
  setting: ImageProtocol,
  env: Record<string, string | undefined>,
  readTmux: () => TmuxInfo | null,
): ImageProtocol {
  if (setting !== "auto" || !env.TMUX) return setting;
  const tmux = readTmux();
  if (!tmux || (tmux.passthrough !== "on" && tmux.passthrough !== "all")) return "blocks";
  const name = tmux.termtype.trim().toLowerCase();
  if (KITTY_TERMINALS.some((t) => name.startsWith(t))) return "kitty";
  if (SIXEL_TERMINALS.some((t) => name.startsWith(t))) return "sixel";
  return "blocks";
}
