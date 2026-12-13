/**
 * The question before a big paste goes out (#178), over the chat. It says where the
 * paste goes and who sees it, and shows its first lines, so a wrong clipboard shows:
 *
 *   Paste 20 lines to #honk?
 *   It goes out as 2 messages. Everyone in #honk will see it.
 *
 *   fn main() {
 *       let names = ["goose", "duck", "swan"];
 *   ... and 18 more lines
 *
 *                                     Enter Send 20 lines   Esc Cancel
 *
 * ChatPane keeps the waiting paste and handles Enter and Esc. "Send" and "Cancel" also
 * take a click, for people without those keys, such as on a phone: a phone keyboard
 * has no Esc.
 */

import { useCallback, useState } from "react";
import { theme } from "../theme.ts";
import type { BufferKind } from "../types.ts";
import { borderProps, cellWidth, truncate, useBarRows } from "./display.ts";
import { Clickable, LEFT_BUTTON, useGuardedClick } from "./Clickable.tsx";

/** The most lines of a paste the dialog shows. */
const PREVIEW_LINES = 6;

export function PasteDialog({ lines, messages, target, kind, width, onSend, onCancel }: {
  lines: readonly string[];
  /** How many messages the paste goes out as. */
  messages: number;
  /** The buffer's name: "#honk", "alice", or "=bob" for a DCC chat. */
  target: string;
  kind: BufferKind;
  /** The chat pane's width. */
  width: number;
  /** A click on "Send", as Enter. */
  onSend: () => void;
  /** A click on "Cancel", as Esc. */
  onCancel: () => void;
}) {
  const bar = useBarRows();
  const guarded = useGuardedClick();
  // The rows the layout gives the preview: fewer than its lines on a short pane.
  const [previewRows, setPreviewRows] = useState<number | null>(null);
  const measure = useCallback(function (this: { height: number }) {
    setPreviewRows(this.height);
  }, []);
  // width - 4, from 24 to 72 cells, and never wider than the pane.
  const boxWidth = Math.min(width, 72, Math.max(24, width - 4));
  // Inside the border and the padding.
  const inner = Math.max(1, boxWidth - 4);
  const name = kind === "dcc" ? target.replace(/^=/, "") : target;
  const as = messages === 1 ? "one message" : `${messages} messages`;
  const preview = lines.slice(0, PREVIEW_LINES);
  const more = lines.length - Math.min(previewRows ?? preview.length, preview.length);
  const send = cellWidth(`Enter Send ${lines.length} lines   Esc Cancel`) <= inner ? `Send ${lines.length} lines` : "Send";
  return (
    <box position="absolute" top={bar.height} bottom={bar.height} left={0} right={0} zIndex={150} alignItems="center" justifyContent="center">
      <box
        width={boxWidth}
        maxHeight="100%"
        flexDirection="column"
        backgroundColor={theme.bgOverlay}
        {...borderProps("rounded")}
        borderColor={theme.borderOverlay}
        paddingLeft={1}
        paddingRight={1}
      >
        {/* The text wraps on a narrow pane: where it goes and who sees it are never cut. */}
        <text fg={theme.fgPrimary} wrapMode="word" flexShrink={0}>
          <strong>{`Paste ${lines.length} lines to ${name}?`}</strong>
        </text>
        <text fg={theme.fgMuted} wrapMode="word" flexShrink={0}>
          {`It goes out as ${as}. ${kind === "channel" ? `Everyone in ${name}` : name} will see it.`}
        </text>
        {/* Only the preview gives up rows on a short pane; it shows what fits. */}
        <box flexDirection="column" marginTop={1} flexShrink={1} minHeight={0} overflow="hidden" backgroundColor={theme.bgInput} onSizeChange={measure}>
          {preview.map((line, i) => (
            <text key={i} fg={theme.fgSecondary} wrapMode="none" flexShrink={0}>
              {truncate(line.replace(/\t/g, "  "), inner) || " "}
            </text>
          ))}
        </box>
        {more > 0 ? (
          <text fg={theme.fgMuted} flexShrink={0}>{`... and ${more} more ${more === 1 ? "line" : "lines"}`}</text>
        ) : null}
        {/* On a narrow pane, Cancel goes to the next row rather than off the edge. */}
        <box flexDirection="row" flexWrap="wrap" marginTop={1} justifyContent="flex-end" flexShrink={0}>
          <Clickable hoverColor={theme.bgOverlayHover} {...guarded(LEFT_BUTTON, "send", onSend)}>
            <text wrapMode="none">
              <span fg={theme.accent}>
                <strong>Enter</strong>
              </span>
              <span fg={theme.fgPrimary}>{` ${send}`}</span>
            </text>
          </Clickable>
          <Clickable marginLeft={3} hoverColor={theme.bgOverlayHover} {...guarded(LEFT_BUTTON, "cancel", onCancel)}>
            <text wrapMode="none">
              <span fg={theme.accent}>
                <strong>Esc</strong>
              </span>
              <span fg={theme.fgPrimary}> Cancel</span>
            </text>
          </Clickable>
        </box>
      </box>
    </box>
  );
}
