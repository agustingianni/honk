import type { ChatMessage, MessageKind, OfflineFill, OfflineTime } from "../types.ts";
import { dayLabelBefore, sameDay, shortDayTime } from "./dayDivider.ts";
import { lastLineIndex } from "../irc/offlineTimes.ts";
import { formatTime, timeLabel } from "./timeFormat.ts";

/** One divider: a rule with a label across the chat, above a Line or after the last one. */
export interface DividerMark {
  kind: "day" | "offline" | "new" | "time";
  label: string;
}

export interface DividerInput {
  now: Date;
  /** The Server's offline times, oldest first. */
  offline?: readonly OfflineTime[];
  /** True when honk waits for /connect (after /disconnect or an error), not trying again. */
  waitsForConnect?: boolean;
  /** The Line the "new" marker goes above. */
  firstUnreadId?: string;
  /**
   * True when the chat lines show no time because the pane is narrow ("hideTimeBelow").
   * Then a time divider goes above a message, action or notice that comes TIME_GAP_MS or
   * more after the one before it, and the "new" divider says the time of the first unread Line, such as
   * "new since 14:29", so you still see when things were said.
   */
  timeGaps?: boolean;
}

/** The quiet time after which a narrow terminal shows a time divider: 15 minutes. */
export const TIME_GAP_MS = 15 * 60 * 1000;

/** The Lines someone said, as opposed to Events such as joins and modes. */
const SAID: ReadonlySet<MessageKind> = new Set(["message", "action", "notice"]);

/**
 * The dividers of a Buffer, in drawing order. Item `i` holds the ones above
 * `messages[i]`; the last item holds the ones after the last Line. Above one Line,
 * the day (or the time, when `timeGaps` and the day stays the same) comes first,
 * then the offline marker, then "new".
 */
export function dividers(messages: readonly ChatMessage[], input: DividerInput): DividerMark[][] {
  const offline = offlineAt(messages, input.offline ?? []);
  const offlineMark = (idx: number): DividerMark[] => {
    const time = offline.get(idx);
    if (!time) return [];
    // offlineAt puts a marker only after a Line: the one in `after`.
    const lastId = messages[idx - 1]!.id;
    return [{ kind: "offline", label: offlineLabel(time, time.filled?.[lastId], input) }];
  };
  // Each Line's Date is made once, and is the next Line's `prev`.
  let prev: Date | undefined;
  // When the last message, action or notice before this Line was sent.
  let lastSaid: number | undefined;
  const marks: DividerMark[][] = messages.map((msg, idx) => {
    const above: DividerMark[] = [];
    const date = new Date(msg.timestamp);
    const day = dayLabelBefore(prev, date, input.now);
    prev = date;
    const unread = msg.id === input.firstUnreadId;
    // A time divider goes only above something said, and counts from the last thing
    // said: a join in between does not reset the quiet, and Events, which may be
    // hidden or folded, get none of their own.
    const said = SAID.has(msg.kind);
    const quiet = said && lastSaid !== undefined && date.getTime() - lastSaid >= TIME_GAP_MS;
    if (said) lastSaid = date.getTime();
    if (day !== null) above.push({ kind: "day", label: day });
    // The "new" divider below says the time itself.
    else if (input.timeGaps && quiet && !unread) above.push({ kind: "time", label: timeLabel(date) });
    above.push(...offlineMark(idx));
    if (unread) above.push({ kind: "new", label: input.timeGaps ? `new since ${timeLabel(date)}` : "new" });
    return above;
  });
  marks.push(offlineMark(messages.length));
  return marks;
}

/**
 * Where each offline marker goes: the index of the Line after the one this Buffer
 * had last at the drop, or `messages.length` for after the last Line. Drops with no
 * Line between them become one offline time, from the first drop to the last reconnect.
 */
function offlineAt(messages: readonly ChatMessage[], times: readonly OfflineTime[]): Map<number, OfflineTime> {
  const at = new Map<number, OfflineTime>();
  for (const time of times) {
    const idx = lastLineIndex(messages, time.after) + 1;
    if (idx === 0) continue;
    const earlier = at.get(idx);
    at.set(idx, earlier ? { ...time, from: earlier.from } : time);
  }
  return at;
}

/**
 * "offline 14:03 - 14:41", or "offline since 14:03" while still offline. Times are
 * HH:mm, as in search results. When the offline time crosses midnight, each time gets
 * its day: "offline Nov 26 23:50 - Nov 27 00:10". Once History answered, a note
 * follows: "offline 14:03 - 14:41, 12 lines from History".
 */
function offlineLabel(time: OfflineTime, filled: OfflineFill | undefined, { now, waitsForConnect }: DividerInput): string {
  const withDay = !sameDay(time.from, time.to ?? now);
  const show = (date: Date) => (withDay ? shortDayTime(date) : formatTime(date, "HH:mm"));
  if (!time.to) {
    const since = `offline since ${show(time.from)}`;
    return waitsForConnect ? `${since}, /connect to reconnect` : since;
  }
  const times = `offline ${show(time.from)} - ${show(time.to)}`;
  return filled ? `${times}, ${fillNote(filled)}` : times;
}

function fillNote(filled: OfflineFill): string {
  if (filled.kind === "missing") return "lines may be missing";
  if (filled.lines === 0) return "nothing missed";
  return `${filled.lines} ${filled.lines === 1 ? "line" : "lines"} from History`;
}
