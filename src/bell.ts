import { writeSync } from "node:fs";
import type { CliRenderer } from "@opentui/core";
import type { IrcManager } from "./irc/manager.ts";
import { systemClock, type Clock } from "./clock.ts";
import { Notifier } from "./notify.ts";

/** The BEL control character. Terminals turn it into a tab marker, a Dock bounce, or a sound. */
const BEL = "\x07";

/**
 * Rings the terminal bell for a mention or a DM you did not see, with "bell": true.
 * The terminal decides what a bell does: Ghostty bounces the Dock icon and puts a
 * bell in front of the title, kitty can mark the tab (bell_on_tab), tmux sets the
 * window's "!" flag, and Windows Terminal plays a sound unless bellStyle says
 * otherwise. So it is off by default.
 *
 * It rings for the same mentions as a desktop notification (see src/notify.ts): not
 * for a line you saw come in, at most once per buffer in NOTIFY_COOLDOWN_MS, and
 * once for all the mentions you missed while the connection was down.
 *
 * OpenTUI has no bell, so honk writes the byte itself. A frame can reach the terminal
 * in several writes (a large image, for one), and a BEL inside an OSC or APC sequence
 * would end it early. So the bell waits until OpenTUI has written everything
 * (renderer.idle), and several mentions in that time ring once. That one bell counts
 * for each of their buffers, so it starts each one's cooldown. In a flood of lines
 * OpenTUI is rarely idle, and the bell can come late: better late than a BEL that
 * breaks an escape sequence on screen.
 *
 * `enabled` is read at each mention, so /reload can turn the bell on and off.
 */
export function startBell(
  renderer: Pick<CliRenderer, "idle" | "isDestroyed">,
  manager: Pick<IrcManager, "onMention" | "onMissedMentions">,
  writeBell: () => void = () => writeSync(1, BEL),
  clock: Clock = systemClock,
  enabled: () => boolean = () => true,
): void {
  let waiting = false;
  const ring = () => {
    if (!enabled()) return false;
    if (!waiting) {
      waiting = true;
      renderer
        .idle()
        .then(() => {
          if (!renderer.isDestroyed) writeBell();
        })
        // The terminal may be gone (a closed window, a dropped SSH session).
        .catch(() => {})
        .finally(() => {
          waiting = false;
        });
    }
    return true;
  };
  const bell = new Notifier(ring, clock);
  manager.onMention((event) => bell.notify(event));
  manager.onMissedMentions((events) => bell.notifyMissed(events));
}
