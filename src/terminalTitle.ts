import { writeSync } from "node:fs";
import type { CliRenderer } from "@opentui/core";
import type { IrcManager } from "./irc/manager.ts";
import { plainLine } from "./safeText.ts";
import type { StoreSnapshot } from "./types.ts";
import { bufferDisplayName } from "./ui/display.ts";

/**
 * The terminal title for `snapshot`: the buffer on screen, after the number of
 * buffers with a mention or a DM you have not read (hasMention). The count comes
 * first, so a narrow tab still shows it. It counts the buffer on screen too: a mention
 * there waits until you read it, as when you are in another window. A server's
 * *status shows the server's name, and a DM its "@", as in the sidebar.
 *
 *   #rust on screen, nothing waiting            -> "#rust - honk"
 *   #rust on screen, mentions in two buffers    -> "(2) #rust - honk"
 *   *status of Libera.Chat                       -> "Libera.Chat - honk"
 *   the welcome screen                           -> "honk"
 *
 * Names come from the network, so they go through plainLine: OpenTUI refuses a title
 * with any control character in it (it throws, and writes nothing).
 */
export function terminalTitle(snapshot: StoreSnapshot): string {
  const { active, servers } = snapshot;
  const server = active ? servers.find((s) => s.id === active.serverId) : undefined;
  const buf = active && server?.buffers[active.buffer];
  const shown = !server || !buf ? "" : buf.kind === "status" ? server.name : bufferDisplayName(buf);
  const name = plainLine(shown).trim();
  const waiting = waitingBuffers(snapshot).length;
  const title = name ? `${name} - honk` : "honk";
  return waiting > 0 ? `(${waiting}) ${title}` : title;
}

/**
 * The names of the buffers with a mention or a DM you have not read (hasMention), on
 * every server, as the sidebar shows them: "#honk", "@alice", and a server's *status
 * by the server's name. A name that waits on two servers gets the server's name too.
 * The buffer on screen counts. The terminal title counts them, and the program status
 * lists them.
 *
 *   #honk on Libera, #honk on OFTC, @alice on OFTC -> ["#honk (Libera)", "#honk (OFTC)", "@alice"]
 */
export function waitingBuffers(snapshot: StoreSnapshot): string[] {
  const waiting: { name: string; server: string }[] = [];
  for (const s of snapshot.servers) {
    for (const key in s.buffers) {
      const buf = s.buffers[key]!;
      if (buf.hasMention) waiting.push({ name: buf.kind === "status" ? s.name : bufferDisplayName(buf), server: s.name });
    }
  }
  const servers = new Map<string, Set<string>>();
  for (const w of waiting) servers.set(w.name, (servers.get(w.name) ?? new Set()).add(w.server));
  return waiting.map((w) => (servers.get(w.name)!.size > 1 ? `${w.name} (${w.server})` : w.name));
}

/**
 * Whether `text` has the shape terminalTitle gives, with no control character. The
 * terminal fuzz harness (dev/terminalFuzz.ts) uses it to tell honk's own title from
 * hostile text that set one.
 *
 *   isTerminalTitle("(2) #rust - honk") -> true    isTerminalTitle("ZQX") -> false
 */
export function isTerminalTitle(text: string): boolean {
  return /^(?:\(\d+\) )?(?:[^\p{Cc}\p{Bidi_Control}]+ - )?honk$/u.test(text);
}

/** The xterm title stack: kitty, Ghostty, WezTerm, iTerm2 and xterm keep one; others ignore it. */
const PUSH_TITLE = "\x1b[22;0t";
const POP_TITLE = "\x1b[23;0t";

/**
 * Sets up the terminal title for the life of `renderer`. With `show`, the title follows
 * terminalTitle, written only when its text changes, until the renderer is destroyed.
 *
 * Whether or not it shows, the title you had comes back when honk quits. OpenTUI
 * clears the title as its renderer closes and does not restore it, so honk pushes the
 * title on the stack here and pops it as the process exits. honk exits only once the
 * renderer has closed (see the "destroy" listener in index.tsx), so the pop comes after
 * the clear. A crash also pops it. The writes are synchronous: the process is ending.
 */
export function startTerminalTitle(
  renderer: Pick<CliRenderer, "on" | "setTerminalTitle">,
  manager: Pick<IrcManager, "getSnapshot" | "subscribe">,
  show: boolean,
): void {
  writeSync(1, PUSH_TITLE);
  // The terminal may be gone (a closed window, a dropped SSH session).
  process.on("exit", () => {
    try {
      writeSync(1, POP_TITLE);
    } catch {}
  });
  if (!show) return;
  let shownTitle = "";
  const update = () => {
    const title = terminalTitle(manager.getSnapshot());
    if (title === shownTitle) return;
    shownTitle = title;
    // terminalTitle takes out what OpenTUI refuses, but a throw here would also stop
    // the manager's other listeners.
    try {
      renderer.setTerminalTitle(title);
    } catch {}
  };
  update();
  // Lines still arrive while the renderer closes, after OpenTUI cleared the title.
  renderer.on("destroy", manager.subscribe(update));
}
