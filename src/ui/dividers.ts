import type { ChatMessage, GapFill, OfflineTime } from "../types.ts";
import { dayLabelBefore, sameDay, shortDayTime } from "./dayDivider.ts";
import { formatTime } from "./timeFormat.ts";

/** One divider: a rule with a label across the chat, above a Line or after the last one. */
export interface DividerMark {
  kind: "day" | "offline" | "new";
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
}

/**
 * The dividers of a Buffer, in drawing order. Item `i` holds the ones above
 * `messages[i]`; the last item holds the ones after the last Line. Above one Line,
 * the day comes first, then the offline marker, then "new".
 */
export function dividers(messages: readonly ChatMessage[], input: DividerInput): DividerMark[][] {
  const offline = offlineAt(messages, input.offline ?? []);
  const offlineMark = (idx: number): DividerMark[] => {
    const time = offline.get(idx);
    // The Line before the marker is the one in `after`.
    const lastId = messages[idx - 1]?.id;
    return time && lastId ? [{ kind: "offline", label: offlineLabel(time, time.filled?.[lastId], input) }] : [];
  };
  const marks: DividerMark[][] = messages.map((msg, idx) => {
    const above: DividerMark[] = [];
    const day = dayLabelBefore(messages[idx - 1]?.timestamp, msg.timestamp, input.now);
    if (day !== null) above.push({ kind: "day", label: day });
    above.push(...offlineMark(idx));
    if (msg.id === input.firstUnreadId) above.push({ kind: "new", label: "new" });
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
    const after = new Set(time.after);
    // From the end: the Line is usually recent. Not found when the Buffer had no Line
    // at the drop, such as a channel joined after it, or when that Line was trimmed.
    const idx = messages.findLastIndex((msg) => after.has(msg.id)) + 1;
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
function offlineLabel(time: OfflineTime, filled: GapFill | undefined, { now, waitsForConnect }: DividerInput): string {
  const withDay = !sameDay(time.from, time.to ?? now);
  const show = (date: Date) => (withDay ? shortDayTime(date) : formatTime(date, "HH:mm"));
  if (!time.to) {
    const since = `offline since ${show(time.from)}`;
    return waitsForConnect ? `${since}, /connect to reconnect` : since;
  }
  const times = `offline ${show(time.from)} - ${show(time.to)}`;
  return filled ? `${times}, ${fillNote(filled)}` : times;
}

function fillNote(filled: GapFill): string {
  if (filled.kind === "missing") return "lines may be missing";
  if (filled.lines === 0) return "nothing missed";
  return `${filled.lines} ${filled.lines === 1 ? "line" : "lines"} from History`;
}
