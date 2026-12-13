import type { ScrollBoxRenderable } from "@opentui/core";
import { useKeyboard } from "@opentui/react";
import { useEffect, useMemo, useRef } from "react";
import { storedMessages } from "../log/scrollback.ts";
import type { LogContext } from "../log/search.ts";
import { theme } from "../theme.ts";
import type { ServerState } from "../types.ts";
import { Dividers, MessageRow, useNickColumn } from "./ChatPane.tsx";
import { Clickable, LEFT_BUTTON, useGuardedClick } from "./Clickable.tsx";
import { dividers } from "./dividers.ts";
import { useBarRows, scrollboxStyle, scrollHitIntoView } from "./display.ts";
import type { Frames } from "./smoothScroll.ts";
import { useSmoothScroll } from "./useSmoothScroll.ts";

interface ContextViewProps {
  context: LogContext;
  paneWidth: number;
  /** False while the omnibox is open over it: then it takes no keys. */
  focused: boolean;
  /** Esc: back to the list the Line came from. */
  onBack: () => void;
  /** That list, for the hint "Esc: back to the results". */
  backTo?: "results" | "mentions";
  /** The most cells the nick column takes, from the "nickColumnMax" config key. */
  nickColumnMax: number;
  /**
   * The server the Log lines are from, when it is in honk: your nick there, and its mode
   * syntax when the Log keeps none for the hit's Network.
   */
  server: ServerState | undefined;
  /** For a test: see useSmoothScroll. */
  scrollFrames?: Frames;
}


/**
 * A Context view: the Lines around a search hit, read from the Log, with the hit
 * highlighted. It is read-only, so it has no input. It takes the chat pane's place.
 */
export function ContextView({
  context,
  paneWidth,
  focused,
  onBack,
  backTo = "results",
  nickColumnMax,
  server,
  scrollFrames,
}: ContextViewProps) {
  const bar = useBarRows();
  const scrollRef = useRef<ScrollBoxRenderable>(null);
  const { scrollboxProps, slide, slidePage } = useSmoothScroll(scrollRef, scrollFrames);
  const messages = useMemo(() => storedMessages(context.buffer, context.lines, context.relay), [context]);
  const matchId = messages[context.match]?.id;
  const nickWidth = useNickColumn(`${context.network}:${context.buffer}`, messages, nickColumnMax, paneWidth);

  // The hit starts a third of the way down (scrollHitIntoView).
  useEffect(() => {
    const sb = scrollRef.current;
    if (sb && matchId) scrollHitIntoView(sb, `ctx-${matchId}`);
  }, [matchId]);

  const guarded = useGuardedClick();
  useKeyboard((key) => {
    if (!focused) return;
    if (key.name === "escape") onBack();
    else if (key.name === "pageup" || key.name === "pagedown") {
      slidePage(key.name === "pageup" ? -1 : 1);
    } else if (key.name === "up" || key.name === "down") {
      slide(key.name === "up" ? -1 : 1);
    }
  });

  // Only days: the Log keeps no offline times, and a Context view has no "new".
  const marks = dividers(messages, { now: new Date() });
  return (
    <box flexDirection="column" flexGrow={1} height="100%" backgroundColor={theme.bgBase}>
      <box
        {...bar}
        paddingLeft={2}
        paddingRight={2}
        flexDirection="row"
        justifyContent="space-between"
      >
        <text flexShrink={1} wrapMode="none">
          <span fg={theme.accent}>
            <strong>{context.buffer}</strong>
          </span>
          <span fg={theme.fgMuted}> on {context.network}, from the log</span>
        </text>
        {/* A click goes back too, for people without an Esc key, such as on a phone. */}
        <Clickable flexShrink={0} marginLeft={2} hoverColor={theme.bgRowHover} {...guarded(LEFT_BUTTON, "back", onBack)}>
          <text fg={theme.fgMuted}>Esc: back to the {backTo}</text>
        </Clickable>
      </box>
      <scrollbox
        ref={scrollRef}
        {...scrollboxProps}
        flexGrow={1}
        scrollX={false}
        style={scrollboxStyle(theme.bgBase)}
      >
        <box flexDirection="column" paddingBottom={1}>
          {messages.map((msg, idx) => {
            return (
              <box key={msg.id} id={`ctx-${msg.id}`} flexDirection="column" width="100%">
                <Dividers marks={marks[idx] ?? []} paneWidth={paneWidth} />
                <MessageRow
                  msg={msg}
                  highlightMentions={context.bufferKind === "channel"}
                  highlighted={idx === context.match}
                  nickWidth={nickWidth}
                  modeSyntax={context.modeSyntax ?? server?.modeSyntax}
                  myNick={server?.nick}
                  casemapping={server?.casemapping}
                />
              </box>
            );
          })}
        </box>
      </scrollbox>
    </box>
  );
}
