import { withoutControls } from "./safeText.ts";
import type { StoreSnapshot } from "./types.ts";

// When honk quits, the terminal gets back the title it had: index.tsx pushes it on
// the xterm title stack before the renderer starts and pops it after the renderer
// has closed (see titleStack). OpenTUI clears the title as it closes, whether or not
// honk set one, so without the pop the tab is left with no title. kitty, Ghostty,
// WezTerm, iTerm2 and xterm keep the stack; a terminal without one ignores it.

/**
 * The terminal title for `snapshot`: the buffer on screen, after the number of
 * buffers with a mention waiting, the ones whose badge marks a mention. The count comes
 * first, so a narrow tab still shows it. It counts the buffer on screen too: a mention
 * there keeps its badge until you read it, as when you are in another window. A
 * server's *status shows the server's name.
 *
 *   #rust on screen, nothing waiting            -> "#rust - honk"
 *   #rust on screen, mentions in two buffers    -> "(2) #rust - honk"
 *   *status of Libera.Chat                       -> "Libera.Chat - honk"
 *   the welcome screen                           -> "honk"
 *
 * Names come from the network, so escape sequences and control characters are taken
 * out, and tabs and line breaks become spaces. OpenTUI refuses a title with any
 * control character in it: it throws, and writes nothing.
 */
export function terminalTitle(snapshot: StoreSnapshot): string {
  const { active } = snapshot;
  let waiting = 0;
  let shown: string | undefined;
  for (const server of snapshot.servers) {
    for (const [key, buf] of Object.entries(server.buffers)) {
      const onScreen = active?.serverId === server.id && active.buffer === key;
      if (onScreen) shown = buf.kind === "status" ? server.name : buf.name;
      if (buf.hasMention) waiting += 1;
    }
  }
  const name = shown === undefined ? "" : withoutControls(shown).replace(/[\t\n]+/g, " ").trim();
  const title = name ? `${name} - honk` : "honk";
  return waiting > 0 ? `(${waiting}) ${title}` : title;
}
