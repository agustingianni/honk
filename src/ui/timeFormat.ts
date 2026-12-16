/**
 * The time at the start of each chat line, set by "timestamps" in the config
 * or by --timestamps. A fixed set of formats keeps the width of the time
 * column known.
 */

export const TIME_FORMATS = ["HH:mm", "HH:mm:ss", "h:mm a", "none"] as const;
export type TimeFormat = (typeof TIME_FORMATS)[number];
export const DEFAULT_TIME_FORMAT: TimeFormat = "HH:mm";

const pad = (n: number) => String(n).padStart(2, "0");

/** `date` in `format`: "09:05", "09:05:42", " 9:05 AM", or "" for none. */
export function formatTime(date: Date, format: TimeFormat): string {
  const hours = date.getHours();
  const minutes = pad(date.getMinutes());
  switch (format) {
    case "HH:mm":
      return `${pad(hours)}:${minutes}`;
    case "HH:mm:ss":
      return `${pad(hours)}:${minutes}:${pad(date.getSeconds())}`;
    case "h:mm a": {
      // Padded on the left, so " 9:05 AM" lines up with "12:05 PM".
      const hour = String(hours % 12 || 12).padStart(2, " ");
      return `${hour}:${minutes} ${hours < 12 ? "AM" : "PM"}`;
    }
    case "none":
      return "";
  }
}

/** The cells every time in a format takes. timeFormat.test.ts checks them. */
export const TIME_WIDTHS: Readonly<Record<TimeFormat, number>> = {
  "HH:mm": 5,
  "HH:mm:ss": 8,
  "h:mm a": 8,
  none: 0,
};

// The format in use, the width of its chat time, and the narrowest chat pane that
// shows it. Set at startup and on /reload, like the theme and the glyphs.
let current: TimeFormat = DEFAULT_TIME_FORMAT;
let currentWidth = chatWidth(current);
let hideBelow = 0;

function chatWidth(format: TimeFormat): number {
  return format === "none" ? 0 : TIME_WIDTHS[format] + 1;
}

/**
 * Puts `format` in use. A chat pane fewer than `hideTimeBelow` cells wide, such as
 * a phone's, shows no time on its lines; 0 shows it at any width.
 */
export function applyTimeFormat(format: TimeFormat, hideTimeBelow = 0): void {
  current = format;
  currentWidth = chatWidth(format);
  hideBelow = hideTimeBelow;
}

/**
 * True when the lines of a chat pane `paneWidth` cells wide show their time: the
 * format is not "none" and the pane is not narrower than "hideTimeBelow".
 *
 *   hideTimeBelow 60: timeShown(45) -> false, timeShown(100) -> true
 */
export function timeShown(paneWidth: number): boolean {
  return current !== "none" && paneWidth >= hideBelow;
}

/**
 * True when a chat pane `paneWidth` cells wide hides a time that a wider pane shows.
 * Such a pane shows time dividers instead (see dividers).
 */
export function narrowHidesTime(paneWidth: number): boolean {
  return current !== "none" && paneWidth < hideBelow;
}

/** The start of a chat line: the time and a space, such as "09:05 ", or "" when not `shown`. */
export function chatTime(date: Date, shown: boolean): string {
  return shown ? `${formatTime(date, current)} ` : "";
}

/** The cells that chatTime takes in a chat pane `paneWidth` cells wide. */
export function chatTimeWidth(paneWidth: number): number {
  return timeShown(paneWidth) ? currentWidth : 0;
}

/** `date` in the format in use, without padding, such as "14:05" or "2:05 PM". */
export function timeLabel(date: Date): string {
  return formatTime(date, current).trimStart();
}

/** The format for the config value `value`, or the default with a warning for *status. */
export function selectTimeFormat(value: string | undefined): { format: TimeFormat; warning?: string } {
  if (value === undefined) return { format: DEFAULT_TIME_FORMAT };
  const format = TIME_FORMATS.find((f) => f === value);
  if (format) return { format };
  return {
    format: DEFAULT_TIME_FORMAT,
    warning: `unknown timestamps format "${value}", using ${DEFAULT_TIME_FORMAT}. The formats are: ${TIME_FORMATS.map((f) => `"${f}"`).join(", ")}`,
  };
}
