import { writeSync } from "node:fs";
import type { CliRenderer, ProgramStatus } from "@opentui/core";
import type { IrcManager } from "./irc/manager.ts";
import type { StoreSnapshot } from "./types.ts";
import { truncate, waitingBuffers } from "./ui/display.ts";

/** At most this many buffer names in the message, then "and N more". */
const MAX_NAMES = 5;
/** A name wider than this many cells is cut, so the message stays one short line. */
const MAX_NAME = 64;

/**
 * The OSC 7501 program status for `snapshot`: "blocked" while a buffer has a mention
 * or a DM you have not read (the buffers the terminal title counts), with their names
 * in the message, and "clear" when none waits.
 *
 *   nothing waiting                 -> { state: "clear" }
 *   a mention in #honk, a DM        -> { state: "blocked", app: "honk", message: "waiting in #honk, @alice" }
 *
 * The spec says "blocked" lasts until honk reports again or exits, which is what an
 * unread mention does. It has no kind: a mention may not ask you anything.
 * Rex keeps it, and marks the tab when its program status tab indicators are on in
 * its Settings (superlogical.com/rex/docs/build/program-status).
 * Terminals without OSC 7501 ignore it.
 *
 * waitingBuffers takes control characters out of the names: OpenTUI refuses a message
 * with one in it.
 */
export function programStatus(snapshot: StoreSnapshot): ProgramStatus {
  const names = waitingBuffers(snapshot);
  if (names.length === 0) return { state: "clear" };
  const shown = names.slice(0, MAX_NAMES).map((name) => truncate(name, MAX_NAME));
  const more = names.length > MAX_NAMES ? ` and ${names.length - MAX_NAMES} more` : "";
  return { state: "blocked", app: "honk", message: `waiting in ${shown.join(", ")}${more}` };
}

/** Removes every record honk set: written as honk exits, after OpenTUI has closed. */
const CLEAR = "\x1b]7501;state=clear\x1b\\";

/**
 * Keeps the terminal's program status in step with programStatus for the life of
 * `renderer`, written only when it changes.
 *
 * The spec has the terminal drop a "blocked" record when honk exits, but a terminal
 * learns that only from the shell's next prompt (OSC 133), which not every shell
 * sends. So honk clears its record itself as the process exits, as the terminal
 * title does in startTerminalTitle. The write is synchronous: the process is ending.
 */
export function startProgramStatus(
  renderer: Pick<CliRenderer, "on" | "setProgramStatus">,
  manager: Pick<IrcManager, "getSnapshot" | "subscribe">,
): void {
  // The message shown, "" for none. The message decides the rest of the status.
  // Nothing waiting at start needs no write: the terminal has no record of honk's yet.
  let shown = "";
  const update = () => {
    const status = programStatus(manager.getSnapshot());
    const key = status.state === "clear" ? "" : (status.message ?? "");
    if (key === shown) return;
    // programStatus takes out what OpenTUI refuses, but a throw here would also stop
    // the manager's other listeners. OpenTUI returns false when it could not write
    // now (its output is full, or the renderer is closing): the next change tries again.
    try {
      if (renderer.setProgramStatus(status)) shown = key;
    } catch {}
  };
  update();
  renderer.on("destroy", manager.subscribe(update));
  process.on("exit", () => {
    // The terminal may be gone (a closed window, a dropped SSH session).
    try {
      if (shown) writeSync(1, CLEAR);
    } catch {}
  });
}
