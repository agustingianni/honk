import { useMemo } from "react";
import { nickColor, theme } from "../theme.ts";
import type { Completion } from "./completion.ts";
import { cellWidth, truncate } from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { MatchLabel, windowStart } from "./matchList.tsx";

/** The most matches the list shows at once. More scroll with the selection. */
export const COMPLETION_ROWS = 8;

/** Nicks in their own color, as in the chat. Commands and channels in cyan. */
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
 * The matches of a Tab completion, drawn just above the input line. The selected match
 * is the one Enter puts in. The letters the typed word matched are highlighted:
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
  note,
}: {
  matches: readonly Completion[];
  selected: number;
  /** A muted line under the matches, such as "loading channels... 1,834". */
  note?: string;
  /** The column the list starts at, in the pane. Moved left when the list would not fit. */
  left: number;
  /** The rows between the list and the bottom of the pane. */
  bottom: number;
  /** The most columns the list may take, border included. */
  maxWidth: number;
  /** The most rows the list may take, border included. */
  maxHeight: number;
}) {
  // All the matches, not only the ones in view, so the box keeps its width as it
  // scrolls. Measured once: the matches stay the same while you move in the list.
  // A detail (a user count) sits 2 cells right of the label.
  const widestLabel = useMemo(
    () => Math.max(0, ...matches.map((m) => cellWidth(m.label) + (m.detail ? 2 + cellWidth(m.detail) : 0))),
    [matches],
  );
  const rows = rowsFor(matches.length, maxHeight - (note ? 1 : 0));
  const start = windowStart(selected, matches.length, rows);
  const visible = matches.slice(start, start + rows);
  const counter = matches.length > rows ? `${selected + 1} of ${matches.length}` : "";
  // The border, the marker and a space on each side of the label.
  const chrome = 2 + 2 + 1;
  const widest = Math.max(cellWidth(counter), note ? cellWidth(note) : 0, widestLabel);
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
        // The label keeps its room first: the detail shows only when it fits beside it.
        const label = truncate(match.label, labelRoom);
        const detailRoom = labelRoom - cellWidth(label) - 2;
        const detail = match.detail && cellWidth(match.detail) <= detailRoom ? match.detail : undefined;
        return (
          <box
            key={match.line}
            height={1}
            paddingRight={1}
            flexDirection="row"
            justifyContent="space-between"
            backgroundColor={isSel ? theme.bgOverlaySel : theme.bgOverlay}
          >
            <text>
              <MatchLabel
                label={label}
                full={match.label}
                highlights={match.highlights}
                color={labelColor(match)}
                selected={isSel}
              />
            </text>
            {detail ? <text fg={theme.fgMuted}>{detail}</text> : null}
          </box>
        );
      })}
      {counter ? (
        <box height={1} paddingLeft={2}>
          <text fg={theme.fgMuted}>{counter}</text>
        </box>
      ) : null}
      {note ? (
        <box height={1} paddingLeft={2}>
          <text fg={theme.fgMuted}>{truncate(note, labelRoom)}</text>
        </box>
      ) : null}
    </box>
  );
}
