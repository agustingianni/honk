import type { ChatMessage, OfflineSpan } from "../types.ts";
import { dayLabelBefore, sameDay } from "./dayDivider.ts";
import { formatTime } from "./timeFormat.ts";

/** One divider: a rule with a label across the chat, above a Line or after the last one. */
export type DividerMark =
  | { kind: "day"; label: string }
  | { kind: "offline"; label: string }
  | { kind: "new" };

export interface DividerInput {
  now: Date;
  /** The Server's offline times, oldest first. */
  offline?: readonly OfflineSpan[];
  /** The Line the "new" marker goes above. */
  firstUnreadId?: string;
}

/**
 * The dividers of a Buffer, in drawing order. Item `i` holds the ones above
 * `messages[i]`; the last item holds the ones after the last Line.
 */
export function dividers(messages: readonly ChatMessage[], input: DividerInput): DividerMark[][] {
  const offline = offlineAt(messages, input.offline ?? []);
  const marks: DividerMark[][] = messages.map((msg, idx) => {
    const above: DividerMark[] = [];
    const day = dayLabelBefore(messages[idx - 1]?.timestamp, msg.timestamp, input.now);
    if (day !== null) above.push({ kind: "day", label: day });
    const span = offline.get(idx);
    if (span) above.push({ kind: "offline", label: offlineLabel(span, input.now) });
    if (msg.id === input.firstUnreadId) above.push({ kind: "new" });
    return above;
  });
  const after = offline.get(messages.length);
  marks.push(after ? [{ kind: "offline", label: offlineLabel(after, input.now) }] : []);
  return marks;
}

/**
 * Where each offline marker goes: the index of the first Line at or after the drop, or
 * `messages.length` for after the last Line. Drops with no Line between them become one
 * span, from the first drop to the last reconnect.
 */
function offlineAt(messages: readonly ChatMessage[], spans: readonly OfflineSpan[]): Map<number, OfflineSpan> {
  const at = new Map<number, OfflineSpan>();
  for (const span of spans) {
    const found = messages.findIndex((msg) => msg.timestamp >= span.from);
    const idx = found === -1 ? messages.length : found;
    // Nothing on screen from before the drop, such as a channel joined after it.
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
function offlineLabel(span: OfflineSpan, now: Date): string {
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
