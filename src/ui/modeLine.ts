/**
 * A mode change in the chat, in colors. Who set it and the nicks that get or lose a
 * rank are in their nick colors. A mode that gives a rank is in the color of its prefix
 * in the user list: "+o" yellow like "@", "+v" green like "+". The rest, such as
 * "+b *!*@spam" or "+m", keeps the line's color.
 *
 *   alice sets +ov bob carol   ->  alice (nick) sets +o (yellow) v (green) bob carol (nicks)
 */
import { parseModes, parsePrefix } from "../irc/protocol/channels.ts";
import { nickColor, prefixColor } from "../theme.ts";
import type { ModeSyntax } from "../types.ts";
import type { FormattedSegment } from "./format.tsx";

/** What a server that sends no PREFIX or CHANMODES means. */
export const DEFAULT_MODE_SYNTAX: ModeSyntax = { prefix: "(ov)@+", chanmodes: "beI,k,l,imnpst" };

/** "`by` sets `args`" as segments. A segment with no `fg` takes the line's color. */
export function modeSegments(by: string, args: readonly string[], syntax = DEFAULT_MODE_SYNTAX): FormattedSegment[] {
  const { modes, symbols } = parsePrefix(syntax.prefix);
  const out: FormattedSegment[] = [{ text: by, fg: nickColor(by) }, { text: " sets " }];
  for (const ch of args[0] ?? "") {
    const symbol = symbols[modes.indexOf(ch)];
    out.push(symbol ? { text: ch, fg: prefixColor(symbol) } : { text: ch });
  }
  // The arguments in order, each with the mode it belongs to.
  const withArg = parseModes(args, syntax.chanmodes, modes).filter((c) => c.arg !== undefined);
  args.slice(1).forEach((arg, i) => {
    const mode = withArg[i]?.mode;
    out.push({ text: " " }, mode && modes.includes(mode) ? { text: arg, fg: nickColor(arg) } : { text: arg });
  });
  return out;
}
