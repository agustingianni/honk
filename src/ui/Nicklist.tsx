import { MouseButton } from "@opentui/core";
import { memo } from "react";
import { type Casemapping, nameKey } from "../irc/names.ts";
import { nickColor, prefixColor, theme, useThemeVersion } from "../theme.ts";
import type { BufferState, NickEntry } from "../types.ts";
import { Clickable } from "./Clickable.tsx";
import { botMark, cellWidth, useBarRows, nickRoomAfter, scrollboxStyle, truncate } from "./display.ts";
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

/** The text of the user list header. */
function nicklistHeader(count: number): string {
  return `USERS (${count})`;
}

/** The cells a nick gets in a user list `width` cells wide. */
export function nicklistNickRoom(width: number): number {
  return width - NICK_ROW_CHROME;
}

/**
 * The cells of the user list: the longest nick in the channel, or the header
 * with its padding, between NICKLIST_MIN and NICKLIST_MAX.
 */
export function nicklistWidth(users: readonly NickEntry[]): number {
  let need = HEADER_PAD_LEFT + cellWidth(nicklistHeader(users.length)) + HEADER_PAD_RIGHT;
  for (const u of users) need = Math.max(need, NICK_ROW_CHROME + cellWidth(botMark(u)) + cellWidth(u.nick));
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
          <strong>{nicklistHeader(users.length)}</strong>
        </text>
      </box>

      <scrollbox
        flexGrow={1}
        scrollX={false}
        style={scrollboxStyle(theme.bgNicklist)}
      >
        <box flexDirection="column" paddingBottom={1}>
          {users.length === 0 ? (
            <box paddingLeft={2}>
              <text fg={theme.fgDim}>No users</text>
            </box>
          ) : (
            users.map((u) => {
              const isSelf = nameKey(u.nick, casemapping) === myKey;
              return (
                <NickRow
                  key={u.nick}
                  nick={u.nick}
                  room={nickRoom}
                  mark={botMark(u)}
                  prefix={u.prefix}
                  isSelf={isSelf}
                  away={u.away === true || (isSelf && myAway)}
                  onSelectUser={onSelectUser}
                  onNickMenu={onNickMenu}
                  themeVersion={themeVersion}
                />
              );
            })
          )}
        </box>
      </scrollbox>
    </box>
  );
});

interface NickRowProps {
  nick: string;
  /** The cells the nick and its mark get: a longer nick is cut. */
  room: number;
  /** The bot mark before the nick, or "". */
  mark: string;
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
const NickRow = memo(function NickRow({ nick, room, mark, prefix, isSelf, away, onSelectUser, onNickMenu }: NickRowProps) {
  const nickRoom = nickRoomAfter(mark, room);
  return (
    <Clickable
      height={1}
      paddingLeft={ROW_PAD}
      paddingRight={ROW_PAD}
      backgroundColor={theme.bgNicklist}
      hoverColor={theme.bgRowHover}
      onMouseDown={(event) => {
        if (event.button === MouseButton.RIGHT) onNickMenu?.(nick);
        // A left-click on your own nick does nothing.
        else if (event.button === MouseButton.LEFT && !isSelf) onSelectUser(nick);
      }}
    >
      <text>
        <span fg={prefixColor(prefix)}>{prefix || NO_PREFIX}</span>
        {mark && <span fg={theme.fgDim}>{mark}</span>}
        <span fg={away ? theme.fgDim : isSelf ? theme.accent : nickColor(nick)}>
          {isSelf ? <strong>{truncate(nick, nickRoom)}</strong> : truncate(nick, nickRoom)}
        </span>
      </text>
    </Clickable>
  );
});
