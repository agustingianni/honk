import {
  createClipboard,
  createHostClipboard,
  createRendererClipboardAdapter,
  type ClipboardService,
  type RendererClipboardBoundary,
} from "@opentui/core";
import { withoutBidiControls } from "./bidi.ts";

/**
 * C0 controls but tab and newline, and DEL. Some lines are drawn from raw text, such
 * as a quit reason, and OpenTUI draws these as nothing, but a copy would keep them:
 * an ESC in a paste can end a shell's bracketed paste early.
 */
const C0_AND_DEL = /[\x00-\x08\x0b-\x1f\x7f]/g;

/**
 * `text` as it may leave honk for the clipboard: without control characters (but tabs
 * and newlines) and without bidi controls. The text comes from other people.
 */
export function clipboardText(text: string): string {
  return withoutBidiControls(text.replace(C0_AND_DEL, ""));
}

/**
 * How a copy went:
 * - "copied": the system clipboard has the text.
 * - "sent": only the terminal got it (OSC 52), as over SSH. The terminal may
 *   still ignore it: iTerm2 does by default, and so does tmux without
 *   `allow-passthrough` (OpenTUI wraps OSC 52 for tmux). There is no answer
 *   to tell.
 * - "failed": neither one.
 */
export type CopyResult = "copied" | "sent" | "failed";

export type CopyText = (text: string) => Promise<CopyResult>;

/**
 * Copies text to the system clipboard and to the terminal (OSC 52) together.
 * OSC 52 alone fails in tmux without `allow-passthrough`, in Zellij, and in
 * terminals that block it. OpenTUI talks to the system clipboard itself
 * (macOS, Wayland, X11, Windows), and skips it over SSH, where it would fill
 * the clipboard of the wrong machine.
 *
 * The clipboard starts on the first copy, and then stays for the life of the
 * program: on Linux, honk owns the clipboard and other programs ask it for the
 * text when they paste.
 */
export function createCopyText(renderer: RendererClipboardBoundary): CopyText {
  let clipboard: ClipboardService | undefined;
  return async (text) => {
    // OpenTUI rejects NUL and empty text; the system clipboard cannot hold NUL.
    const clean = clipboardText(text);
    if (!clean) return "failed";
    try {
      clipboard ??= createClipboard({
        host: createHostClipboard(),
        terminal: createRendererClipboardAdapter(renderer),
      });
      const result = await clipboard.writeText(clean, {
        destination: "all-available",
        selection: "clipboard",
      });
      if (result.host.status === "written") return "copied";
      if (result.terminal.status === "attempted") return "sent";
      return "failed";
    } catch {
      return "failed";
    }
  };
}
