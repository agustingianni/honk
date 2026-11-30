import { nickColor, theme } from "../theme.ts";
import type { Completion } from "./completion.ts";
import { cellWidth, truncate } from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { highlightRuns } from "./Omnibox.tsx";

/** The most matches the list shows at once. More scroll with the selection. */
export const COMPLETION_ROWS = 8;

/** The color of a match's label, as the omnibox colors the same kind of row. */
function labelColor(match: Completion): string {
  return match.kind === "nick" ? nickColor(match.label) : theme.cyan;
}

/**
 * How many matches fit in `height` rows: the border takes 2, and the "3 of 20" counter
 * one more when the matches do not all fit. Never more than COMPLETION_ROWS, never
 * less than 1.
 */
export function rowsFor(count: number, height: number): number {
  const room = height - 2;
  const rows = Math.min(COMPLETION_ROWS, room);
  return Math.max(1, count > rows ? Math.min(rows, room - 1) : rows);
}

/**
 * The first match the list shows, so the selected one stays in view: the selection sits
 * in the middle of the window once the list scrolls.
 */
export function windowStart(selected: number, count: number, rows: number): number {
  if (count <= rows) return 0;
  return Math.min(Math.max(0, selected - Math.floor(rows / 2)), count - rows);
}

/**
 * The matches of a Tab completion, drawn just above the input line. The selected match
 * is the one in the input. The letters the typed word matched are highlighted:
 *
 *   ╭──────────╮
 *   │ > alice  │
 *   │   alan_  │
 *   │   kalle  │
 *   ╰──────────╯
 */
export function CompletionList({
  matches,
  selected,
  left,
  bottom,
  maxWidth,
  maxHeight,
}: {
  matches: readonly Completion[];
  selected: number;
  /** The column the list starts at, in the pane. Moved left when the list would not fit. */
  left: number;
  /** The rows between the list and the bottom of the pane. */
  bottom: number;
  /** The most columns the list may take, border included. */
  maxWidth: number;
  /** The most rows the list may take, border included. */
  maxHeight: number;
}) {
  const rows = rowsFor(matches.length, maxHeight);
  const start = windowStart(selected, matches.length, rows);
  const visible = matches.slice(start, start + rows);
  const counter = matches.length > rows ? `${selected + 1} of ${matches.length}` : "";
  // The border, the marker and a space on each side of the label.
  const chrome = 2 + 2 + 1;
  // All the matches, not only the ones in view, so the box keeps its width as it scrolls.
  const widest = Math.max(cellWidth(counter), ...matches.map((m) => cellWidth(m.label)));
  const width = Math.max(chrome + 1, Math.min(widest + chrome, maxWidth));
  const labelRoom = width - chrome;

  return (
    <box
      position="absolute"
      bottom={bottom}
      left={Math.max(0, Math.min(left, maxWidth - width))}
      width={width}
      zIndex={50}
      flexDirection="column"
      backgroundColor={theme.bgOverlay}
      border
      borderStyle="rounded"
      customBorderChars={glyphs.border}
      borderColor={theme.borderOverlay}
    >
      {visible.map((match, row) => {
        const isSel = start + row === selected;
        const label = truncate(match.label, labelRoom);
        const color = labelColor(match);
        return (
          <box key={match.line} height={1} backgroundColor={isSel ? theme.bgOverlaySel : theme.bgOverlay}>
            <text>
              <span fg={isSel ? theme.accent : theme.bgOverlay}>{isSel ? glyphs.selectedRow : " "}</span>
              <span> </span>
              {highlightRuns(label, label !== match.label, match.highlights).map((run, i) => (
                <span key={i} fg={run.hit ? theme.orange : color}>
                  {isSel || run.hit ? <strong>{run.text}</strong> : run.text}
                </span>
              ))}
            </text>
          </box>
        );
      })}
      {counter ? (
        <box height={1} paddingLeft={2}>
          <text fg={theme.fgMuted}>{counter}</text>
        </box>
      ) : null}
    </box>
  );
}
