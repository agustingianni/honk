import type { BoxRenderable, Renderable, ScrollBoxRenderable } from "@opentui/core";
import { optionKeyHint } from "../optionKeyHint.ts";
import { keyOr } from "../keys.ts";
import { usePaste, useRenderer, useTerminalDimensions } from "@opentui/react";
import { useKeys } from "./useKeys.ts";
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import {
  casemappingOf,
  isUserSender,
  sameNick,
  STATUS_BUFFER,
} from "../irc/names.ts";
import { type Casemapping, DEFAULT_CASEMAPPING, nameKey } from "../irc/protocol/casemapping.ts";
import { hasBuffer } from "../irc/buffers.ts";
import { type ChannelList, isLoading } from "../irc/channelList.ts";
import { holdsPassword, joinOnEnterText, kickedText } from "../irc/commands.ts";
import { isTalkKind } from "../irc/readMarker.ts";
import { nickColor, theme, useThemeVersion } from "../theme.ts";
import type { BufferState, ChatMessage, JoinPartMode, ModeSyntax, NickEntry, ServerState } from "../types.ts";
import { Clickable, isMenuPress, isPlainClick, LinkArea, NameText, type NameActions } from "./Clickable.tsx";
import { type Completion, getCompletions, wordAt } from "./completion.ts";
import { EMOJI } from "./emoji.ts";
import { COMPLETION_ROWS, CompletionList } from "./CompletionList.tsx";
import { InputHint } from "./CommandHint.tsx";
import type { ChatInputRenderable } from "./ChatInput.ts";
// Registers <chatInput>.
import "./ChatInput.ts";
import { dayLabel, sameDay } from "./dayDivider.ts";
import { type Draft, Drafts } from "./drafts.ts";
import { type FeedRow, feedRows, quietEvents, rowIndexWith, runGlyph, runText } from "./eventRuns.ts";
import { borderProps, botMark, cellWidth, useBarRows, nickRoomAfter, inputColors, noticeLabel, scrollboxStyle, scrollHitIntoView, truncate, usersCount } from "./display.ts";
import { type DividerMark, dividers } from "./dividers.ts";
import { type FeedWindow, feedWindow, growAbove, growBelow, windowRows } from "./feedWindow.ts";
import { colorRanges, FormattedText, type FormattedSegment, LinkedText, parseIrcText, plainSegments, Segments, underlineRange } from "./format.tsx";
import { namesIn } from "./nameAt.ts";
import { glyphs } from "./glyphs.ts";
import { ImageLinkLines, useImageLinks } from "./ImagePreview.tsx";
import { PasteDialog } from "./PasteDialog.tsx";
import type { Frames } from "./smoothScroll.ts";
import { useSmoothScroll } from "./useSmoothScroll.ts";
import { hasText } from "./useSelectionCopy.ts";
import { modeSegments } from "./modeLine.ts";
import { SETTINGS } from "../settings.ts";
import { andList } from "../notify.ts";
import { chatBodyRoom, measureNickColumn, type NickMeasure, nickColumnInPane } from "./panelWidths.ts";
import { chatTime, chatTimeWidth } from "./timeFormat.ts";
import { useGrowingWidth, type WidthMemory } from "./useGrowingWidth.ts";

interface ChatPaneProps {
  server: ServerState | undefined;
  buffer: BufferState | undefined;
  inputFocused: boolean;
  paneWidth: number;
  /** Enter on a line. "refused": honk sent nothing and said why, so the input keeps the line (#420). */
  onSubmit: (value: string) => "refused" | void;
  /** A paste of several lines: each line is sent as its own message. */
  onPasteLines: (lines: string[]) => void;
  /**
   * The input holds `text` now, after a change you typed: not one honk made, such as
   * the input cleared by Enter. Down putting a draft away counts as yours. For your
   * typing notices (#190).
   */
  onTyped?: (text: string) => void;
  /**
   * For a paste that asks first: the number of messages it goes out as. Undefined
   * sends it at once. App asks above the "pasteConfirmLines" config key.
   */
  confirmPaste?: (lines: string[]) => number | undefined;
  /** A click on a nick: open a DM with them, as in the nick list. */
  onSelectUser: (nick: string) => void;
  /** A right-click on a sender's nick: the omnibox with the nick's actions (#27). */
  onNickMenu?: (nick: string) => void;
  /** A right-click on a channel name in a message: its actions, or Join it (#497). */
  onChannelMenu?: (channel: string) => void;
  /** A click on a channel name in a message: join it, or switch to it. */
  onJoinChannel: (channel: string) => void;
  /**
   * Tab on a "#" word: loads the server's Channel list when it has none (see
   * IrcManager.requestChannelList, `ifMissing`) and returns it as it is now. Its
   * channels, or a LIST that loads them, then come as `server.channelList`.
   */
  onCompleteChannel?: () => ChannelList | undefined;
  /** A plain click on a link in a message or the topic. Left out, a click opens nothing. */
  onOpenLink?: (href: string) => void;
  /**
   * The view reached the top of the Buffer: load older Lines from the Log. Returns how
   * many came.
   */
  onLoadOlder?: () => number;
  /**
   * A key typed into the empty input was what a Mac terminal types for one of honk's
   * Option keys, such as "\u00ac" for Option+L: `hint` says so. See optionKeyHint.
   */
  onOptionHint?: (hint: string) => void;
  /** The most cells the nick column takes, from the "nickColumnMax" config key. 16 when left out. */
  nickColumnMax?: number;
  /** Keeps the widest nick column while the pane is unmounted. See useNickColumn. */
  nickColumnMemory?: WidthMemory;
  /** The unsent text of each buffer, kept while the pane is unmounted. Its own store when left out. */
  drafts?: Drafts;
  /** Which join, part and quit lines show, from the "joinPart" config key. "all" when left out. */
  joinPart?: JoinPartMode;
  /** Whether the nicks and channel names in a message get their colors, from the "colorNamesInText" config key. */
  colorNamesInText?: boolean;
  /**
   * A search hit opened here (#119): its Line is highlighted and scrolled into view,
   * each time a new object comes, also for the same Line again. Esc calls `onBack`.
   */
  jump?: { readonly lineId: string; readonly onBack: () => void };
  /** For a test: see useSmoothScroll. */
  scrollFrames?: Frames;
  ref?: Ref<ChatPaneHandle>;
}

/** What App asks of the pane, for Ctrl+C. */
export interface ChatPaneHandle {
  /** Clears the input and keeps its text for Up. False when the input was empty. */
  putAway: () => boolean;
}

const NO_USERS: NickEntry[] = [];
const NO_MESSAGES: ChatMessage[] = [];
/** The renderable id of the box that shows a Line, to scroll to it. */
export const rowId = (messageId: string) => `row-${messageId}`;
const GROUP_WINDOW_MS = 5 * 60_000;
/** Lines per Shift+Up / Shift+Down. */
const SHIFT_SCROLL_LINES = 3;
/** The columns left of the prompt in the input bar. */
const INPUT_BAR_PADDING = 2;
/** The columns right of the input in the input bar. */
const INPUT_BAR_PADDING_RIGHT = 2;
/** Between the prompt label ("libera/#honk") and the text you type. */

/**
 * Who is typing, as the input row shows it (#190):
 *
 *   ["alice"]                 -> "alice is typing"
 *   ["alice", "bob"]          -> "alice and bob are typing"
 *   ["alice", "bob", "carol"] -> "alice, bob and carol are typing"
 *   four or more              -> "4 people are typing"
 */
export function typingText(nicks: readonly string[]): string {
  if (nicks.length === 1) return `${nicks[0]} is typing`;
  return nicks.length > 3 ? `${nicks.length} people are typing` : `${andList(nicks)} are typing`;
}

/** The longest line the input holds. Tab leaves out a match that would make it longer. */
const INPUT_MAX_LENGTH = 1000;
/** The most rows a long line takes in the input. A longer one scrolls in it. */
const INPUT_MAX_ROWS = 5;

/** What Tab completes: the input as typed, and the cursor in it as a UTF-16 index. */
type TypedText = { typed: string; cursor: number };

/** True when the word Tab completes is a channel name ("#ru"). */
function isChannelWord({ typed, cursor }: TypedText): boolean {
  return wordAt(typed, cursor).word.startsWith("#");
}

/**
 * The open list of Tab completions. The selected match is in the input, so Tab, Shift+Tab,
 * Up and Down change the input as they move. Typing goes on from the match and closes
 * the list, Enter closes it and keeps the match (as in zsh and fish: a second Enter
 * sends), and Esc puts back what you typed.
 *
 *   al<Tab>    input "alan: "    list: > alan, alice, kalle
 *   <Tab>      input "alice: "   list: alan, > alice, kalle
 *   <Esc>      input "al"
 *
 * An emoji list works as in Slack (see `preview`). It opens by itself after ":" and two
 * letters at the start of a word, and only shows the matches: the input keeps your text,
 * typing filters the list again, and Tab or Enter puts the selected emoji in.
 *
 *   :th        input ":th"       list: > thumbsup, thumbsdown, thinking
 *   u<Down>    input ":thu"      list: thumbsup, > thumbsdown
 *   <Enter>    input "👎 "
 */
interface TabCompletion extends TypedText {
  /** The matches for `typed`, best first. */
  matches: Completion[];
  /**
   * The selected match, which is in the input. With no matches yet (the channel list is
   * loading), the input holds `typed`, and the best match goes in when it comes.
   */
  index: number;
  // `typed`: the input before a match went in, and `cursor` in it. Esc puts both back.
  /** The Buffer the matches came from. Another Buffer shown closes the list. */
  bufferKey: string;
  /**
   * The selected match is only shown, not in the input, which holds what you typed. Tab
   * and Enter put it in. For emoji, whose shortcode you may still be typing.
   */
  preview?: boolean;
}

/**
 * True when Tab shows `matches` without putting one in (see TabCompletion.preview): they
 * are emoji, and the word is not a whole shortcode, as ":tada:" is with its closing colon.
 */
function previews(matches: readonly Completion[], at: TypedText): boolean {
  if (matches[0]?.kind !== "emoji") return false;
  const { word } = wordAt(at.typed, at.cursor);
  return !(matches.length === 1 && word.length > 2 && word.endsWith(":"));
}

/** The letters after ":" that open the emoji list by itself, as in Slack: ":th", not ":)". */
const EMOJI_LIST_AFTER = 2;

/**
 * The word at the cursor when you are typing a shortcode at its end: ":thu", with at
 * least EMOJI_LIST_AFTER letters after the ":". Else undefined. See TabCompletion.
 */
function typingShortcode({ typed, cursor }: TypedText): ReturnType<typeof wordAt> | undefined {
  const at = wordAt(typed, cursor);
  if (at.before.length + at.word.length !== cursor) return undefined;
  return at.word.startsWith(":") && at.word.length > EMOJI_LIST_AFTER ? at : undefined;
}

/**
 * `typed` with the whole shortcode the cursor just closed turned into its emoji, as in
 * Slack: "yay :tada:" -> "yay 🎉". Undefined when the word is not one.
 */
function closedShortcode(at: TypedText): Draft | undefined {
  const word = typingShortcode(at);
  if (!word || !/^:[^:]+:$/.test(word.word)) return undefined;
  const emoji = EMOJI.get(word.word.slice(1, -1).toLowerCase());
  if (!emoji) return undefined;
  const head = word.before + emoji;
  return { text: head + word.after, cursor: head.length };
}

/** True when more matches are on their way: the word is a channel name and `list` is loading. */
function listComing(at: TypedText, list: ChannelList | undefined): boolean {
  return isChannelWord(at) && isLoading(list);
}

/** True when the list shows: it has matches, or more are coming (see listComing). */
function completionShown(
  c: TabCompletion | null,
  bufferKey: string,
  list: ChannelList | undefined,
): c is TabCompletion {
  return c !== null && c.bufferKey === bufferKey && (c.matches.length > 0 || listComing(c, list));
}

/**
 * The column of the input where the word Tab completes starts. The text before the word
 * is the same in the match as in what you typed, so the word starts at the same place.
 * Before the input is drawn, the width of the text before the word.
 */
function wordColumn(input: ChatInputRenderable | null, { typed, cursor }: TypedText): number {
  const before = wordAt(typed, cursor).before;
  return input ? input.columnOf(before.length) : cellWidth(before);
}

/** The line under the matches while the channel list loads: "loading channels... 1,834". */
function loadingNote(list: ChannelList): string {
  const count = list.received > 0 ? ` ${list.received.toLocaleString("en-US")}` : "";
  return `loading channels${glyphs.ellipsis}${count}`;
}

/** True when the view shows the last row of `sb`. */
function isAtBottom(sb: ScrollBoxRenderable): boolean {
  return sb.scrollTop + sb.viewport.height >= sb.scrollHeight - 1;
}

/**
 * True when the view is all the way down, where the scrollbox follows new rows. Unlike
 * isAtBottom, one row above the end is not: there the scrollbox doesn't follow, so the
 * drawn rows must stay (see the anchor in ChatPane).
 */
function isAtEnd(sb: ScrollBoxRenderable): boolean {
  return sb.scrollTop + sb.viewport.height >= sb.scrollHeight;
}

/**
 * The day label of the top visible Line in `sb`, or null when it is from today.
 * `rows` holds one box per row of `feed`, in order, after at most a notice above them.
 */
function dayOfTopLine(
  sb: ScrollBoxRenderable,
  rows: BoxRenderable | null,
  feed: readonly FeedRow[],
): string | null {
  if (!rows || feed.length === 0) return null;
  // Boxes by index: getRenderable(id) looks through every child.
  const boxes = rows.getChildren();
  const first = boxes.findIndex((box) => box.id === rowId(feed[0]!.line.id));
  if (first === -1) return null;
  // The first row whose box (its dividers and the Line) ends below the top of the
  // viewport. Boxes are in order, so a binary search finds it among thousands.
  let lo = 0;
  let hi = feed.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const box = boxes[first + mid];
    if (box && box.y + box.height > sb.viewport.y) hi = mid;
    else lo = mid + 1;
  }
  const line = feed[lo]?.line;
  if (!line) return null;
  const now = new Date();
  const time = new Date(line.timestamp);
  return sameDay(time, now) ? null : dayLabel(time, now);
}

/** Lines that the "new messages below" bar counts. */
function isChatLine(m: ChatMessage): boolean {
  return isTalkKind(m.kind) && !m.isSelf;
}

/**
 * The cells of the nick column for `messages` in a chat pane `paneWidth` cells
 * wide. It only grows while the same `key` (a buffer) is on screen, so the lines
 * do not move left and right as people with long nicks come and go. A new key
 * starts over. With `memory`, the width also survives an unmount of the pane,
 * such as while a Context view is open.
 */
export function useNickColumn(
  key: string,
  messages: readonly ChatMessage[],
  max: number,
  paneWidth: number,
  memory?: WidthMemory,
): number {
  // The theme version changes with the width method, and then nicks are measured again.
  const themeVersion = useThemeVersion();
  // A new buffer, max, or theme version measures all Lines again; otherwise only the new ones.
  // The ref is written during render. A render React throws away is still safe: the next
  // measure only skips Lines that the thrown-away one measured.
  const measure = useRef<{ key: string; last: NickMeasure } | null>(null);
  const measureKey = `${key}:${max}:${themeVersion}`;
  const fitted = useMemo(() => {
    const prev = measure.current?.key === measureKey ? measure.current.last : null;
    const last = measureNickColumn(prev, messages, max);
    measure.current = { key: measureKey, last };
    return last.width;
  }, [messages, max, measureKey]);
  // The width kept from the old measure may be too wide, so a new theme version starts over.
  return nickColumnInPane(useGrowingWidth(`${key}:${themeVersion}`, fitted, max, memory), paneWidth);
}

/**
 * A rule with a label in the middle, such as " new ". Each half holds a full
 * pane width of dashes, and flex layout clips them, so the rule fits whatever
 * width the feed has, with or without its scrollbar. Each half keeps at least
 * one dash.
 */
function Divider({ label, color, paneWidth }: { label: string; color: string; paneWidth: number }) {
  const half = (
    <text flexGrow={1} flexShrink={1} flexBasis={0} minWidth={1} wrapMode="none" fg={color}>
      {glyphs.rule.repeat(Math.max(1, paneWidth))}
    </text>
  );
  return (
    <box flexDirection="row" paddingLeft={1} paddingRight={1}>
      {half}
      <text flexShrink={0} fg={color}>
        <strong>{` ${label} `}</strong>
      </text>
      {half}
    </box>
  );
}

/** The dividers above a Line, or after the last one, with a blank line above and below them. */
export function Dividers({ marks, paneWidth }: { marks: readonly DividerMark[]; paneWidth: number }) {
  if (marks.length === 0) return null;
  return (
    <box flexDirection="column" marginTop={1} marginBottom={1}>
      {marks.map((mark) => (
        <Divider
          key={mark.kind}
          label={mark.label}
          color={mark.kind === "new" ? theme.red : theme.fgMuted}
          paneWidth={paneWidth}
        />
      ))}
    </box>
  );
}

/**
 * One chat line: time, the label in a column `nickWidth` cells wide, the gutter, then the body.
 * Memoized because message objects keep their identity across store updates,
 * so typing or a new line only renders the rows that changed.
 */
export const MessageRow = memo(function MessageRow({
  msg,
  grouped,
  highlightMentions,
  names,
  colorNames = false,
  nicksKnown = false,
  highlighted = false,
  nickWidth,
  eventGlyph,
  modeSyntax,
  myNick,
  casemapping = DEFAULT_CASEMAPPING,
}: {
  msg: ChatMessage;
  grouped: boolean;
  /** The cells of the nick column. See useNickColumn. */
  nickWidth: number;
  /** False in a DM: every line there is to you, so painting each one adds nothing. */
  highlightMentions: boolean;
  /** What a click on a name does. None in a Context view: there no name opens anything. */
  names?: NameActions;
  /** Draw the nicks and channel names in the text in their colors. Needs `names` to find them. */
  colorNames?: boolean;
  /**
   * Whether the user list holds someone other than you, so the nicks in the text can be
   * found. When it turns true (the NAMES reply came in), the rows color their nicks.
   */
  nicksKnown?: boolean;
  /** The search hit in a Context view. */
  highlighted?: boolean;
  /** For a folded run of Events: the glyph of its first kind, in place of the one of `msg.kind`. */
  eventGlyph?: string;
  /** What the server's MODE lines mean, to color a mode change. */
  modeSyntax?: ModeSyntax;
  /** Your nick, in the accent color in a mode change, and how the server compares nicks. */
  myNick?: string;
  casemapping?: Casemapping;
}) {
  const themeVersion = useThemeVersion(); // re-render when the theme changes
  const mention = highlightMentions && Boolean(msg.isMention);
  const sender = msg.from ?? "";
  const senderColor = msg.isSelf ? theme.accent : nickColor(sender);
  // A line you sent that the server hasn't confirmed yet (or never will) is dimmed.
  const unconfirmed = msg.delivery !== undefined;
  // A bot's message or notice: its mark takes cells of the nick column.
  const mark = msg.kind === "message" || msg.kind === "notice" ? botMark(msg) : "";
  const nickRoom = nickRoomAfter(mark, nickWidth);
  let label: ReactNode;
  let labelFg: string;
  // What people write (messages, actions, notices) is parsed into segments, so
  // the names in it can be found and underlined. So is a system line with clickable
  // names, such as an invite. Other lines are a plain body.
  const parsed = useMemo<FormattedSegment[] | undefined>(
    () =>
      msg.kind === "message" || msg.kind === "action" || msg.kind === "notice"
        ? // A draft/multiline message keeps its line breaks: a pasted code block keeps its shape.
          parseIrcText(msg.text, { lineBreaks: true })
        : msg.kind === "system" && msg.clickableNames
          ? plainSegments(msg.text)
          : undefined,
    [msg.kind, msg.text, msg.clickableNames, themeVersion],
  );
  const segments = useMemo(() => {
    if (!parsed) return undefined;
    let shown = parsed;
    // The nicks and channel names in the text, in their colors. Not on a line the server
    // has not confirmed: all of it stays dimmed. A nick is found when the row is drawn,
    // so one who joins later does not color older lines. Until the user list holds
    // someone, only channels are colored (see nicksKnown).
    // A system line with clickable names, such as an invite, always colors them: the
    // color is how you see that "#secret" in it is a link.
    const color = colorNames || msg.clickableNames;
    if (color && names && !unconfirmed) {
      const findNick = nicksKnown ? names.findNick : () => undefined;
      const ranges = namesIn(parsed.map((seg) => seg.text).join(""), findNick).map(({ kind, name, start, end }) => ({
        start,
        end,
        fg: kind === "nick" ? nickColor(name) : theme.accent,
      }));
      shown = colorRanges(parsed, ranges);
    }
    // The sender is a name in the text too: "* alice waves" opens a DM with alice.
    return msg.kind === "action" ? [{ text: `${sender} `, fg: senderColor }, ...shown] : shown;
  }, [parsed, msg.kind, msg.clickableNames, sender, senderColor, names, colorNames, nicksKnown, unconfirmed]);
  // The image links get a placeholder line each, from the segments parsed above.
  const imageHrefs = useImageLinks(msg.text, segments);
  let textFg = theme.fgPrimary;
  let body: ReactNode = null;
  let bg: string | undefined;
  // The sender of a message, when a click on the nick opens a DM with them.
  let clickableNick: string | undefined;

  switch (msg.kind) {
    case "message":
      label = <strong>{truncate(sender, nickRoom)}</strong>;
      labelFg = senderColor;
      if (!msg.isSelf && isUserSender(sender)) clickableNick = sender;
      bg = mention ? theme.bgMention : theme.bgBase;
      textFg = unconfirmed ? theme.fgMuted : mention ? theme.fgBright : theme.fgPrimary;
      break;
    case "action":
      label = "*";
      labelFg = theme.accentAlt;
      bg = mention ? theme.bgMention : theme.bgBase;
      textFg = unconfirmed ? theme.fgMuted : theme.accentAlt;
      break;
    case "notice":
      label = truncate(noticeLabel(msg.from), nickRoom);
      labelFg = theme.yellow;
      textFg = theme.yellow;
      break;
    case "error":
      label = "!";
      labelFg = theme.red;
      body = <LinkedText text={msg.text} fg={theme.red} />;
      break;
    default: {
      // join, part, system
      label = eventGlyph ?? (msg.kind === "join" ? glyphs.join : msg.kind === "part" ? glyphs.part : glyphs.system);
      labelFg = theme.fgDim;
      // For a system line with clickable names, drawn from its segments.
      textFg = msg.kind === "system" ? theme.fgSecondary : theme.fgMuted;
      body = msg.modeChange ? (
        <Segments
          segments={modeSegments(msg.modeChange.by, msg.modeChange.args, modeSyntax, (n) =>
            sameNick(n, myNick, casemapping),
          )}
          defaultFg={theme.fgSecondary}
          forceItalic={false}
        />
      ) : (
        // Server text (the MOTD, a quit reason) can hold formatting codes and links.
        <LinkedText text={msg.text} fg={textFg} />
      );
    }
  }

  if (highlighted) {
    bg = theme.bgOverlaySel;
    // Plain text is too faint on the selection in some themes: bright, as in the omnibox (#73).
    if (textFg === theme.fgPrimary) textFg = theme.fgBright;
  }

  // After the message, so its words are not names.
  const notSent = msg.delivery === "failed" && <span fg={theme.red}> (not sent)</span>;

  // Two columns, so a long body wraps inside its own column and the gutter line
  // continues down beside it.
  return (
    <box
      width="100%"
      flexDirection="row"
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={bg}
    >
      {/*
        The time with its space, then the nick column with its space. The message body
        starts after this. The spaces are text, so a drag from the time copies
        "14:02 kai hello" (OpenTUI joins the pieces of one row with nothing between).
      */}
      <box width={chatTimeWidth() + nickWidth + 1} flexShrink={0} flexDirection="row">
        {grouped ? null : (
          <>
            <text fg={theme.fgMuted}>{chatTime(new Date(msg.timestamp))}</text>
            {/* Yoga right-aligns the nick, measuring cells as the terminal does. */}
            <box width={nickWidth + 1} flexDirection="row" justifyContent="flex-end">
              {clickableNick && names ? (
                <NickLabel
                  nick={clickableNick}
                  width={nickRoom}
                  mark={mark}
                  color={labelFg}
                  onSelect={names.openNick}
                  onMenu={names.nickMenu}
                />
              ) : (
                <text fg={labelFg}>
                  {mark && <span fg={theme.fgDim}>{mark}</span>}
                  {label}{" "}
                </text>
              )}
            </box>
          </>
        )}
      </box>
      <box
        flexGrow={1}
        flexShrink={1}
        paddingLeft={1}
        {...borderProps("single", ["left"])}
        borderColor={theme.gutter}
      >
        {segments && names ? (
          <NameText names={names} namesEnd={segments.reduce((n, seg) => n + seg.text.length, 0)}>
            {(hovered) => (
              <>
                <Segments
                  segments={hovered ? underlineRange(segments, hovered) : segments}
                  defaultFg={textFg}
                  forceItalic={msg.kind === "action"}
                />
                {notSent}
              </>
            )}
          </NameText>
        ) : segments ? (
          <text>
            <Segments segments={segments} defaultFg={textFg} forceItalic={msg.kind === "action"} />
          </text>
        ) : (
          <text>
            {body}
            {notSent}
          </text>
        )}
        {imageHrefs.length > 0 && <ImageLinkLines links={imageHrefs} lineId={msg.id} />}
      </box>
    </box>
  );
});

/**
 * A sender's nick in the chat log. It is underlined under the mouse, and a
 * click opens a DM with them. It opens on mouse up, and only for a plain
 * click, so a drag that starts on the nick still selects text to copy. A
 * right-click opens their actions (`onMenu`) on mouse down: the right button
 * starts no selection.
 */
function NickLabel({
  nick,
  width,
  mark,
  color,
  onSelect,
  onMenu,
}: {
  nick: string;
  /** The cells the nick gets: a longer nick is cut. */
  width: number;
  /** The bot mark before the nick, or "". See botMark. */
  mark: string;
  color: string;
  onSelect: (nick: string) => void;
  onMenu?: (nick: string) => void;
}) {
  const renderer = useRenderer();
  const shown = truncate(nick, width);
  return (
    <Clickable
      onMouseDown={(event) => {
        if (isMenuPress(event)) onMenu?.(nick);
      }}
      onMouseUp={(event) => {
        if (isPlainClick(renderer, event)) onSelect(nick);
      }}
    >
      {(hovered) => (
        <text>
          {mark && <span fg={theme.fgDim}>{mark}</span>}
          <span fg={color}>
            <strong>{hovered ? <u>{shown}</u> : shown}</strong>
          </span>{" "}
        </text>
      )}
    </Clickable>
  );
}

export function ChatPane({
  server,
  buffer,
  inputFocused,
  paneWidth,
  onSubmit,
  onPasteLines,
  onTyped,
  confirmPaste,
  onSelectUser,
  onNickMenu,
  onChannelMenu,
  onJoinChannel,
  onCompleteChannel,
  onOpenLink,
  onLoadOlder,
  onOptionHint,
  nickColumnMax = SETTINGS.nickColumnMax.default,
  nickColumnMemory,
  drafts,
  joinPart = SETTINGS.joinPart.default,
  colorNamesInText = SETTINGS.colorNamesInText.default,
  jump,
  scrollFrames,
  ref,
}: ChatPaneProps) {
  const bar = useBarRows();
  const inputRef = useRef<ChatInputRenderable>(null);
  const chatFeed = useRef<FeedHandle>(null);
  const [inputValue, setInputValue] = useState("");
  // A big paste that waits for Enter (send) or Esc (drop); see usePaste. `typed`: what
  // the input held before it, which Esc gives back.
  const [pendingPaste, setPendingPaste] = useState<{ lines: string[]; messages: number; typed: string } | null>(null);
  const casemapping = casemappingOf(server);

  // Tab completion: the open list of matches. The ref is for the key handler, the state
  // draws the list.
  const completionRef = useRef<TabCompletion | null>(null);
  const [completion, setCompletionState] = useState<TabCompletion | null>(null);
  const setCompletion = (next: TabCompletion | null) => {
    completionRef.current = next;
    setCompletionState(next);
  };
  // Up/Down sent-message history
  const historyRef = useRef<string[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const draftRef = useRef<string>("");
  /** Adds `line` to the end of the Up/Down history, the newest 100 lines. */
  const remember = (line: string) => {
    const hist = historyRef.current;
    if (hist[hist.length - 1] === line) return;
    hist.push(line);
    if (hist.length > 100) hist.shift();
  };
  // Guard so programmatic inputRef.current.value updates don't reset completion/history
  const programmaticRef = useRef(false);
  /** A paste went into the input since the last key press: it opens no emoji list. */
  const pastedRef = useRef(false);
  /** The word you closed an emoji list on with Esc, at its start: typing on in it does not open it again. */
  const dismissedRef = useRef<{ start: number; word: string } | null>(null);

  /**
   * Puts `next` in the input, as no typing does: handleInput does not see it. The cursor
   * goes to `cursor`, a UTF-16 index, or else to the end.
   */
  const putInInput = (next: string, cursor = next.length) => {
    programmaticRef.current = true;
    setInputValue(next);
    const input = inputRef.current;
    if (input) {
      input.value = next;
      // Also when the text did not change, which leaves the cursor where it was.
      input.cursorOffset = input.editBuffer.stringIndexToCellOffset(cursor);
    }
    programmaticRef.current = false;
  };
  /** Puts `next` in the input. The completion list closes: its matches were for the old text. */
  const setInputText = (next: string, cursor?: number) => {
    setCompletion(null);
    putInInput(next, cursor);
  };
  /**
   * The text you are writing, and its cursor: what the input holds. On a line from the
   * history that you did not edit, the text you had before Up. While a big paste waits,
   * the text you had before it.
   */
  const unsent = (): Draft => {
    if (pendingPaste) return { text: pendingPaste.typed, cursor: pendingPaste.typed.length };
    if (historyIdxRef.current !== -1) return { text: draftRef.current, cursor: draftRef.current.length };
    const text = inputRef.current?.value ?? inputValue;
    return { text, cursor: inputCursor(text) };
  };
  /**
   * Clears the input and puts what you were typing into the Up/Down history, so Up
   * brings it back. A password never goes in the history. On a line from the history,
   * not edited, the line stays where it is, and the text you had before Up goes in.
   * A big paste that waits is dropped, as by Esc. False when the input was empty.
   *
   *   "half a thought" -> putAway() -> ""; Up -> "half a thought"
   */
  const putAway = (): boolean => {
    if (pendingPaste) {
      setInputText(pendingPaste.typed);
      setPendingPaste(null);
      return true;
    }
    if ((inputRef.current?.value ?? inputValue) === "") return false;
    const draft = unsent().text;
    if (draft.trim() && !holdsPassword(draft)) remember(draft);
    historyIdxRef.current = -1;
    draftRef.current = "";
    setInputText("");
    // You cleared it, as by hand: the others stop seeing you type.
    onTyped?.("");
    return true;
  };
  useImperativeHandle(ref, () => ({ putAway }));
  /** Selects match `index` of the open list and puts it in the input. */
  const selectMatch = (active: TabCompletion, index: number) => {
    setCompletion({ ...active, index });
    const match = active.matches[index]!;
    putInInput(match.line, match.cursor);
  };
  /** Where the cursor is in the input, as a UTF-16 index. */
  const inputCursor = (text: string) => {
    const input = inputRef.current;
    return input ? input.editBuffer.cellOffsetToStringIndex(input.cursorOffset) : text.length;
  };

  // The server's Channel list, which "#" words complete from. Tab may start loading it.
  const channelList = server?.channelList;
  const channelListLoading = isLoading(channelList);
  /**
   * Finds the matches of the open list again, as the channel list comes, and closes the
   * list when nothing matches and no channel list is on its way. A selected match stays
   * selected, or the best one takes its place in the input.
   */
  const refreshCompletion = () => {
    const active = completionRef.current;
    if (!active) return;
    // Only a Tab press loads the channel list, so a failed LIST is not sent again here.
    const matches = completionsOf(active, channelList);
    if (active.bufferKey !== bufferKey || (matches.length === 0 && !listComing(active, channelList))) {
      setCompletion(null);
      return;
    }
    const next = { ...active, matches };
    const selected = active.matches[active.index]?.label;
    const index = matches.findIndex((m) => m.label === selected);
    // The selected match is still there, and the input already holds it.
    if (index >= 0 || matches.length === 0) setCompletion({ ...next, index: Math.max(0, index) });
    else selectMatch(next, 0);
  };
  /** The Tab completions at `cursor` in `line` in this Buffer, with `list` for a "#" word. */
  const completionsOf = ({ typed, cursor }: TypedText, list: ChannelList | undefined) =>
    getCompletions(
      typed,
      {
        users: buffer?.users ?? [],
        messages: buffer?.messages ?? [],
        channels: (server?.bufferOrder ?? []).filter((b) => server?.buffers[b]?.kind === "channel"),
        knownChannels: list?.channels,
        myNick: server?.nick ?? "",
        casemapping,
        maxLength: INPUT_MAX_LENGTH,
      },
      cursor,
    );

  useKeys((key) => {
    if (!inputFocused) return false;
    // A key press is typing again, after a paste.
    pastedRef.current = false;
    // A big paste asks first: Enter sends it, Esc drops it, and other keys do nothing.
    if (pendingPaste) {
      if (key.name === "return" || key.name === "enter") {
        onPasteLines(pendingPaste.lines);
        setPendingPaste(null);
      } else if (key.name === "escape") {
        setInputText(pendingPaste.typed);
        setPendingPaste(null);
      }
      return true;
    }
    const current = inputRef.current?.value ?? inputValue;
    const active = completionRef.current;
    const plain = !key.meta && !key.option && !key.ctrl && !key.shift;
    if (current === "" && plain) {
      const hint = optionKeyHint(key.sequence);
      if (hint) onOptionHint?.(hint);
    }

    // The open list takes Esc, Enter, Tab, Shift+Tab, Up and Down. Other keys edit the
    // input as usual (see handleInput).
    if (completionShown(active, bufferKey, channelList)) {
      if (key.name === "escape") {
        // With no matches yet, or only shown ones, the input still holds what you typed.
        if (active.matches.length > 0 && !active.preview) putInInput(active.typed, active.cursor);
        if (active.preview) {
          const { before, word } = wordAt(active.typed, active.cursor);
          dismissedRef.current = { start: before.length, word };
        }
        setCompletion(null);
        return true;
      }
      // Enter, and Tab in an emoji list as in Slack, keeps the match and does not send:
      // "/q" Tab Enter must not run /quit.
      const picks = key.name === "return" || key.name === "enter" || (active.preview && key.name === "tab" && !key.shift);
      if (picks) {
        const shown = active.preview ? active.matches[active.index] : undefined;
        if (shown) setInputText(shown.line, shown.cursor);
        else setCompletion(null);
        return true;
      }
      let step = 0;
      if (key.name === "tab") step = key.shift ? -1 : 1;
      else if (plain && key.name === "up") step = -1;
      else if (plain && key.name === "down") step = 1;
      if (step !== 0) {
        const count = active.matches.length;
        if (count === 0) return true;
        const index = (active.index + step + count) % count;
        if (active.preview) setCompletion({ ...active, index });
        else selectMatch(active, index);
        return true;
      }
    }

    if (key.name === "escape" && jump) {
      jump.onBack();
      return true;
    }

    if (key.name === "tab") {
      if (key.shift) return false;
      // A "#" word: Tab loads the channel list when there is none (onCompleteChannel),
      // and the list waits for its matches.
      const at = { typed: current, cursor: inputCursor(current) };
      const list = isChannelWord(at) ? (onCompleteChannel?.() ?? channelList) : channelList;
      const matches = completionsOf(at, list);
      const coming = listComing(at, list);
      if (previews(matches, at)) {
        setCompletion({ ...at, matches, index: 0, bufferKey, preview: true });
      } else if (matches.length === 1 && !coming) {
        // The only match: put it in at once, with no list.
        setInputText(matches[0]!.line, matches[0]!.cursor);
      } else if (matches.length > 0) {
        selectMatch({ ...at, matches, index: 0, bufferKey }, 0);
      } else if (coming) {
        setCompletion({ ...at, matches, index: 0, bufferKey });
      }
      return true;
    }

    // Scrolling up at the top loads older Lines, also in a Buffer that fits on the
    // screen, whose scroll position never moves (see FeedHandle).
    if (key.name === "pageup" || key.name === "pagedown") {
      chatFeed.current?.slidePage(key.name === "pageup" ? -1 : 1);
      return true;
    }
    if (key.shift && (key.name === "up" || key.name === "down")) {
      chatFeed.current?.slide(key.name === "up" ? -SHIFT_SCROLL_LINES : SHIFT_SCROLL_LINES);
      return true;
    }

    // Up/Down and Ctrl+P/Ctrl+N (as in readline) walk the sent-line history. In a line
    // that wraps, they first move the cursor a row, as zsh does: Up goes to history from
    // the first row, Down from the last. A line from history wraps too, but while the
    // cursor is still at its end, where history put it, they go on walking history.
    const historyUp = (key.name === "up" && plain) || (key.ctrl && key.name === "p");
    const historyDown = (key.name === "down" && plain) || (key.ctrl && key.name === "n");
    const input = inputRef.current;
    const walking = historyIdxRef.current !== -1 && inputCursor(current) === current.length;
    if ((historyUp || historyDown) && input && !walking) {
      if (historyUp && !input.onFirstRow) {
        input.moveCursorUp();
        return true;
      }
      if (historyDown && !input.onLastRow) {
        input.moveCursorDown();
        return true;
      }
    }

    if (historyUp) {
      const hist = historyRef.current;
      if (hist.length === 0) return false;
      if (historyIdxRef.current === -1) {
        draftRef.current = inputRef.current?.value ?? inputValue;
        historyIdxRef.current = hist.length - 1;
      } else if (historyIdxRef.current > 0) {
        historyIdxRef.current -= 1;
      }
      setInputText(hist[historyIdxRef.current]!);
      return true;
    }

    if (historyDown) {
      const hist = historyRef.current;
      if (historyIdxRef.current === -1) {
        // Down on a draft puts it away, as in irssi. A password never goes in the
        // history, so Down leaves a draft with one in the input.
        if (!current.trim() || holdsPassword(current)) return false;
        return putAway();
      }
      if (historyIdxRef.current < hist.length - 1) {
        historyIdxRef.current += 1;
        setInputText(hist[historyIdxRef.current]!);
      } else {
        historyIdxRef.current = -1;
        setInputText(draftRef.current);
      }
      return true;
    }
    return false;
  });

  // A paste with line breaks: the input is one line and would glue the lines together,
  // so each line is sent as its own message. Text already typed starts the first line.
  usePaste((event) => {
    if (!inputFocused) return;
    // While honk asks about a paste, another one is ignored.
    if (pendingPaste) {
      event.preventDefault();
      return;
    }
    const text = new TextDecoder().decode(event.bytes).replace(/\r\n?/g, "\n");
    // One line goes into the input as it is: no emoji list opens for it (see handleInput).
    pastedRef.current = true;
    if (!text.includes("\n")) return;
    event.preventDefault();
    const typed = inputRef.current?.value ?? inputValue;
    const lines = (typed + text).split("\n").filter((l) => l.trim() !== "");
    setInputText("");
    // A paste of many lines asks first: everyone sees it, and it can't be taken back. A
    // paste honk would refuse goes on, so its error shows.
    const messages = confirmPaste?.(lines);
    // With no buffer there is nowhere to show the question: the paste goes on.
    if (messages !== undefined && buffer) setPendingPaste({ lines, messages, typed });
    else if (lines.length > 0) onPasteLines(lines);
    chatFeed.current?.toEnd();
  });

  const serverId = server?.id ?? "";
  const bufferName = buffer?.name ?? "";
  const bufferKey = `${serverId}:${bufferName}`;
  // The newest unsent(), for the cleanup below: its own closure would read old state.
  const unsentNow = useRef(unsent);
  unsentNow.current = unsent;
  const [ownDrafts] = useState(() => new Drafts());
  const store = drafts ?? ownDrafts;
  // Drafts are kept under the folded name, so "bob" becoming "Bob" is the same buffer.
  const draftName = nameKey(bufferName, casemapping);
  /** The buffer the input showed last, to tell a rename from a switch. */
  const shownRef = useRef<{ serverId: string; draftName: string } | null>(null);
  // Each buffer has its own input text: a switch puts the old buffer's text away and brings
  // back the new one's, so Enter never sends a line to a buffer you didn't write it for. The
  // pane unmounting (the settings, the Context view) puts it away too.
  useLayoutEffect(() => {
    // The buffer you were in is gone, and you are not in the server's own buffer: it was
    // renamed or merged, as a DM is when its nick changes. Its text stays in the input. A
    // closed buffer sends you to the server's buffer, and its text goes with it.
    const shown = shownRef.current;
    const renamed =
      shown?.serverId === serverId &&
      server !== undefined &&
      bufferName !== "" &&
      bufferName !== STATUS_BUFFER &&
      !hasBuffer(server, shown.draftName);
    const draft = store.take(serverId, renamed ? shown.draftName : draftName);
    shownRef.current = { serverId, draftName };
    historyIdxRef.current = -1;
    draftRef.current = "";
    setInputText(draft?.text ?? "", draft?.cursor);
    return () => {
      store.put(serverId, draftName, unsentNow.current());
      // A paste that waits for its answer belongs to the buffer it was pasted in: Enter in
      // another buffer must not send it there.
      setPendingPaste(null);
    };
  }, [store, serverId, draftName]);
  // The channel list came, or stopped loading, while the list is open: filter again with
  // it. The selected match stays selected.
  useEffect(() => {
    refreshCompletion();
  }, [channelList?.channels, channelListLoading]);
  const messages = buffer?.messages ?? NO_MESSAGES;
  const nickWidth = useNickColumn(bufferKey, messages, nickColumnMax, paneWidth, nickColumnMemory);

  const title = buffer ? buffer.name : STATUS_BUFFER;
  // Cut at the end to fit beside the title and the user count (2 + 2 padding,
  // the separator with a space on each side, and the count with its margin).
  // FormattedText cuts it after it parses it, so a cut link still opens the
  // whole URL.
  const usersText = buffer?.kind === "channel" ? usersCount(buffer.users) : "";
  const separator = ` ${glyphs.topicSeparator} `;
  const topicRoom =
    paneWidth - 4 - cellWidth(title) - cellWidth(separator) - (usersText ? cellWidth(usersText) + 2 : 0);
  const promptLabel = server
    ? `${server.name}/${title}`
    : title;
  /** The title, then the topic, or the day of the top visible Line while scrolled up (#250). */
  const header = (topDay: string | null) => {
    // At least 3 cells of the topic, plus the ellipsis. Scrolled up to another day,
    // the day takes the place of the topic.
    const headerDetail = topicRoom >= 3 + cellWidth(glyphs.ellipsis) ? (topDay ?? buffer?.topic ?? "") : "";
    return (
      <box
        {...bar}
        paddingLeft={2}
        paddingRight={2}
        backgroundColor={theme.bgBase}
        flexDirection="row"
        justifyContent="space-between"
      >
        <text flexShrink={1} wrapMode="none">
          <span fg={theme.accent}>
            <strong>{title}</strong>
          </span>
          {headerDetail ? (
            <>
              <span fg={theme.fgMuted}>{separator}</span>
              <FormattedText text={headerDetail} defaultFg={theme.fgMuted} maxWidth={topicRoom} />
            </>
          ) : null}
        </text>
        {buffer?.kind === "channel" && (
          <text fg={theme.fgMuted} flexShrink={0} marginLeft={2}>
            {usersText}
          </text>
        )}
      </box>
    );
  };

  // The prompt and its arrow, before the text you type. Read at each render: "ascii"
  // changes glyphs after this module loads.
  const promptArrow = ` ${glyphs.prompt} `;
  const promptWidth = cellWidth(promptLabel) + cellWidth(promptArrow);
  // Who is typing, at the right end of the input row, while the text you type leaves
  // room for it: one cell for the cursor between them.
  const typingLabel = buffer?.typing?.length ? typingText(buffer.typing) : "";
  const inputRoom = paneWidth - INPUT_BAR_PADDING - INPUT_BAR_PADDING_RIGHT - promptWidth;
  const typingFits = (width: number) => typingLabel !== "" && width + 1 + cellWidth(typingLabel) <= inputRoom;
  const typingShown = typingFits(cellWidth(inputValue));
  // The empty input's hint. In a narrow pane, who is typing takes its place.
  const placeholder = buffer?.kicked
    ? kickedText(buffer.name, "...")
    : buffer?.joinOnEnter
      ? joinOnEnterText(buffer.name, undefined, "...")
      : "Message or /help...";
  const placeholderShown = inputValue !== "" || !typingShown || typingFits(cellWidth(placeholder));

  /**
   * True when typing should open the emoji list: you are typing a shortcode (see
   * typingShortcode) that you did not close the list on with Esc.
   */
  const opensEmojiList = (at: TypedText) => {
    const word = typingShortcode(at);
    if (!word) return false;
    const dismissed = dismissedRef.current;
    if (dismissed?.start === word.before.length && word.word.startsWith(dismissed.word)) return false;
    dismissedRef.current = null;
    return true;
  };

  const handleInput = (val: string) => {
    setInputValue(val);
    if (!programmaticRef.current) {
      historyIdxRef.current = -1;
      const at = { typed: val, cursor: inputCursor(val) };
      const converted = pastedRef.current ? undefined : closedShortcode(at);
      if (converted) {
        setInputText(converted.text, converted.cursor);
        onTyped?.(converted.text);
        return;
      }
      // Typing goes on from the match in the input, and the list closes. An emoji list
      // opens, or finds its matches again for the new text, and stays open while some match.
      const active = completionRef.current;
      if (active?.preview || (!pastedRef.current && opensEmojiList(at))) {
        const matches = completionsOf(at, channelList);
        const emoji = matches[0]?.kind === "emoji";
        setCompletion(emoji ? { ...at, matches, index: 0, bufferKey, preview: true } : null);
      } else if (active) setCompletion(null);
      onTyped?.(val);
    }
  };

  const handleSubmit = (val: string) => {
    const text = val || inputValue;
    if (!text.trim()) {
      // Enter alone joins a channel from a link (see BufferState.joinOnEnter).
      if (buffer?.joinOnEnter) {
        onSubmit("");
        setInputText("");
      }
      return;
    }
    // Up must never bring back a password, such as the one of /oper.
    const password = holdsPassword(text);
    if (!password) remember(text);
    historyIdxRef.current = -1;
    draftRef.current = "";
    // A refused line stays to fix, with the cursor at its end, but never a password.
    if (onSubmit(text) !== "refused" || password) setInputText("");
    else inputRef.current?.gotoLineEnd();
    // Sending a line means you want to see it, even if you had scrolled up.
    chatFeed.current?.toEnd();
  };

  return (
    // Links anywhere in the pane open with a click: the topic and the messages.
    <LinkArea
      onOpenLink={onOpenLink}
      flexDirection="column"
      flexGrow={1}
      height="100%"
      backgroundColor={theme.bgBase}
    >
      {/* Keyed by buffer: each buffer gets its own scroll state and starts at the bottom,
          also one that was scrolled up when you left it. */}
      <ChatFeed
        key={bufferKey}
        ref={chatFeed}
        header={header}
        server={server}
        buffer={buffer}
        paneWidth={paneWidth}
        nickWidth={nickWidth}
        onSelectUser={onSelectUser}
        onNickMenu={onNickMenu}
        onChannelMenu={onChannelMenu}
        onJoinChannel={onJoinChannel}
        onLoadOlder={onLoadOlder}
        joinPart={joinPart}
        colorNamesInText={colorNamesInText}
        jump={jump}
        scrollFrames={scrollFrames}
      />

      {inputFocused && completionShown(completion, bufferKey, channelList) ? (
        <CompletionList
          matches={completion.matches}
          selected={completion.index}
          note={listComing(completion, channelList) ? loadingNote(channelList!) : undefined}
          // Under the word being completed: after the prompt and the text before the word,
          // on its row of a line that wraps.
          left={INPUT_BAR_PADDING + promptWidth + wordColumn(inputRef.current, completion)}
          // Right above the input's rows: over the input bar's empty top row, if it has one.
          bottom={bar.paddingBottom + (inputRef.current?.rows ?? 1)}
          maxWidth={paneWidth}
          // The feed's rows and that empty row. Before the first layout, room for all.
          maxHeight={(chatFeed.current?.height() ?? COMPLETION_ROWS + 2) + bar.paddingTop}
        />
      ) : null}

      {/* Shaded prompt input bar: the input with a row of padding above and below, like the
          header. It grows with the rows of a long line. */}
      <box
        paddingTop={bar.paddingTop}
        paddingBottom={bar.paddingBottom}
        minHeight={bar.height}
        flexShrink={0}
        paddingLeft={INPUT_BAR_PADDING}
        paddingRight={INPUT_BAR_PADDING_RIGHT}
        backgroundColor={theme.bgInput}
        flexDirection="row"
        alignItems="flex-start"
      >
        <text>
          <span fg={theme.accent}>
            <strong>{promptLabel}</strong>
          </span>
          <span fg={theme.cyan}>{promptArrow}</span>
        </text>
        {inputFocused ? (
          <InputHint
            input={inputRef.current}
            line={inputValue}
            // The input row is under the bar's top padding, after the prompt.
            top={bar.paddingTop}
            left={INPUT_BAR_PADDING + promptWidth}
          />
        ) : null}
        <chatInput
          ref={inputRef}
          flexGrow={1}
          maxRows={INPUT_MAX_ROWS}
          // While the paste dialog asks, keys go to it.
          focused={inputFocused && !pendingPaste}
          maxLength={INPUT_MAX_LENGTH}
          value={inputValue}
          placeholder={placeholderShown ? placeholder : ""}
          {...inputColors()}
          onInput={handleInput}
          onSubmit={handleSubmit}
        />
        {typingShown ? <text fg={theme.fgMuted}>{typingLabel}</text> : null}
      </box>
      {/* Hidden while another window (the omnibox) has the keys. */}
      {pendingPaste && buffer && inputFocused ? (
        <PasteDialog
          lines={pendingPaste.lines}
          messages={pendingPaste.messages}
          target={buffer.name}
          kind={buffer.kind}
          width={paneWidth}
        />
      ) : null}
    </LinkArea>
  );
}

/** What ChatPane's keys and input do to the feed of its Buffer. */
interface FeedHandle {
  /** Slides the view half a screen up (-1) or down (1). Up at the top loads older Lines. */
  slidePage(direction: -1 | 1): void;
  /** Slides the view `rows` rows, up when negative. Up at the top loads older Lines. */
  slide(rows: number): void;
  /** Shows the newest Line. */
  toEnd(): void;
  /** The height of the feed, or undefined before it is drawn. */
  height(): number | undefined;
}

interface ChatFeedProps
  extends Pick<
    ChatPaneProps,
    "server" | "buffer" | "paneWidth" | "onSelectUser" | "onNickMenu" | "onChannelMenu" | "onJoinChannel" | "onLoadOlder" | "jump" | "scrollFrames"
  > {
  ref: Ref<FeedHandle>;
  /** The header above the Lines, given the day of the top visible Line while scrolled up. */
  header: (topDay: string | null) => ReactNode;
  nickWidth: number;
  joinPart: JoinPartMode;
  colorNamesInText: boolean;
}

/**
 * The Lines of one Buffer, with the header above them and the "new messages below" bar.
 * All its state is per Buffer: ChatPane keys it by Buffer.
 */
function ChatFeed({
  ref,
  header,
  server,
  buffer,
  paneWidth,
  nickWidth,
  onSelectUser,
  onNickMenu,
  onChannelMenu,
  onJoinChannel,
  onLoadOlder,
  joinPart,
  colorNamesInText,
  jump,
  scrollFrames,
}: ChatFeedProps) {
  const renderer = useRenderer();
  // Off with "mouse": false or --no-mouse. Then a click never reaches honk.
  const mouse = renderer.useMouse;
  const casemapping = casemappingOf(server);
  const scrollRef = useRef<ScrollBoxRenderable>(null);
  // "New messages below": the id of the last line on screen when the view left the
  // bottom, or null while the view is at the bottom.
  const [lastSeenId, setLastSeenId] = useState<string | null>(null);
  const messages = buffer?.messages ?? NO_MESSAGES;
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  /**
   * From a load of older Lines until the render with them: the id of the Line that was
   * at the top, so that render draws the rows above it (see feedWindow), and the rows
   * the slide still had to go. `hold` is the row the anchor holds, with its place at the
   * load. See loadOlderAtTop.
   */
  const loadRef = useRef<{
    id: string;
    rest: number;
    hold?: { box: Renderable; y: number; release: () => void };
  } | null>(null);
  // True from drawing more rows above or below the view until the layout that places them.
  const drawingRef = useRef(false);
  const loadOlderRef = useRef(onLoadOlder);
  loadOlderRef.current = onLoadOlder;
  /**
   * Draws the rows of `window` instead, as a scroll near the top or the bottom of the
   * drawn rows asks: see drawMoreAbove and drawMoreBelow. Never during a slide: the anchor
   * that keeps the view still while rows go in or out above it (see drawnRef) would take
   * that frame's step. The end of the slide calls these again (see useSmoothScroll).
   */
  const redraw = ({ start, end }: FeedWindow) => {
    const sb = scrollRef.current!;
    const { feed } = windowRef.current;
    // Until the layout that places the rows, the view still looks like it is near the edge.
    drawingRef.current = true;
    sb.afterLayout(() => (drawingRef.current = false));
    setAnchor({ id: feed[start]!.line.id, end: feed[end - 1]!.line.id });
  };
  /**
   * Within a screen of the top of the drawn rows, draws a window of rows more above, so a
   * scroll up never stops at their top, and leaves out rows far below (see growAbove).
   * True if it did. As opencode's revealOlderRows.
   */
  const drawMoreAbove = (): boolean => {
    const sb = scrollRef.current;
    const { start, rows } = windowRef.current;
    if (!sb || start === 0 || sb.scrollTop > sb.viewport.height || sliding()) return false;
    if (loadRef.current !== null || drawingRef.current) return false;
    redraw(growAbove(windowRef.current, rows));
    return true;
  };
  /**
   * Within two screens of the bottom of the drawn rows, while rows are left out below
   * them, draws a window of rows more below, and leaves out rows far above (see
   * growBelow). True if it did. As opencode's revealNewerRows.
   */
  const drawMoreBelow = (): boolean => {
    const sb = scrollRef.current;
    const { feed, end, rows } = windowRef.current;
    if (!sb || end === feed.length || sliding() || drawingRef.current) return false;
    if (sb.scrollTop + 2 * sb.viewport.height < sb.scrollHeight) return false;
    redraw(growBelow(windowRef.current, feed.length, rows));
    return true;
  };
  /**
   * True when the view is all the way down and every row below it is drawn, where the
   * scrollbox follows new rows. With rows left out below, they are still to read.
   */
  const followsEnd = (sb: ScrollBoxRenderable) => {
    const { feed, end } = windowRef.current;
    return end === feed.length && isAtEnd(sb);
  };
  /**
   * At the top of the view, when no load waits for its render: draws more of the rows
   * above it, or loads older Lines once every row is drawn.
   *
   * A load holds the view with the scrollbox's anchor, as opencode's pinAbove does, on
   * the top row: it has its place from the last layout, and only rows above it go in.
   * Not on a row below it, which a wider nick column for the older Lines could wrap
   * again, and not on a run, whose row older Events can replace. A slide that reached
   * the top stops, and goes the rows it still had to go after the layout that places
   * the loaded rows (see the effect on the messages), so a PageUp at a load moves as far
   * as any other (#525):
   *
   *   slide of 9 rows up, 4 rows from the top  ->  4 rows, load, 5 rows into the loaded rows
   */
  const loadOlderAtTop = () => {
    if (drawMoreAbove()) return;
    const sb = scrollRef.current;
    if (!sb || sb.scrollTop > 0 || loadRef.current !== null || drawingRef.current) return;
    if (windowRef.current.start > 0) return;
    const first = messagesRef.current[0]?.id;
    if (!first || (loadOlderRef.current?.() ?? 0) <= 0) return;
    const row = feedRef.current.find((row) => !row.run);
    const box = row && rowsRef.current?.getRenderable(rowId(row.line.id));
    const hold = box ? { box, y: box.y, release: sb.anchor(box) } : undefined;
    loadRef.current = { id: first, rest: stopSlide(), hold };
  };
  // The wheel and the scroll keys slide the view a few rows per frame.
  // At the end of a slide near the top or the bottom of the drawn rows, more rows are
  // drawn there: see drawMoreAbove and drawMoreBelow.
  const { scrollboxProps, slide, slidePage, sliding, stopSlide } = useSmoothScroll(scrollRef, scrollFrames, () => drawMoreAbove() || drawMoreBelow());
  // The day of the top visible Line while scrolled up (#250), for the header.
  const [topDay, setTopDay] = useState<string | null>(null);
  const rowsRef = useRef<BoxRenderable>(null);
  const foldsRef = useRef(new Map<string, { line: ChatMessage; glyph: string }>());
  /** The rows of the feed that are drawn, one box each in rowsRef: windowRef's feed from its start. */
  const feedRef = useRef<readonly FeedRow[]>([]);
  // Scrolled up, the Lines whose rows the drawn rows start and end at, so new Lines add
  // no drawn rows below the view (#537). Null at the bottom, where only the last rows are
  // drawn. See feedWindow.
  const [anchor, setAnchor] = useState<{ id: string; end: string } | null>(null);
  const anchorId = anchor?.id ?? null;
  const endId = anchor?.end ?? null;
  /**
   * Shows the newest Line: draws the last rows, also over rows left out below the view.
   * The scroll reaches the listener at once, before the render without the anchor, so
   * windowRef already tells it every row is drawn, as that render will.
   */
  const toEnd = () => {
    setAnchor(null);
    windowRef.current = { ...windowRef.current, end: windowRef.current.feed.length };
    scrollRef.current?.scrollTo(Infinity);
  };
  /** The whole feed, its drawn rows from `start` up to `end`, and the window size, for callbacks. */
  const windowRef = useRef({ feed: [] as readonly FeedRow[], start: 0, end: 0, rows: 0 });
  useImperativeHandle(ref, () => ({
    slidePage: (direction) => {
      slidePage(direction);
      if (direction < 0) loadOlderAtTop();
    },
    slide: (rows) => {
      slide(rows);
      if (rows < 0) loadOlderAtTop();
    },
    toEnd,
    height: () => scrollRef.current?.height,
  }));
  useEffect(() => {
    const sb = scrollRef.current;
    if (!sb) return;
    let atTop = false;
    let shownDay: string | null = null;
    const noteTopDay = (atBottom: boolean) => {
      shownDay = atBottom ? null : dayOfTopLine(sb, rowsRef.current, feedRef.current);
      setTopDay(shownDay);
    };
    // A size change comes before the rows have their new places, so this reads
    // them after the next layout. Each new Line changes the size: at the bottom
    // with no day shown, there is nothing to update.
    let waitsForLayout = false;
    const noteTopDayAfterLayout = () => {
      if (waitsForLayout || (shownDay === null && isAtBottom(sb))) return;
      waitsForLayout = true;
      sb.afterLayout(() => {
        waitsForLayout = false;
        noteTopDay(isAtBottom(sb));
      });
    };
    const onChange = () => {
      const top = sb.scrollTop <= 0;
      if (top && !atTop) loadOlderAtTop();
      else if (!drawMoreAbove()) drawMoreBelow();
      atTop = top;
      // Rows left out below the drawn ones are still to read.
      const { feed, end } = windowRef.current;
      const atBottom = end === feed.length && isAtBottom(sb);
      noteTopDay(atBottom);
      // Leaving the end keeps the rows drawn now, so new Lines don't move the view. Only
      // at the very end, where the scrollbox follows new rows, do the drawn rows follow too.
      const atEnd = followsEnd(sb);
      setAnchor((prev) => {
        if (atEnd) return null;
        const { feed, start, end } = windowRef.current;
        const id = feed[start]?.line.id;
        const last = feed[end - 1]?.line.id;
        return prev !== null || id === undefined || last === undefined ? prev : { id, end: last };
      });
      setLastSeenId((prev) => {
        if (atBottom) return null;
        if (prev !== null) return prev;
        const msgs = messagesRef.current;
        return msgs[msgs.length - 1]?.id ?? "";
      });
    };
    sb.verticalScrollBar.on("change", onChange);
    // Another Line can reach the top without a scroll: a resize wraps the Lines
    // again, and a full scrollback drops the oldest ones.
    sb.content.on("resize", noteTopDayAfterLayout);
    sb.viewport.on("resize", noteTopDayAfterLayout);
    return () => {
      sb.verticalScrollBar.off("change", onChange);
      sb.content.off("resize", noteTopDayAfterLayout);
      sb.viewport.off("resize", noteTopDayAfterLayout);
    };
  }, []);
  useEffect(() => {
    const load = loadRef.current;
    loadRef.current = null;
    const { hold, rest } = load ?? {};
    const sb = scrollRef.current;
    if (!hold || !sb) return hold?.release();
    sb.afterLayout(() => {
      hold.release();
      // Not after another scroll since the load: the anchored row moved, or a slide runs.
      if (!rest || sliding() || hold.box.y !== hold.y) return;
      // A scroll in this callback would go from the place before the anchor moved it.
      const held = sb.scrollTop;
      sb.afterLayout(() => {
        if (!sliding() && sb.scrollTop === held) slide(rest);
      });
    });
  }, [buffer?.messages]);
  // Scrolled up, the drawn rows only grow: a search hit, a load or a taller terminal that
  // drew more rows above or below keeps them, so going back can't take rows from around
  // the view. Once a full scrollback drops the anchor's Line, the drawn rows start at the
  // first row and only shrink as more Lines drop (see feedWindow), so the anchor stays:
  // moving it would cost a render per new Line. Only the end still grows.
  useEffect(() => {
    const first = feed[start]?.line.id;
    const last = feed[end - 1]?.line.id;
    if (anchorId === null || first === undefined || last === undefined) return;
    if (first === anchorId && last === endId) return;
    const id = rowIndexWith(feed, messages, anchorId) !== -1 ? first : anchorId;
    if (id !== anchorId || last !== endId) setAnchor({ id, end: last });
  });
  // When the first drawn row changes away from the end, the scrollbox keeps the row that
  // was drawn last before at its place through the next layout, so the rows that go in
  // or out above don't move what you read. That row has its place from the last layout;
  // a new one has none yet. A load of older Lines holds its own row (see loadOlderAtTop),
  // and a search hit opened here scrolls to itself (see the effect on `jump`). At the
  // end, the scrollbox follows new rows by itself.
  // Two commits can come before one layout: the anchor of the first one holds through
  // both, since only rows above it change, and a second one would hold a row with no place.
  const drawnRef = useRef<{ first?: string; last?: string; jump?: string; anchored?: boolean }>({});
  useLayoutEffect(() => {
    const before = drawnRef.current;
    const first = feedRef.current[0]?.line.id;
    const opened = jump !== undefined && jump.lineId !== before.jump;
    drawnRef.current = { ...before, first, last: feedRef.current.at(-1)?.line.id, jump: jump?.lineId };
    const sb = scrollRef.current;
    if (!sb || first === before.first || opened || before.anchored || loadRef.current !== null) return;
    if (followsEnd(sb)) return;
    // The rows are children of rowsRef: no need to look through the whole tree. When rows
    // went out below too (see drawMoreAbove), the last row now was drawn before as well.
    const last = drawnRef.current.last;
    const box =
      (before.last && rowsRef.current?.getRenderable(rowId(before.last))) ||
      (last && rowsRef.current?.getRenderable(rowId(last)));
    if (!box) return;
    const release = sb.anchor(box);
    drawnRef.current.anchored = true;
    sb.afterLayout(() => {
      release();
      drawnRef.current.anchored = false;
    });
  });
  // A search hit opened here starts a third of the way down, as in the Context view.
  useEffect(() => {
    const sb = scrollRef.current;
    if (sb && jump) scrollHitIntoView(sb, rowId(jump.lineId));
  }, [jump]);
  let newBelow = 0;
  if (lastSeenId !== null && buffer) {
    const at = buffer.messages.findIndex((m) => m.id === lastSeenId);
    newBelow = buffer.messages.slice(at + 1).filter(isChatLine).length;
  }
  // The nicks a click in a message can open, and the ones its colors show. Rows read
  // them through a ref, so a join or a part does not render every row again. The
  // lookup map is built on first use after the user list changes, not on every join
  // and part.
  const users = buffer?.users ?? NO_USERS;
  const myNick = server?.nick ?? "";
  const nicksRef = useRef<{
    users: NickEntry[];
    myNick: string;
    casemapping: Casemapping;
    byKey?: Map<string, string>;
  }>({ users, myNick, casemapping });
  if (
    nicksRef.current.users !== users ||
    nicksRef.current.myNick !== myNick ||
    nicksRef.current.casemapping !== casemapping
  ) {
    nicksRef.current = { users, myNick, casemapping };
  }
  const findNick = useCallback((word: string) => {
    const nicks = nicksRef.current;
    const key = (nick: string) => nameKey(nick, nicks.casemapping);
    if (!nicks.byKey) {
      nicks.byKey = new Map(nicks.users.map((u) => [key(u.nick), u.nick]));
      nicks.byKey.delete(key(nicks.myNick));
    }
    return nicks.byKey.get(key(word));
  }, []);
  // Your own JOIN puts you in the list before NAMES comes in, and findNick leaves you
  // out: so this turns true when there is a nick to color, and rows drawn before that
  // color their nicks then.
  const nicksKnown = useMemo(() => users.some((u) => !sameNick(u.nick, myNick, casemapping)), [users, myNick, casemapping]);
  const names = useMemo(
    (): NameActions => ({
      findNick,
      openNick: onSelectUser,
      nickMenu: onNickMenu,
      openChannel: onJoinChannel,
      channelMenu: onChannelMenu,
    }),
    [findNick, onSelectUser, onNickMenu, onJoinChannel, onChannelMenu],
  );

  const now = new Date();
  const marks = buffer
    ? dividers(buffer.messages, {
        now,
        // The status buffer has no Line in them: it says in words when the connection drops.
        offline: server?.offline,
        waitsForConnect: server?.status === "disconnected" || server?.status === "error",
        firstUnreadId: buffer.firstUnreadId,
      })
    : [];

  // The joins, parts and quits that "joinPart" hides (#33).
  const quiet = useMemo(() => quietEvents(messages, joinPart, casemapping), [messages, joinPart, casemapping]);
  // A run of joins, parts and quits shows as one line (#251). A divider splits a run,
  // and a search hit opened here stays on its own line.
  const feed = feedRows(
    messages,
    (i) => (marks[i]?.length ?? 0) > 0,
    (line) => line.id === jump?.lineId,
    (i) => quiet.has(messages[i]!.id),
  );
  const rows = windowRows(useTerminalDimensions().height);
  // While text is selected, the drawn rows keep their first one, also at the end: the
  // selection may start far up (as opencode does). The scrollbox fires no scroll for new
  // rows at the end, so this is decided here.
  const selection = renderer.getSelection();
  const heldTop = anchorId === null && selection !== null && hasText(selection) ? (drawnRef.current.first ?? null) : null;
  const { start, end } = feedWindow(feed, messages, rows, { start: anchorId ?? heldTop, end: endId }, [
    jump?.lineId,
    loadRef.current?.id,
  ]);
  const shown = start === 0 && end === feed.length ? feed : feed.slice(start, end);
  feedRef.current = shown;
  windowRef.current = { feed, start, end, rows };
  const bodyWidth = chatBodyRoom(paneWidth, nickWidth);
  // The folded Line of each run, kept from the last render while its run and width
  // stay the same, so its memoized row does not draw again for each new Line.
  const lastFolds = foldsRef.current;
  const folds = new Map<string, { line: ChatMessage; glyph: string }>();
  foldsRef.current = folds;
  const foldedLine = (first: ChatMessage, run: ChatMessage[]) => {
    // History can fill a gap inside a run, so its length is part of the name too.
    const key = `${first.id} ${run.at(-1)!.id} ${run.length} ${bodyWidth}`;
    let folded = lastFolds.get(key);
    if (!folded) {
      const { first: move, text } = runText(run, bodyWidth);
      folded = { line: { ...first, text }, glyph: runGlyph(move) };
    }
    folds.set(key, folded);
    return folded;
  };

  return (
    <>
      {header(topDay)}

      {/* Scrollable message feed */}
      <scrollbox
        ref={scrollRef}
        flexGrow={1}
        {...scrollboxProps}
        // Rows left out below the drawn ones are still to read: the scrollbox must not
        // follow the rows drawMoreBelow adds to the drawn bottom.
        stickyScroll={endId === null}
        stickyStart="bottom"
        scrollX={false}
        onMouseScroll={(event: { scroll?: { direction?: string } }) => {
          // Scrolling up at the top loads older Lines, also in a Buffer that fits on
          // the screen, whose scroll position never moves.
          // The slide starts first, so more rows drawn above wait for its end.
          scrollboxProps.onMouseScroll(event);
          if (event.scroll?.direction === "up") loadOlderAtTop();
        }}
        style={scrollboxStyle(theme.bgBase)}
      >
        {/* No top padding: the header's own bottom padding is the gap. A compact header has
            none, and its background sets it apart from the first Line. */}
        <box ref={rowsRef} flexDirection="column" paddingBottom={1}>
          {buffer?.scrollbackFull && start === 0 && (
            <text fg={theme.fgMuted} paddingLeft={2}>
              {`honk holds ${buffer.messages.length} lines of ${buffer.name}. Search the log (${keyOr("search")}) for older ones.`}
            </text>
          )}
          {buffer && shown.map(({ line, index: idx, run, hidden }, row) => {
            // The Line on the row above, so two Lines of one nick still group when a
            // hidden quit sits between them. It may be above the drawn rows.
            const prev = feed[start + row - 1]?.line;
            const above = marks[idx] ?? [];
            const folded = run && foldedLine(line, run);
            const msg = folded?.line ?? line;
            const grouped =
              above.length === 0 &&
              msg.kind === "message" &&
              prev?.kind === "message" &&
              sameNick(prev.from, msg.from, casemapping) &&
              msg.timestamp - prev.timestamp < GROUP_WINDOW_MS;

            return (
              <box key={msg.id} id={rowId(msg.id)} flexDirection="column" width="100%">
                <Dividers marks={above} paneWidth={paneWidth} />
                {/* A Line that "joinPart" hides, with a divider above it: only the divider shows. */}
                {!hidden && <MessageRow
                  msg={msg}
                  grouped={grouped}
                  highlightMentions={buffer.kind === "channel"}
                  highlighted={msg.id === jump?.lineId}
                  names={names}
                  colorNames={colorNamesInText}
                  nicksKnown={nicksKnown}
                  nickWidth={nickWidth}
                  eventGlyph={folded?.glyph}
                  modeSyntax={server?.modeSyntax}
                  myNick={myNick}
                  casemapping={casemapping}
                />}
              </box>
            );
          })}
          <Dividers marks={marks.at(-1) ?? []} paneWidth={paneWidth} />
        </box>
      </scrollbox>

      {newBelow > 0 && (
        <Clickable
          height={1}
          paddingLeft={2}
          backgroundColor={theme.bgActiveRow}
          hoverColor={theme.bgActiveRowHover}
          onMouseDown={toEnd}
        >
          <text fg={theme.accent}>
            {newBelow} new {newBelow === 1 ? "message" : "messages"} below{" "}
            <span fg={theme.fgMuted}>{mouse ? "(PgDn or click to read)" : "(PgDn to read)"}</span>
          </text>
        </Clickable>
      )}
    </>
  );
}
