import { MouseButton } from "@opentui/core";
import { memo } from "react";
import { type Casemapping, nameKey } from "../irc/names.ts";
import { nickColor, prefixColor, theme, useThemeVersion } from "../theme.ts";
import type { BufferState, NickEntry } from "../types.ts";
import { Clickable, isMenuPress } from "./Clickable.tsx";
import { cellWidth, scrollboxStyle, truncate, useBarRows } from "./display.ts";
import { clamp, NICKLIST_MIN, SCROLLBAR } from "./panelWidths.ts";

const NICKLIST_MAX = 24;

/**
 * The padding of the header and of a user row. The JSX and the width functions
 * below both use these, so they can't drift apart.
 */
const HEADER_PAD_LEFT = 2;
const HEADER_PAD_RIGHT = 1;
const ROW_PAD = 1;
/** What a user row shows in place of a mode prefix ("@", "+"), and the cells a prefix takes. */
const NO_PREFIX = " ";
const PREFIX = NO_PREFIX.length;
/** A user row: its padding, the mode prefix, the nick, its padding. */
const NICK_ROW_CHROME = ROW_PAD + PREFIX + ROW_PAD + SCROLLBAR;

/** The text of the user list header, over the people. */
function nicklistHeader(count: number): string {
  return `USERS (${count})`;
}

/** The text of the header over the bots. */
function botsHeader(count: number): string {
  return `BOTS (${count})`;
}

/**
 * The people and the bots of a user list, each in the list's order. The bots get
 * their own section under the people, so a row needs no bot mark.
 */
function splitBots<T extends { bot?: boolean }>(users: readonly T[]): { people: T[]; bots: T[] } {
  const people: T[] = [];
  const bots: T[] = [];
  for (const u of users) (u.bot ? bots : people).push(u);
  return { people, bots };
}

/** The cells a nick gets in a user list `width` cells wide. */
export function nicklistNickRoom(width: number): number {
  return width - NICK_ROW_CHROME;
}

/**
 * The cells of the user list: the longest nick in the channel, or a header
 * with its padding, between NICKLIST_MIN and NICKLIST_MAX.
 */
export function nicklistWidth(users: readonly NickEntry[]): number {
  const { people, bots } = splitBots(users);
  const headers = [nicklistHeader(people.length), ...(bots.length > 0 ? [botsHeader(bots.length)] : [])];
  let need = 0;
  for (const h of headers) need = Math.max(need, HEADER_PAD_LEFT + cellWidth(h) + HEADER_PAD_RIGHT);
  for (const u of users) need = Math.max(need, NICK_ROW_CHROME + cellWidth(u.nick));
  return clamp(need, NICKLIST_MIN, NICKLIST_MAX);
}

interface NicklistProps {
  /** Cells, from nicklistWidth and panelLayout. */
  width: number;
  users: BufferState["users"];
  myNick: string;
  /** You are away (/away): your own row is dimmed, as an away user's is. */
  myAway: boolean;
  /** The server's casemapping, to find your own nick in the list. */
  casemapping: Casemapping;
  /** A left-click on someone else's row: opens a DM. */
  onSelectUser: (nick: string) => void;
  /** A right-click on any row, your own too: the omnibox with the nick's actions (#27). */
  onNickMenu?: (nick: string) => void;
}

/** Memoized: only re-renders when this buffer's user list, the nick, the handler or the theme changes. */
export const Nicklist = memo(function Nicklist({
  width,
  users,
  myNick,
  myAway,
  casemapping,
  onSelectUser,
  onNickMenu,
}: NicklistProps) {
  const bar = useBarRows();
  const themeVersion = useThemeVersion();
  const myKey = nameKey(myNick, casemapping);
  const nickRoom = nicklistNickRoom(width);
  const { people, bots } = splitBots(users);
  const row = (u: NickEntry) => {
    const isSelf = nameKey(u.nick, casemapping) === myKey;
    return (
      <NickRow
        key={u.nick}
        nick={u.nick}
        room={nickRoom}
        prefix={u.prefix}
        isSelf={isSelf}
        away={u.away === true || (isSelf && myAway)}
        onSelectUser={onSelectUser}
        onNickMenu={onNickMenu}
        themeVersion={themeVersion}
      />
    );
  };

  return (
    <box
      flexDirection="column"
      width={width}
      height="100%"
      backgroundColor={theme.bgNicklist}
    >
      <box
        {...bar}
        paddingLeft={HEADER_PAD_LEFT}
        paddingRight={HEADER_PAD_RIGHT}
        backgroundColor={theme.bgNicklist}
      >
        <text fg={theme.fgMuted}>
          <strong>{nicklistHeader(people.length)}</strong>
        </text>
      </box>

      <scrollbox
        flexGrow={1}
        scrollX={false}
        style={scrollboxStyle(theme.bgNicklist)}
      >
        <box flexDirection="column" paddingBottom={1}>
          {people.length === 0 ? (
            <box paddingLeft={2}>
              <text fg={theme.fgDim}>No users</text>
            </box>
          ) : (
            people.map(row)
          )}
          {bots.length > 0 && (
            // The bots, under the people (#378): one blank row, then their own header. It
            // scrolls with the rows: pinned under USERS, it would take a row from the
            // people in every channel with a bot. Ops bots sort here too, not with the ops.
            <box paddingTop={1} paddingLeft={HEADER_PAD_LEFT} paddingRight={HEADER_PAD_RIGHT}>
              <text fg={theme.fgMuted}>
                <strong>{botsHeader(bots.length)}</strong>
              </text>
            </box>
          )}
          {bots.map(row)}
        </box>
      </scrollbox>
    </box>
  );
});

interface NickRowProps {
  nick: string;
  /** The cells the nick gets: a longer nick is cut. */
  room: number;
  prefix: string;
  isSelf: boolean;
  /** Away: the nick shows in the dim color. */
  away: boolean;
  onSelectUser: (nick: string) => void;
  onNickMenu?: (nick: string) => void;
  /** Only here so that a new theme renders the row again. */
  themeVersion: number;
}

/**
 * Memoized: a join or quit in a channel with thousands of users renders only
 * the rows that changed, not every row.
 */
const NickRow = memo(function NickRow({ nick, room, prefix, isSelf, away, onSelectUser, onNickMenu }: NickRowProps) {
  return (
    <Clickable
      height={1}
      paddingLeft={ROW_PAD}
      paddingRight={ROW_PAD}
      backgroundColor={theme.bgNicklist}
      hoverColor={theme.bgRowHover}
      onMouseDown={(event) => {
        if (isMenuPress(event)) onNickMenu?.(nick);
        // A left-click on your own nick does nothing.
        else if (event.button === MouseButton.LEFT && !isSelf) onSelectUser(nick);
      }}
    >
      <text>
        <span fg={prefixColor(prefix)}>{prefix || NO_PREFIX}</span>
        <span fg={away ? theme.fgDim : isSelf ? theme.accent : nickColor(nick)}>
          {isSelf ? <strong>{truncate(nick, room)}</strong> : truncate(nick, room)}
        </span>
      </text>
    </Clickable>
  );
});
