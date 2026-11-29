import { canCloseSoftly } from "../irc/buffers.ts";
import { STATUS_BUFFER } from "../irc/names.ts";
import { theme } from "../theme.ts";
import { Clickable, type GuardedHandlers, useGuardedClick } from "./Clickable.tsx";
import type { ActiveBuffer, BufferState, ServerState } from "../types.ts";
import {
  bufferDisplayName,
  cellWidth,
  scrollboxStyle,
  statusIndicator,
  truncate,
  marksMention,
  unreadBadge,
  HEADER_HEIGHT,
} from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { clamp, SCROLLBAR, SIDEBAR_MIN } from "./panelWidths.ts";

const SIDEBAR_MAX = 32;

/**
 * The cells of padding on each side of a server row. A buffer row has none on the
 * right: its badge or close mark has its own spaces, and a name with nothing after it
 * stops this far from the edge (endRoom). The JSX and the width functions below both
 * use it, so they can't drift apart.
 */
const ROW_PAD = 1;
/** The space between a row's mark (the status glyph, or the selection mark) and its name. */
const GAP = " ";

/** A buffer row: the selection mark, a space, then the name. Its end comes after (endRoom). */
function bufferRowChrome(): number {
  return cellWidth(glyphs.selectedRow) + GAP.length + SCROLLBAR;
}

/** The close mark a row under the mouse shows in place of its unread count: 3 cells, so it is easy to hit. */
function closeMarkText(): string {
  return ` ${glyphs.close} `;
}

/**
 * The cells after a buffer row's name: `end` (a badge or the close mark, each with
 * its own spaces), or the row's padding when it has none.
 */
function endRoom(end: string): number {
  return end ? cellWidth(end) : ROW_PAD;
}

/** The widest end a buffer row can have: the badge " 99+ ", or the close mark. */
function badgeRoom(): number {
  return Math.max(endRoom(unreadBadge(100, true)), endRoom(closeMarkText()));
}

/** A server row: its padding, the widest status glyph and a space, the name, its padding. */
function serverRowChrome(): number {
  const status = Math.max(cellWidth(glyphs.statusOn), cellWidth(glyphs.statusConnecting), cellWidth(glyphs.statusOff));
  return ROW_PAD + status + GAP.length + ROW_PAD + SCROLLBAR;
}

/** The cells a server name gets in a sidebar `width` cells wide. */
export function serverNameRoom(width: number): number {
  return width - serverRowChrome();
}

/**
 * The cells a buffer name gets in a sidebar `width` cells wide, in a row that shows
 * `end` after the name: a badge, the close mark, or "" for nothing.
 */
export function bufferNameRoom(width: number, end: string): number {
  return width - bufferRowChrome() - endRoom(end);
}

/**
 * The cells of the sidebar: the longest server or buffer name, and room for a
 * badge beside every buffer, so the width does not change when one comes in.
 * Between SIDEBAR_MIN and SIDEBAR_MAX.
 */
export function sidebarWidth(servers: readonly ServerState[]): number {
  let server = 0;
  let buffer = 0;
  for (const s of servers) {
    server = Math.max(server, cellWidth(s.name));
    for (const name of s.bufferOrder) {
      const buf = s.buffers[name];
      if (buf) buffer = Math.max(buffer, cellWidth(bufferDisplayName(buf)));
    }
  }
  const need = Math.max(serverRowChrome() + server, bufferRowChrome() + badgeRoom() + buffer);
  return clamp(need, SIDEBAR_MIN, SIDEBAR_MAX);
}

interface SidebarProps {
  /** Cells, from sidebarWidth and panelLayout. */
  width: number;
  servers: ServerState[];
  active: ActiveBuffer | null;
  onSelect: (serverId: string, buffer: string) => void;
  onConnectServer: (serverId: string) => void;
  /** Closes a buffer, if one click may (see canCloseSoftly). */
  onClose: (serverId: string, buffer: string) => void;
}

/** MouseEvent.button of the left and the middle button (the wheel). */
const LEFT_BUTTON = 0;
const MIDDLE_BUTTON = 1;

/**
 * The color of a buffer's name: the one on screen, then a mention (the kick of you is
 * one), then a channel you were kicked from (muted, as *status), unread lines, *status.
 */
function nameColor(buf: BufferState, isActive: boolean): string {
  if (isActive) return theme.fgBright;
  // A channel's mention shows in its filled badge; a DM has no such badge.
  if (buf.hasMention && !marksMention(buf)) return theme.red;
  if (buf.kicked) return theme.fgMuted;
  if (buf.unread > 0) return theme.fgPrimary;
  return buf.kind === "status" ? theme.fgMuted : theme.fgSecondary;
}

/**
 * The close mark at the end of a row under the mouse (closeMarkText), red when the
 * mouse is on it. A click on it closes the row and does not select it.
 */
function CloseMark({ handlers }: { handlers: GuardedHandlers }) {
  return (
    <Clickable height={1} {...handlers}>
      {(hovered) => <text fg={hovered ? theme.red : theme.fgMuted}>{closeMarkText()}</text>}
    </Clickable>
  );
}

interface BufferRowProps {
  server: ServerState;
  buf: BufferState;
  /** Its key in the server's buffers. */
  bufName: string;
  isActive: boolean;
  width: number;
  guarded: ReturnType<typeof useGuardedClick>;
  onSelect: (serverId: string, buffer: string) => void;
  onClose: (serverId: string, buffer: string) => void;
}

/**
 * A buffer in the sidebar. A click selects it. If one click may close it, the mouse
 * over it shows the close mark in place of the unread count, and a middle click
 * closes it too.
 */
function BufferRow({ server, buf, bufName, isActive, width, guarded, onSelect, onClose }: BufferRowProps) {
  const closable = canCloseSoftly(server, buf);
  const key = `${server.id}\n${bufName}`;
  const close = () => onClose(server.id, bufName);
  const middle = guarded(MIDDLE_BUTTON, key, close);
  return (
    <Clickable
      height={1}
      flexDirection="row"
      justifyContent="space-between"
      backgroundColor={isActive ? theme.bgActiveRow : theme.bgSidebar}
      hoverColor={isActive ? undefined : theme.bgRowHover}
      onMouseDown={(event) => {
        if (event.button !== MIDDLE_BUTTON) onSelect(server.id, bufName);
        else if (closable) middle.onMouseDown(event);
      }}
      onMouseUp={(event) => {
        if (closable) middle.onMouseUp(event);
      }}
    >
      {(hovered) => {
        // Under the mouse, the close mark takes the unread count's place.
        const mark = hovered && closable;
        const badge = unreadBadge(buf.unread, marksMention(buf));
        // Room for the widest badge of this kind, so the name keeps its length as the count
        // grows and under the mouse. With no badge, room for the close mark when it shows.
        const end = badge ? unreadBadge(100, marksMention(buf)) : mark ? closeMarkText() : "";
        const name = truncate(bufferDisplayName(buf), bufferNameRoom(width, end));
        return (
          <>
            <text>
              <span fg={isActive ? theme.accent : theme.bgSidebar}>{isActive ? glyphs.selectedRow : " ".repeat(cellWidth(glyphs.selectedRow))}</span>
              <span fg={nameColor(buf, isActive)}>
                {GAP}
                {isActive ? <strong>{name}</strong> : name}
              </span>
            </text>
            {mark ? (
              <CloseMark handlers={guarded(LEFT_BUTTON, key, close)} />
            ) : (
              badge &&
              (marksMention(buf) ? (
                // Dark text on red: OpenTUI's inverse attribute draws red on red here.
                <text fg={theme.bgSidebar} bg={theme.red}>
                  <strong>{badge}</strong>
                </text>
              ) : (
                <text fg={buf.hasMention ? theme.red : theme.accent}>
                  <strong>{badge}</strong>
                </text>
              ))
            )}
          </>
        );
      }}
    </Clickable>
  );
}

export function Sidebar({
  width,
  servers,
  active,
  onSelect,
  onConnectServer,
  onClose,
}: SidebarProps) {
  // One for all rows: closing one moves the others. See useGuardedClick.
  const guarded = useGuardedClick();
  return (
    <box
      flexDirection="column"
      width={width}
      height="100%"
      backgroundColor={theme.bgSidebar}
    >
      <box
        height={HEADER_HEIGHT}
        paddingTop={1}
        paddingBottom={1}
        paddingLeft={2}
        paddingRight={1}
        backgroundColor={theme.bgSidebar}
      >
        <text fg={theme.fgMuted}>
          <strong>SERVERS</strong>
        </text>
      </box>

      <scrollbox
        flexGrow={1}
        scrollX={false}
        style={scrollboxStyle(theme.bgSidebar)}
      >
        {servers.map((server, i) => {
          const st = statusIndicator(server.status);
          return (
            // The header's bottom padding already spaces the first server; later ones get a gap.
            <box key={server.id} flexDirection="column" marginTop={i === 0 ? 0 : 1}>
              {/* Server header */}
              <Clickable
                height={1}
                paddingLeft={ROW_PAD}
                paddingRight={ROW_PAD}
                backgroundColor={theme.bgSidebar}
                hoverColor={theme.bgRowHover}
                onMouseDown={(event) => {
                  // A middle click closes rows, and a server header is not one.
                  if (event.button === MIDDLE_BUTTON) return;
                  onSelect(server.id, STATUS_BUFFER);
                  if (server.status === "disconnected" && server.config.host) {
                    onConnectServer(server.id);
                  }
                }}
              >
                <text>
                  <span fg={st.color}>{st.glyph}{GAP}</span>
                  <span fg={theme.fgBright}>
                    <strong>{truncate(server.name, serverNameRoom(width))}</strong>
                  </span>
                </text>
              </Clickable>

              {/* Buffers under this server */}
              {server.bufferOrder.map((bufName) => {
                const buf = server.buffers[bufName];
                if (!buf) return null;
                return (
                  <BufferRow
                    key={bufName}
                    server={server}
                    buf={buf}
                    bufName={bufName}
                    isActive={active?.serverId === server.id && active?.buffer === bufName}
                    width={width}
                    guarded={guarded}
                    onSelect={onSelect}
                    onClose={onClose}
                  />
                );
              })}
            </box>
          );
        })}
      </scrollbox>
    </box>
  );
}
