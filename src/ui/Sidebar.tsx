import { canCloseSoftly, canConnect, canPin, shownWhenHidingRead } from "../irc/buffers.ts";
import { isPersonal, STATUS_BUFFER } from "../irc/names.ts";
import { serverColors, theme } from "../theme.ts";
import { Clickable, type GuardedHandlers, isMenuPress, LEFT_BUTTON, useGuardedClick } from "./Clickable.tsx";
import type { ActiveBuffer, BufferState, ServerState } from "../types.ts";
import {
  bufferDisplayName,
  cellWidth,
  scrollboxStyle,
  serverVia,
  statusIndicator,
  truncate,
  bufferBadge,
  WIDEST_BADGE,
  useBarRows,
} from "./display.ts";
import { BadgeText } from "./Badge.tsx";
import { glyphs } from "./glyphs.ts";
import { clamp, SCROLLBAR, SIDEBAR_MIN } from "./panelWidths.ts";

const SIDEBAR_MAX = 32;

/**
 * The cells of padding on each side of a server row. The JSX and the width functions
 * below both use it, so they can't drift apart.
 */
const ROW_PAD = 1;
/** The space between a row's mark (the status glyph, or the selection mark) and its name. */
const GAP = " ";

/** A buffer row: the selection mark, a space, then the name. What comes after: see bufferNameRoom. */
function bufferRowChrome(): number {
  return cellWidth(glyphs.selectedRow) + GAP.length + SCROLLBAR;
}

/** The close mark a row under the mouse shows in place of its unread count: 3 cells, so it is easy to hit. */
function closeMarkText(): string {
  return ` ${glyphs.close} `;
}

/**
 * The pin mark a channel or DM under the mouse shows: the unpinned glyph, which a click
 * pins, or on a pinned row the pinned one, which a click unpins. An unpinned row also
 * shows the close mark (see canCloseSoftly), so its pin mark leaves out its last
 * space, and the two fit in the room of the badge " 99+ ":
 *
 *   #bun under the mouse   -> " ☆ × "
 *   pinned #rust           -> " ★ "
 */
function pinMarkText(pinned: boolean): string {
  return pinned ? ` ${glyphs.pinned} ` : ` ${glyphs.unpinned}`;
}

/** The widest end a buffer row can have: the badge " 99+ ", or the pin and close marks. */
function badgeRoom(): number {
  return Math.max(cellWidth(WIDEST_BADGE), cellWidth(pinMarkText(false) + closeMarkText()));
}

/** The cells of the widest status glyph of a server row, or of the reconnect mark. */
function statusWidth(): number {
  return Math.max(
    cellWidth(glyphs.statusOn),
    cellWidth(glyphs.statusError),
    cellWidth(glyphs.statusConnecting),
    cellWidth(glyphs.statusOff),
    cellWidth(glyphs.reconnect),
  );
}

/** A server row: its padding, the name, a space and the widest status glyph, its padding. */
function serverRowChrome(): number {
  return ROW_PAD + statusWidth() + GAP.length + ROW_PAD + SCROLLBAR;
}

/** The cells a server name gets in a sidebar `width` cells wide. */
export function serverNameRoom(width: number): number {
  return width - serverRowChrome();
}

/**
 * The cells a buffer name gets in a sidebar `width` cells wide, in a row that shows
 * `end` after the name: a badge or the close mark, each with its own spaces. A row
 * with nothing after its name keeps ROW_PAD cells free at its end instead.
 */
export function bufferNameRoom(width: number, end: string): number {
  return width - bufferRowChrome() - (end ? cellWidth(end) : ROW_PAD);
}

/**
 * A Pinned buffer's name in `room` cells, in two parts: the name as its server's group
 * shows it ("#rust", "@erin"), and " server" (its id) when honk has more than one server
 * (`withServer`). The name is cut first, so " server" stays whole:
 *
 *   #rust-offtopic on libera, 17 cells  -> "#rust-off..." + " libera"
 *   DM erin on 0x4f                     -> "@erin" + " 0x4f"
 *   DM erin, one server                 -> "@erin" + ""
 */
export function pinnedLabel(
  buf: BufferState,
  serverId: string,
  withServer: boolean,
  room: number,
): { name: string; suffix: string } {
  return withSuffix(bufferDisplayName(buf), withServer ? ` ${serverId}` : "", room);
}

/**
 * `name` and `suffix` in `room` cells: the name is cut first, so the suffix stays
 * whole. Too narrow for a letter of the name and the ellipsis: the name alone.
 */
function withSuffix(name: string, suffix: string, room: number): { name: string; suffix: string } {
  const nameRoom = room - cellWidth(suffix);
  if (!suffix || nameRoom <= cellWidth(glyphs.ellipsis)) return { name: truncate(name, room), suffix: "" };
  return { name: truncate(name, nameRoom), suffix };
}

/** The most cells the "via" tag of a server row takes: "soju" and "ZNC" fit, a long host is cut. */
const VIA_MAX = 10;

/**
 * A server row's text in `room` cells, in two parts: the server's name, and " via"
 * when it goes through a Bouncer (see serverVia), muted after it. The name is cut
 * first, so the via stays whole, as a pinned row keeps its server:
 *
 *   OverTheWire through soju, 20 cells  -> "OverTheWire" + " soju"
 *   OverTheWire through soju, 12 cells  -> "OverTh..." + " soju"
 *   OverTheWire, direct                 -> "OverTheWire" + ""
 */
export function serverLabel(server: ServerState, room: number): { name: string; suffix: string } {
  const via = serverVia(server);
  return withSuffix(server.name, via ? ` ${truncate(via, VIA_MAX)}` : "", room);
}

/** The key of a buffer row: its server's id and the buffer's key. */
function rowKey(serverId: string, buffer: string): string {
  return `${serverId}\n${buffer}`;
}

/**
 * The cells of the sidebar: the longest server name with its "via" tag, or buffer name
 * (a pinned one with its server), and room for a badge beside every buffer, so the
 * width does not change when one comes in. Between SIDEBAR_MIN and SIDEBAR_MAX.
 */
export function sidebarWidth(servers: readonly ServerState[], pins: readonly ActiveBuffer[] = []): number {
  let server = 0;
  let buffer = 0;
  for (const s of servers) {
    const { name, suffix } = serverLabel(s, Number.POSITIVE_INFINITY);
    server = Math.max(server, cellWidth(name + suffix));
    for (const name of s.bufferOrder) {
      const buf = s.buffers[name];
      if (buf) buffer = Math.max(buffer, cellWidth(bufferDisplayName(buf)));
    }
  }
  const withServer = servers.length > 1;
  for (const pin of pins) {
    const buf = servers.find((s) => s.id === pin.serverId)?.buffers[pin.buffer];
    if (!buf) continue;
    const { name, suffix } = pinnedLabel(buf, pin.serverId, withServer, Number.POSITIVE_INFINITY);
    buffer = Math.max(buffer, cellWidth(name + suffix));
  }
  const need = Math.max(serverRowChrome() + server, bufferRowChrome() + badgeRoom() + buffer);
  return clamp(need, SIDEBAR_MIN, SIDEBAR_MAX);
}

interface SidebarProps {
  /** Cells, from sidebarWidth and panelLayout. */
  width: number;
  servers: ServerState[];
  active: ActiveBuffer | null;
  /** The Pinned buffers, shown in their order above the servers. See src/irc/pins.ts. */
  pins: readonly ActiveBuffer[];
  /** "Show Only Pinned and Unread" is on (Alt+H): see shownWhenHidingRead. */
  hideRead?: boolean;
  onSelect: (serverId: string, buffer: string) => void;
  onConnectServer: (serverId: string) => void;
  /** Closes a buffer, if one click may (see canCloseSoftly). */
  onClose: (serverId: string, buffer: string) => void;
  /** Pins a channel or DM (true), or unpins it. */
  onSetPinned: (serverId: string, buffer: string, pinned: boolean) => void;
  /** A right-click on a row: the omnibox with its actions. A server's row is its *status (#497). */
  onMenu?: (serverId: string, buffer: string) => void;
  /** A click on the "12 hidden" footer: turns `hideRead` off. */
  onShowAll?: () => void;
}

/** The first character of a buffer name that says its kind: a channel, a DM, *status. */
const SIGILS = "#&+!@*";

/** MouseEvent.button of the middle button (the wheel). */
const MIDDLE_BUTTON = 1;

/**
 * The color of a buffer's name: the one on screen, then a pinned one of a server that
 * is not connected (muted), a mention in a DM, a channel you were kicked from or one from
 * a link that waits for Enter (muted, as *status), unread lines, *status. A mention elsewhere (the kick of you is one)
 * shows in its filled badge, not in the name.
 */
function nameColor(buf: BufferState, isActive: boolean, pinnedOffline: boolean): string {
  if (isActive) return theme.fgBright;
  if (pinnedOffline) return theme.fgMuted;
  if (buf.hasMention && isPersonal(buf.kind)) return theme.red;
  if (buf.kicked || buf.joinOnEnter) return theme.fgMuted;
  if (buf.unread > 0) return theme.fgPrimary;
  return buf.kind === "status" ? theme.fgMuted : theme.fgSecondary;
}

/**
 * A mark at the end of a row under the mouse: the pin mark (pinMarkText) or the close
 * mark (closeMarkText), in `hoverFg` when the mouse is on it. A click on it acts and
 * does not select the row.
 */
function RowMark({ text, fg, hoverFg, handlers }: { text: string; fg: string; hoverFg: string; handlers: GuardedHandlers }) {
  return (
    <Clickable height={1} {...handlers}>
      {(hovered) => <text fg={hovered ? hoverFg : fg}>{text}</text>}
    </Clickable>
  );
}

interface BufferRowProps {
  server: ServerState;
  buf: BufferState;
  /** Its key in the server's buffers. */
  bufName: string;
  isActive: boolean;
  /** In the Pinned section: no close mark, and its server's id after its name. */
  pinned?: { withServer: boolean };
  width: number;
  guarded: ReturnType<typeof useGuardedClick>;
  onSelect: (serverId: string, buffer: string) => void;
  onClose: (serverId: string, buffer: string) => void;
  onSetPinned: (serverId: string, buffer: string, pinned: boolean) => void;
  /** A right-click on a row: the omnibox with its actions. A server's row is its *status (#497). */
  onMenu?: (serverId: string, buffer: string) => void;
}

/**
 * A buffer in the sidebar. A click selects it. The mouse over a channel or DM shows
 * its pin mark in place of the unread count. If one click may close it, the mouse
 * over it shows the close mark there too, and a middle click closes it. A pinned one
 * never closes that way.
 */
function BufferRow({ server, buf, bufName, isActive, pinned, width, guarded, onSelect, onClose, onSetPinned, onMenu }: BufferRowProps) {
  const isPinned = pinned !== undefined;
  const closable = canCloseSoftly(server, buf, isPinned);
  const key = rowKey(server.id, bufName);
  const close = () => onClose(server.id, bufName);
  const togglePin = () => onSetPinned(server.id, bufName, !isPinned);
  const middle = guarded(MIDDLE_BUTTON, key, close);
  return (
    <Clickable
      height={1}
      flexDirection="row"
      justifyContent="space-between"
      backgroundColor={isActive ? theme.bgActiveRow : theme.bgSidebar}
      hoverColor={isActive ? undefined : theme.bgRowHover}
      onMouseDown={(event) => {
        if (isMenuPress(event)) onMenu?.(server.id, bufName);
        else if (event.button !== MIDDLE_BUTTON) onSelect(server.id, bufName);
        else if (closable) middle.onMouseDown(event);
      }}
      onMouseUp={(event) => {
        if (closable) middle.onMouseUp(event);
      }}
    >
      {(hovered) => {
        // Under the mouse, the pin and close marks take the unread count's place.
        const closeMark = hovered && closable;
        const pinMark = hovered && canPin(buf) ? pinMarkText(isPinned) : "";
        const marks = pinMark + (closeMark ? closeMarkText() : "");
        const badge = bufferBadge(buf);
        // Room for the widest badge, so the name keeps its length as the count grows and
        // under the mouse. With no badge, room for the marks when they show.
        const end = badge ? WIDEST_BADGE : marks;
        const room = bufferNameRoom(width, end);
        const { name, suffix } = pinned
          ? pinnedLabel(buf, server.id, pinned.withServer, room)
          : { name: truncate(bufferDisplayName(buf), room), suffix: "" };
        const offline = isPinned && server.status !== "connected";
        // The sigil (#, @, *) is muted, so the names line up after a quiet column.
        const first = name.slice(0, 1);
        const sigil = first && SIGILS.includes(first) ? first : "";
        const rest = name.slice(sigil.length);
        return (
          <>
            <text>
              <span fg={isActive ? theme.accent : theme.bgSidebar}>{isActive ? glyphs.selectedRow : " ".repeat(cellWidth(glyphs.selectedRow))}</span>
              {GAP}
              {sigil && <span fg={theme.fgMuted}>{sigil}</span>}
              <span fg={nameColor(buf, isActive, offline)}>{isActive ? <strong>{rest}</strong> : rest}</span>
              {suffix && <span fg={theme.fgMuted}>{suffix}</span>}
            </text>
            {marks ? (
              <box flexDirection="row">
                {pinMark && (
                  <RowMark
                    text={pinMark}
                    fg={isPinned ? theme.accent : theme.fgMuted}
                    hoverFg={theme.accent}
                    handlers={guarded(LEFT_BUTTON, `${key}\npin`, togglePin)}
                  />
                )}
                {closeMark && (
                  <RowMark text={closeMarkText()} fg={theme.fgMuted} hoverFg={theme.red} handlers={guarded(LEFT_BUTTON, key, close)} />
                )}
              </box>
            ) : (
              badge && (
                <text>
                  <BadgeText badge={badge} surface={theme.bgSidebar} />
                </text>
              )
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
  pins,
  hideRead = false,
  onSelect,
  onConnectServer,
  onClose,
  onSetPinned,
  onMenu,
  onShowAll,
}: SidebarProps) {
  const bar = useBarRows();
  // One for all rows: closing one moves the others. See useGuardedClick.
  const guarded = useGuardedClick();
  const pinnedRows = pins.flatMap((pin) => {
    const server = servers.find((s) => s.id === pin.serverId);
    const buf = server?.buffers[pin.buffer];
    return server && buf ? [{ server, buf, bufName: pin.buffer }] : [];
  });
  const pinnedKeys = new Set(pinnedRows.map((row) => rowKey(row.server.id, row.bufName)));
  const colors = serverColors(servers.map((server) => server.name));
  const withServer = servers.length > 1;
  const isActive = (serverId: string, bufName: string) =>
    active?.serverId === serverId && active.buffer === bufName;
  /** The rows of a server's group: its Buffers but the pinned ones, and with hideRead only those it shows. */
  const groupRows = (server: ServerState) =>
    server.bufferOrder.flatMap((bufName) => {
      const buf = server.buffers[bufName];
      if (!buf || pinnedKeys.has(rowKey(server.id, bufName))) return [];
      return [{ bufName, buf, shown: !hideRead || shownWhenHidingRead(server, buf, false, isActive(server.id, bufName)) }];
    });
  const groups = servers.map((server) => ({ server, rows: groupRows(server) }));
  const hidden = groups.reduce((n, g) => n + g.rows.filter((r) => !r.shown).length, 0);
  return (
    <box
      flexDirection="column"
      width={width}
      height="100%"
      backgroundColor={theme.bgSidebar}
    >
      <box
        {...bar}
        paddingLeft={2}
        paddingRight={1}
        backgroundColor={theme.bgSidebar}
      >
        <text fg={theme.fgMuted}>
          <strong>CHATS</strong>
        </text>
      </box>

      <scrollbox
        flexGrow={1}
        scrollX={false}
        style={scrollboxStyle(theme.bgSidebar)}
      >
        {pinnedRows.length > 0 && (
          <box flexDirection="column">
            {/* Laid out like a server header, with a star where a server has its status. */}
            <box height={1} flexDirection="row" justifyContent="space-between" paddingLeft={ROW_PAD} paddingRight={ROW_PAD}>
              <text fg={theme.fgBright}>
                <strong>Pinned</strong>
              </text>
              <text fg={theme.accent}>{glyphs.pinned}</text>
            </box>
            {pinnedRows.map(({ server, buf, bufName }) => (
              <BufferRow
                key={rowKey(server.id, bufName)}
                server={server}
                buf={buf}
                bufName={bufName}
                isActive={isActive(server.id, bufName)}
                pinned={{ withServer }}
                width={width}
                guarded={guarded}
                onSelect={onSelect}
                onClose={onClose}
                onSetPinned={onSetPinned}
                onMenu={onMenu}
              />
            ))}
          </box>
        )}
        {groups.map(({ server, rows }, i) => {
          const st = statusIndicator(server.status);
          const reconnects = canConnect(server);
          return (
            // The header's bottom padding already spaces the first group; later ones get a gap.
            <box key={server.id} flexDirection="column" marginTop={i === 0 && pinnedRows.length === 0 ? 0 : 1}>
              {/* Server header */}
              <Clickable
                height={1}
                flexDirection="row"
                justifyContent="space-between"
                paddingLeft={ROW_PAD}
                paddingRight={ROW_PAD}
                backgroundColor={theme.bgSidebar}
                hoverColor={theme.bgRowHover}
                onMouseDown={(event) => {
                  if (isMenuPress(event)) return onMenu?.(server.id, STATUS_BUFFER);
                  // A middle click closes rows, and a server header is not one.
                  if (event.button === MIDDLE_BUTTON) return;
                  onSelect(server.id, STATUS_BUFFER);
                  if (reconnects) onConnectServer(server.id);
                }}
              >
                {/* Under the mouse, the reconnect mark says what a click does, as a
                    buffer row's close mark does. */}
                {(hovered) => {
                  const mark = hovered && reconnects;
                  const { name, suffix } = serverLabel(server, serverNameRoom(width));
                  return (
                    <>
                      <text>
                        <span fg={colors[i]}>
                          <strong>{name}</strong>
                        </span>
                        {suffix && <span fg={theme.fgMuted}>{suffix}</span>}
                      </text>
                      <text fg={mark ? theme.accent : st.color}>{mark ? glyphs.reconnect : st.glyph}</text>
                    </>
                  );
                }}
              </Clickable>

              {/* Buffers under this server, but for the pinned ones */}
              {rows.map(({ bufName, buf, shown }) => {
                if (!shown) return null;
                return (
                  <BufferRow
                    key={bufName}
                    server={server}
                    buf={buf}
                    bufName={bufName}
                    isActive={isActive(server.id, bufName)}
                    width={width}
                    guarded={guarded}
                    onSelect={onSelect}
                    onClose={onClose}
                    onSetPinned={onSetPinned}
                    onMenu={onMenu}
                  />
                );
              })}
            </box>
          );
        })}
      </scrollbox>
      {hidden > 0 && (
        <Clickable
          height={1}
          paddingLeft={ROW_PAD}
          paddingRight={ROW_PAD}
          backgroundColor={theme.bgSidebar}
          hoverColor={theme.bgRowHover}
          onMouseDown={(event) => {
            if (event.button === LEFT_BUTTON) onShowAll?.();
          }}
        >
          {() => <text fg={theme.fgMuted}>{truncate(`${hidden} hidden`, width - 2 * ROW_PAD)}</text>}
        </Clickable>
      )}
    </box>
  );
}
