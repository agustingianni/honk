import { useEffect, useState } from "react";
import { theme } from "../theme.ts";
import type { ServerState, UpdateNotice } from "../types.ts";
import type { Copied } from "./useSelectionCopy.ts";
import { cellWidth, serverVia, statusIndicator, truncate, useBarRows } from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { canListChannels } from "./channelSearch.ts";
import { type Hint, type HintAction, leaderHints, repeatHints, statusHints } from "./statusHints.ts";
import { Clickable, LEFT_BUTTON, useGuardedClick } from "./Clickable.tsx";
import { useLeaderState } from "./leader.ts";

/** What a click on a key hint does: see StatusBar's onHint. */
export interface HintClicks {
  run(action: HintAction): void;
  runs(action: HintAction): boolean;
}

/** The status line after a copy, as Claude Code says it, with the theme color it is drawn in. */
function copyNotice({ result, chars }: Copied): { text: string; color: "accent" | "yellow" | "red" } {
  switch (result) {
    case "copied":
      return { text: `copied ${chars} chars to clipboard`, color: "accent" };
    case "sent":
      return { text: `sent ${chars} chars to the terminal clipboard`, color: "yellow" };
    case "failed":
      return { text: "could not copy", color: "red" };
  }
}

/** Above this lag, in seconds, it is drawn in the warning color. */
const LAG_WARN_SECONDS = 5;

/**
 * The lag to show for `server` at `now`, in seconds with one decimal, or undefined for
 * none. While a probe waits for its PONG, the wait so far counts, so a dead link shows
 * its lag growing. It shows when the rounded value is above `threshold`, or always
 * with 0:
 *
 *   lagMs 1400, threshold 1                     -> 1.4
 *   lagMs 1040, threshold 1                     -> undefined ("1.0" is not above 1)
 *   lagMs 400, a probe sent 3 s ago             -> 3.0
 *   lagMs 0, threshold 0                        -> 0.0
 */
function shownLag(server: ServerState, now: number, threshold: number | false): number | undefined {
  if (threshold === false) return undefined;
  const ms =
    server.lagWaitingSince === undefined ? server.lagMs : Math.max(now - server.lagWaitingSince, server.lagMs ?? 0);
  if (ms === undefined) return undefined;
  const seconds = Math.round(ms / 100) / 10;
  return threshold === 0 || seconds > threshold ? seconds : undefined;
}

interface StatusBarProps {
  server: ServerState | undefined;
  width: number;
  /** False when the terminal is too narrow for the panel, so its key does nothing. */
  sidebarFits: boolean;
  nicklistFits: boolean;
  /** How many pins the sidebar shows. */
  pinCount: number;
  /** A newer honk release, or null. */
  update: UpdateNotice | null;
  /** How a copy went, shown for a moment in place of the key hints. */
  copied: Copied | null;
  /** Ctrl+C on an empty input waits for a second press: said in place of the key hints. */
  quitPending?: boolean;
  /** The "lagThreshold" config key: show the lag above this many seconds; false never. */
  lagThreshold: number | false;
  /**
   * A click on a key hint, such as "^B sidebar": `run` does what its key does. A hint
   * whose action `runs` says does nothing now, as in the settings, is plain text.
   */
  onHint?: HintClicks;
}

export function StatusBar({
  server,
  width,
  sidebarFits,
  nicklistFits,
  pinCount,
  update,
  copied,
  quitPending = false,
  lagThreshold,
  onHint,
}: StatusBarProps) {
  const leader = useLeaderState();
  const bar = useBarRows();
  // One for every hint: a click changes the hints, as "^X more" turns into the keys after
  // the leader, and the second press of a double-click must not run the hint that moved
  // under the mouse. See useGuardedClick.
  const guarded = useGuardedClick();
  const [now, setNow] = useState(() => Date.now());
  const isReconnecting =
    server?.status === "reconnecting" && Boolean(server.reconnectInfo);

  // The clock ticks while it shows: the seconds to the next retry, or the wait of a lag
  // probe with no PONG yet, which grows.
  const lagWaitingSince = lagThreshold === false ? undefined : server?.lagWaitingSince;
  const ticking = isReconnecting || lagWaitingSince !== undefined;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [ticking, server?.reconnectInfo?.nextRetryAt, lagWaitingSince]);

  const status = server?.status ?? "disconnected";
  const dot = statusIndicator(status);

  const retrySeconds =
    isReconnecting && server?.reconnectInfo
      ? Math.max(0, Math.ceil((server.reconnectInfo.nextRetryAt - now) / 1000))
      : 0;

  const name = server?.name ?? "disconnected";
  const via = server && serverVia(server);
  const viaText = via ? ` via ${via}` : "";
  const tlsText = server?.tls ? " TLS" : "";
  // What the server is doing, in place of the nick when it is not connected.
  const state =
    isReconnecting && server?.reconnectInfo
      ? {
          text: `  reconnecting in ${retrySeconds}s (attempt ${server.reconnectInfo.attempt})`,
          color: theme.yellow,
        }
      : status === "connecting"
        ? { text: `  connecting${glyphs.ellipsis}`, color: theme.yellow }
        : status === "error"
          ? // honk stopped retrying. /connect with no argument reconnects the current server.
            { text: "  stopped, /connect to reconnect", color: theme.red }
          : undefined;
  // You set /away: said after the nick, so you don't forget to come back.
  const away = server?.away !== undefined;
  // Your user modes, after the nick: "nick: goose +iw".
  const modes = server?.userModes ? ` +${server.userModes}` : "";
  // The lag, after the nick. Only while connected: it is the lag of this connection.
  const lag = !state && server?.nick ? shownLag(server, now, lagThreshold) : undefined;
  const lagText = lag === undefined ? "" : `  lag ${lag.toFixed(1)}s`;
  const stateText =
    state?.text ?? (server?.nick ? `  nick: ${server.nick}${modes}${away ? "  away" : ""}${lagText}` : "");
  // 2 + 2 columns of padding, the dot and its space, and a gap of 2 before the hints.
  const leftWidth = 2 + cellWidth(name + viaText + tlsText + stateText);
  const room = width - 4 - leftWidth - 2;
  const options = { sidebarFits, nicklistFits, canListChannels: canListChannels(server), pinCount, update };
  const hints =
    leader === "waiting"
      ? leaderHints(options, room)
      : leader === "repeating"
        ? repeatHints(room)
        : statusHints(options, room);

  const notice = quitPending
    ? { text: "press Ctrl+C again to quit", color: "yellow" as const }
    : copied && copyNotice(copied);

  return (
    <box
      {...bar}
      width="100%"
      paddingLeft={2}
      paddingRight={2}
      backgroundColor={theme.bgFooter}
      flexDirection="row"
      justifyContent="space-between"
    >
      <text flexShrink={1} wrapMode="none" truncate>
        <span fg={dot.color}>{dot.glyph} </span>
        <span fg={theme.fgPrimary}>
          <strong>{server?.name ?? "disconnected"}</strong>
        </span>
        {via && (
          <span fg={theme.fgMuted}>
            {" "}via <span fg={theme.accentAlt}>{via}</span>
          </span>
        )}
        {server?.tls && <span fg={theme.cyan}> TLS</span>}
        {state ? (
          <span fg={state.color}>{state.text}</span>
        ) : (
          server?.nick && (
            <span fg={theme.fgMuted}>
              {"  "}nick: <span fg={theme.fgSecondary}>{server.nick}</span>
              {modes}
              {away && <span fg={theme.yellow}>{"  "}away</span>}
              {lag !== undefined && <span fg={lag > LAG_WARN_SECONDS ? theme.yellow : theme.fgMuted}>{lagText}</span>}
            </span>
          )
        )}
      </text>

      {notice ? (
        <text fg={theme[notice.color]} flexShrink={0} wrapMode="none">
          {truncate(notice.text, Math.max(1, room))}
        </text>
      ) : (
        <box flexDirection="row" flexShrink={0} gap={2}>
          {hints.map((h) => (
            <HintText key={h.key} hint={h} onHint={onHint} guarded={guarded} />
          ))}
        </box>
      )}
    </box>
  );
}

/**
 * One key hint, "^B sidebar". With `onHint`, a click on it does what the key does, for
 * people without a keyboard, such as on a phone. A hint that names two keys is two
 * click targets: "Alt+↑" goes up, "/↓ switch" goes down.
 */
function HintText({ hint, onHint, guarded }: {
  hint: Hint;
  onHint: HintClicks | undefined;
  guarded: ReturnType<typeof useGuardedClick>;
}) {
  const { key, label, action, parts = [{ text: key, action }] } = hint;
  return (
    <box flexDirection="row">
      {parts.map((part, i) => {
        // Under the mouse, a hint lights up whole, or in parts only its lit text: the
        // arrow of "Alt+↑", so it shows which way a click goes. One cell of the hover
        // color is hard to see, so the lit text is drawn inverted.
        const [from, to] = "lit" in part ? part.lit : [0, 0];
        const words = (hovered: boolean) => (
          <text fg={theme.fgMuted} wrapMode="none">
            <span fg={theme.accent}>{part.text.slice(0, from)}</span>
            <span fg={hovered ? theme.bgFooter : theme.accent} bg={hovered ? theme.accent : undefined}>
              {part.text.slice(from, to)}
            </span>
            <span fg={theme.accent}>{part.text.slice(to)}</span>
            {i === parts.length - 1 ? ` ${label}` : ""}
          </text>
        );
        const act = part.action;
        const id = `${key} ${i}`;
        if (!act || !onHint?.runs(act)) return <box key={id}>{words(false)}</box>;
        return (
          <Clickable
            key={id}
            hoverColor={"lit" in part ? undefined : theme.bgRowHover}
            {...guarded(LEFT_BUTTON, id, () => onHint.run(act))}
          >
            {words}
          </Clickable>
        );
      })}
    </box>
  );
}
