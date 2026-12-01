import type { InputRenderable } from "@opentui/core";
import { memo, useEffect, useReducer } from "react";
import { type CommandHint, commandHint } from "../irc/commands.ts";
import { theme } from "../theme.ts";
import { cellWidth, truncate } from "./display.ts";

/** Fewer cells than this left on the input line: no hint, rather than "[n...". */
const MIN_ROOM = 4;

/** Between the arguments, what the command does, and the example. */
const GAP = "  ";

/**
 * The parts of `hint` that fit in `room` cells, in order: the arguments, cut when they
 * must be, then what the command does ("- Join channels") and the example ("e.g.
 * /join #rust"), each only when it fits whole, with the gap before it.
 */
export function fitCommandHint(hint: CommandHint, room: number): { args: string; extras: string[] } {
  const args = truncate(hint.args, room);
  let used = cellWidth(args);
  const extras: string[] = [];
  for (const part of [`- ${hint.does}`, ...(hint.example ? [`e.g. ${hint.example}`] : [])]) {
    const shown = used > 0 ? `${GAP}${part}` : part;
    if (used + cellWidth(shown) > room) break;
    extras.push(shown);
    used += cellWidth(shown);
  }
  return { args, extras };
}

/**
 * The command hint: dimmed text right after what you typed on the input line, like a
 * shell's suggestion. `left` and `top` place the input's first cell.
 *
 *   ❯ /join   <#channel>[,#more] [key]  - Join channels  e.g. /join #rust
 *
 * It sits at the end of the text, one cell further when a word is being typed. Nothing
 * when the cursor is not at the end, or the text has filled the input: it scrolls early
 * to keep a margin, so the end of the text is wherever the cursor is on screen. It
 * follows the cursor itself, so moving it re-renders only the hint, not the pane.
 */
export const InputHint = memo(function InputHint({
  input,
  line,
  left,
  top,
}: {
  input: InputRenderable | null;
  line: string;
  left: number;
  top: number;
}) {
  const [, cursorMoved] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!input) return;
    // Only a command line has a hint to move or hide.
    const onMove = () => {
      if (input.plainText.startsWith("/")) cursorMoved();
    };
    input.onCursorChange = onMove;
    return () => {
      if (input.onCursorChange === onMove) input.onCursorChange = undefined;
    };
  }, [input]);

  const hint = commandHint(line);
  if (!hint || !input) return null;
  // At the end by the input's own count, so a wide character can't make two counts disagree.
  if (input.editBuffer.cellOffsetToStringIndex(input.cursorOffset) < input.plainText.length) return null;
  const start = input.visualCursor.visualCol + (/\s$/.test(line) ? 0 : 1);
  const room = input.width - start;
  if (room < MIN_ROOM) return null;
  const { args, extras } = fitCommandHint(hint, room);
  return (
    <box position="absolute" top={top} left={left + start} height={1} zIndex={10}>
      <text>
        <span fg={theme.fgDim}>{args}</span>
        {extras.map((part, i) => (
          <span key={i} fg={theme.fgMuted}>
            {part}
          </span>
        ))}
      </text>
    </box>
  );
});
