import { useEffect, useState } from "react";
import { theme } from "../theme.ts";
import type { ServerState, UpdateNotice } from "../types.ts";
import type { Copied } from "./useSelectionCopy.ts";
import { cellWidth, serverVia, statusIndicator, truncate } from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { canListChannels } from "./channelSearch.ts";
import { statusHints } from "./statusHints.ts";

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
}

export function StatusBar({ server, width, sidebarFits, nicklistFits, pinCount, update, copied }: StatusBarProps) {
  const [now, setNow] = useState(() => Date.now());
  const isReconnecting =
    server?.status === "reconnecting" && Boolean(server.reconnectInfo);

  useEffect(() => {
    if (!isReconnecting) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [isReconnecting, server?.reconnectInfo?.nextRetryAt]);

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
  const stateText = state?.text ?? (server?.nick ? `  nick: ${server.nick}${modes}${away ? "  away" : ""}` : "");
  // 2 + 2 columns of padding, the dot and its space, and a gap of 2 before the hints.
  const leftWidth = 2 + cellWidth(name + viaText + tlsText + stateText);
  const room = width - 4 - leftWidth - 2;
  const hints = statusHints({ sidebarFits, nicklistFits, canListChannels: canListChannels(server), pinCount, update }, room);

  const notice = copied && copyNotice(copied);

  return (
    <box
      height={3}
      width="100%"
      paddingTop={1}
      paddingBottom={1}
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
            </span>
          )
        )}
      </text>

      <text fg={notice ? theme[notice.color] : theme.fgMuted} flexShrink={0} wrapMode="none">
        {notice
          ? truncate(notice.text, Math.max(1, room))
          : hints.map((h, i) => (
              <span key={h.key}>
                {i > 0 ? "  " : ""}
                <span fg={theme.accent}>{h.key}</span> {h.label}
              </span>
            ))}
      </text>
    </box>
  );
}
