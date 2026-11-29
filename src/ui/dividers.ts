import type { ChatMessage, OfflineTime } from "../types.ts";
import { dayLabelBefore, sameDay } from "./dayDivider.ts";
import { formatTime } from "./timeFormat.ts";

/** One divider: a rule with a label across the chat, above a Line or after the last one. */
export type DividerMark =
  | { kind: "day"; label: string }
  | { kind: "offline"; label: string }
  | { kind: "new" };

export interface DividerInput {
  now: Date;
  /** The Buffer's name, to find its place in each offline time. */
  buffer?: string;
  /** The Server's offline times, oldest first. */
  offline?: readonly OfflineTime[];
  /** The Line the "new" marker goes above. */
  firstUnreadId?: string;
}

/**
 * The dividers of a Buffer, in drawing order. Item `i` holds the ones above
 * `messages[i]`; the last item holds the ones after the last Line.
 */
export function dividers(messages: readonly ChatMessage[], input: DividerInput): DividerMark[][] {
  const offline = offlineAt(messages, input.buffer, input.offline ?? []);
  const offlineMark = (idx: number): DividerMark[] => {
    const span = offline.get(idx);
    return span ? [{ kind: "offline", label: offlineLabel(span, input.now) }] : [];
  };
  const marks: DividerMark[][] = messages.map((msg, idx) => {
    const above: DividerMark[] = [];
    const day = dayLabelBefore(messages[idx - 1]?.timestamp, msg.timestamp, input.now);
    if (day !== null) above.push({ kind: "day", label: day });
    above.push(...offlineMark(idx));
    if (msg.id === input.firstUnreadId) above.push({ kind: "new" });
    return above;
  });
  marks.push(offlineMark(messages.length));
  return marks;
}

/**
 * Where each offline marker goes: the index of the Line after the last one the Buffer
 * had at the drop, or `messages.length` for after the last Line. Drops with no Line
 * between them become one offline time, from the first drop to the last reconnect.
 */
function offlineAt(
  messages: readonly ChatMessage[],
  buffer: string | undefined,
  spans: readonly OfflineTime[],
): Map<number, OfflineTime> {
  const at = new Map<number, OfflineTime>();
  if (buffer === undefined) return at;
  for (const span of spans) {
    const lastId = span.after[buffer];
    // No Line at the drop, such as a channel joined after it, or that Line was trimmed.
    const idx = lastId === undefined ? 0 : messages.findIndex((msg) => msg.id === lastId) + 1;
    if (idx === 0) continue;
    const earlier = at.get(idx);
    at.set(idx, earlier ? { ...span, from: earlier.from } : span);
  }
  return at;
}

const SHORT_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/**
 * "offline 14:03 - 14:41", or "offline since 14:03" while still offline. Times are
 * HH:mm, as in search results. When the span crosses midnight, each time gets its
 * day: "offline Nov 26 23:50 - Nov 27 00:10".
 */
function offlineLabel(span: OfflineTime, now: Date): string {
  const withDay = !sameDay(span.from, span.to ?? now);
  const time = (date: Date) => {
    const clock = formatTime(date, "HH:mm");
    return withDay ? `${SHORT_DAY.format(date)} ${clock}` : clock;
  };
  if (!span.to) {
    const since = `offline since ${time(span.from)}`;
    return span.manual ? `${since}, /connect to reconnect` : since;
  }
  return `offline ${time(span.from)} - ${time(span.to)}`;
}
