/**
 * The message of the day (MOTD). A server sends it at every login, and a Bouncer sends
 * the same one each time honk opens: 35 lines of the same text in *status. honk keeps a
 * hash of the last MOTD each server sent, and shows an unchanged one as a single line.
 * /motd shows the whole text again.
 */
import { createHash } from "node:crypto";

/** The hash of the last MOTD each server sent, by server id. honk keeps it in state.json. */
export interface MotdStore {
  get(serverId: string): string | undefined;
  set(serverId: string, hash: string): void;
}

/** The MOTD lines worth showing: an empty line is left out (a server's "- " is not empty). */
export function shownMotdLines(lines: readonly string[]): string[] {
  return lines.filter((line) => line.trim() !== "");
}

/** A short hash of the MOTD lines, to tell a new MOTD from the one seen last time. */
export function motdHash(lines: readonly string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

/** "The message of the day has not changed (35 lines). /motd shows it." */
export function unchangedMotdText(count: number): string {
  const lines = count === 1 ? "1 line" : `${count} lines`;
  return `The message of the day has not changed (${lines}). /motd shows it.`;
}
