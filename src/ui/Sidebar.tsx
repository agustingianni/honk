import { isOnline } from "../irc/buffers.ts";
import { STATUS_BUFFER } from "../irc/names.ts";
import { theme } from "../theme.ts";
import { Clickable, useGuardedClick } from "./Clickable.tsx";
import type { ActiveBuffer, BufferState, ServerState } from "../types.ts";
import {
  bufferDisplayName,
  scrollboxStyle,
  statusIndicator,
  truncate,
  unreadBadge,
  HEADER_HEIGHT,
} from "./display.ts";
import { glyphs } from "./glyphs.ts";
import { bufferNameRoom, serverNameRoom } from "./panelWidths.ts";

interface SidebarProps {
  /** Cells, from sidebarWidth and panelLayout. */
  width: number;
  servers: ServerState[];
  active: ActiveBuffer | null;
  onSelect: (serverId: string, buffer: string) => void;
  onConnectServer: (serverId: string) => void;
  /** Closes a buffer, as /close does there. See canClose for which rows offer it. */
  onClose: (serverId: string, buffer: string) => void;
}

/** MouseEvent.button of the left and the middle button (the wheel). */
const LEFT_BUTTON = 0;
const MIDDLE_BUTTON = 1;

/**
 * Whether a row can be closed with its close mark or a middle click: a channel or DM,
 * or the *status of a server that is not connected, so one stray click never drops
 * every channel of a server. /close in *status closes a connected one. The welcome
 * screen's server (no host) never closes.
 */
export function canClose(server: ServerState, buf: BufferState): boolean {
  return buf.kind !== "status" || (!isOnline(server) && Boolean(server.config.host));
}

/**
 * The close mark at the end of a row under the mouse: 3 cells, so it is easy to hit,
 * red when the mouse is on it. A left click on it closes the row (see useGuardedClick)
 * and does not select it.
 */
function CloseMark({ id, guard, onClose }: { id: string; guard: ReturnType<typeof useGuardedClick>; onClose: () => void }) {
  return (
    <Clickable
      height={1}
      onMouseDown={(event) => {
        event.stopPropagation();
        if (event.button === LEFT_BUTTON) guard.press(`mark ${id}`);
      }}
      onMouseUp={(event) => {
        event.stopPropagation();
        if (event.button === LEFT_BUTTON) guard.release(`mark ${id}`, onClose);
      }}
    >
      {(hovered) => <text fg={hovered ? theme.red : theme.fgMuted}>{` ${glyphs.close} `}</text>}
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
  const guard = useGuardedClick();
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
                paddingLeft={1}
                paddingRight={1}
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
                  <span fg={st.color}>{st.glyph} </span>
                  <span fg={theme.fgBright}>
                    <strong>{truncate(server.name, serverNameRoom(width))}</strong>
                  </span>
                </text>
              </Clickable>

              {/* Buffers under this server */}
              {server.bufferOrder.map((bufName) => {
                const buf = server.buffers[bufName];
                if (!buf) return null;
                const isActive =
                  active?.serverId === server.id && active?.buffer === bufName;
                const displayName = bufferDisplayName(buf);
                const closable = canClose(server, buf);
                const id = `${server.id}\n${bufName}`;

                return (
                  <Clickable
                    key={bufName}
                    height={1}
                    flexDirection="row"
                    justifyContent="space-between"
                    paddingRight={1}
                    backgroundColor={
                      isActive ? theme.bgActiveRow : theme.bgSidebar
                    }
                    hoverColor={isActive ? undefined : theme.bgRowHover}
                    onMouseDown={(event) => {
                      if (event.button !== MIDDLE_BUTTON) onSelect(server.id, bufName);
                      else if (closable) guard.press(`middle ${id}`);
                    }}
                    onMouseUp={(event) => {
                      if (event.button === MIDDLE_BUTTON && closable) {
                        guard.release(`middle ${id}`, () => onClose(server.id, bufName));
                      }
                    }}
                  >
                    {(hovered) => {
                      // Under the mouse, the close mark takes the unread count's place.
                      const mark = hovered && closable;
                      const name = truncate(displayName, bufferNameRoom(width, buf.unread > 0 || mark));
                      return (
                        <>
                          <text>
                            <span fg={isActive ? theme.accent : theme.bgSidebar}>
                              {isActive ? glyphs.selectedRow : " "}
                            </span>
                            <span
                              fg={
                                isActive
                                  ? theme.fgBright
                                  : buf.hasMention
                                    ? theme.red
                                    : buf.unread > 0
                                      ? theme.fgPrimary
                                      : buf.kind === "status"
                                        ? theme.fgMuted
                                        : theme.fgSecondary
                              }
                            >
                              {" "}
                              {isActive ? <strong>{name}</strong> : name}
                            </span>
                          </text>
                          {mark ? (
                            <CloseMark id={id} guard={guard} onClose={() => onClose(server.id, bufName)} />
                          ) : (
                            buf.unread > 0 && (
                              <text fg={buf.hasMention ? theme.red : theme.accent}>
                                <strong>{unreadBadge(buf.unread)}</strong>
                              </text>
                            )
                          )}
                        </>
                      );
                    }}
                  </Clickable>
                );
              })}
            </box>
          );
        })}
      </scrollbox>
    </box>
  );
}
