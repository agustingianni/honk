/**
 * The message of the day (MOTD). A server sends it at every login, and a Bouncer sends
 * the same one each time honk opens: 35 lines of the same text in *status. honk keeps a
 * hash of the last MOTD each server sent, and shows an unchanged one as a single line.
 * /motd shows the whole text again.
 *
 *   :srv 375 goose :- irc.libera.chat Message of the Day -   -> the MOTD starts
 *   :srv 372 goose :- Welcome to Libera Chat.                -> a line
 *   :srv 376 goose :End of /MOTD command.                    -> it shows, or one line says it has not changed
 *   :srv 422 goose :MOTD File is missing                     -> no MOTD: only an answer to /motd says so
 *
 * Each server has its own Motd, so nothing here takes a server id. Motd gets what it
 * needs from the manager through MotdHost.
 */
import { createHash } from "node:crypto";
import { STATUS_BUFFER } from "./names.ts";
import type { NumericHandlers } from "./numericTable.ts";

/** The hash of the last MOTD each server sent, by server id. honk keeps it in state.json. */
export interface MotdStore {
  get(serverId: string): string | undefined;
  set(serverId: string, hash: string): void;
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

/** What Motd needs from the manager, for its server. */
export interface MotdHost {
  /** The hash of the last MOTD this server sent, which honk keeps between runs (see MotdStore). */
  lastHash(): string | undefined;
  saveHash(hash: string): void;
  /** Shows `text` in `buffer` as a system line. */
  show(buffer: string, text: string): void;
  /** Where the answer to a command goes: the Buffer you typed it in (see replyTarget). */
  replyTarget(): string;
  /** The MOTD ended (376). The manager settles the casemapping here: the 005 lines are in by now. */
  motdEnded(): void;
}

export class Motd {
  /** MOTD lines being collected, from 375 to 376. */
  private lines: string[] = [];
  /** True after /motd, until its 376 or 422: the whole MOTD shows, even an unchanged one. */
  private asked = false;

  constructor(private readonly host: MotdHost) {}

  /** The numerics of the MOTD, for the manager's lookup table. */
  readonly numerics: NumericHandlers = {
    "375": () => {
      this.lines = [];
      return true;
    },
    "372": (args) => {
      // An empty line is left out (a server's "- " is not empty).
      const text = args[0] ?? "";
      if (text.trim()) this.lines.push(text);
      return true;
    },
    "376": () => {
      this.end();
      this.host.motdEnded();
      return true;
    },
    "422": () => {
      // No MOTD. Only an answer to /motd says so: many servers have none.
      if (!this.asked) return false;
      this.asked = false;
      this.host.show(this.host.replyTarget(), "The server has no message of the day.");
      return true;
    },
  };

  /** You typed /motd: its answer shows whole, where you typed it. */
  ask(): void {
    this.asked = true;
  }

  /** A new login: the lines of an earlier one are gone. */
  startLogin(): void {
    this.lines = [];
  }

  /** The connection is gone: the answer to a /motd will not come. */
  connectionLost(): void {
    this.asked = false;
  }

  /**
   * 376: the MOTD is complete. A MOTD the same as the last one this server sent, as a
   * Bouncer sends each time honk opens, shows as one line. /motd shows it all, where you
   * typed it.
   */
  private end(): void {
    const lines = this.lines;
    const asked = this.asked;
    this.lines = [];
    this.asked = false;
    if (lines.length === 0) return;
    const hash = motdHash(lines);
    const unchanged = this.host.lastHash() === hash;
    if (unchanged && !asked) {
      this.host.show(STATUS_BUFFER, unchangedMotdText(lines.length));
      return;
    }
    if (!unchanged) this.host.saveHash(hash);
    const where = asked ? this.host.replyTarget() : STATUS_BUFFER;
    for (const text of lines) this.host.show(where, text);
  }
}
