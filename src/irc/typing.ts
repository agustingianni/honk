/**
 * Typing notices (IRCv3 client tag `+typing`, #190): who is typing in a Buffer, from
 * the TAGMSGs of other clients, and the notices honk sends with "sendTyping": true.
 *
 *   @+typing=active :alice!a@h TAGMSG #honk   -> "alice is typing" in #honk, for 6 s
 */

import type { Clock } from "../clock.ts";
import { putBuffer } from "./buffers.ts";
import { casemappingOf, nameKey, sameNick } from "./names.ts";
import type { ServerState } from "../types.ts";

/** How long an "active" notice shows its nick (typing.md). */
export const ACTIVE_FOR_MS = 6_000;
/** How long a "paused" notice shows its nick (typing.md). */
export const PAUSED_FOR_MS = 30_000;

/** The least time between two notices honk sends to one target (typing.md). */
export const SEND_EVERY_MS = 3_000;

/** The values of the `+typing` tag. */
export type TypingState = "active" | "paused" | "done";

/** True for a value of the `+typing` tag: "active", "paused" or "done". */
export function isTypingState(value: string | undefined): value is TypingState {
  return value === "active" || value === "paused" || value === "done";
}

/** What Typing needs from the manager. */
export interface TypingHost {
  server(serverId: string): ServerState | undefined;
  /** False unless "sendTyping" is on and the server lets the tag through. */
  canSend(serverId: string): boolean;
  /** Sends `@+typing=<state> TAGMSG <target>`. */
  send(serverId: string, target: string, state: TypingState): void;
  /** Tells React the state changed. */
  emit(): void;
}

/** One nick shown as typing, and the timer that ends it. */
interface Shown {
  readonly serverId: string;
  readonly buffer: string;
  /** Folded with the server's casemapping. */
  readonly nick: string;
  readonly timer: unknown;
}

/** What honk told one target about your typing. */
interface Told {
  /** When honk last sent a notice to it, on the clock. */
  at: number;
  /** The last notice said "active", and no message or "done" ended it yet. */
  active: boolean;
  /** A "done" that waits for SEND_EVERY_MS to pass since `at`. */
  doneTimer?: unknown;
}

export class Typing {
  /** Each nick shown as typing, by server, Buffer and folded nick. */
  private readonly shown = new Map<string, Shown>();
  /** The targets honk sent a notice to, by server and target. */
  private readonly told = new Map<string, Told>();

  constructor(
    private readonly host: TypingHost,
    private readonly clock: Clock,
  ) {}

  /** A `+typing` notice from `nick` in Buffer `buffer` (its key). */
  received(serverId: string, buffer: string, nick: string, state: TypingState): void {
    if (state === "done") return this.stopped(serverId, buffer, nick);
    const key = this.key(serverId, buffer, nick);
    if (key === undefined) return;
    this.clock.clearTimeout(this.shown.get(key)?.timer);
    const timer = this.clock.setTimeout(() => this.end(key), state === "active" ? ACTIVE_FOR_MS : PAUSED_FOR_MS);
    this.shown.set(key, { serverId, buffer, nick: this.fold(serverId, nick), timer });
    this.setShown(serverId, buffer, nick, true);
  }

  /** `nick` stopped typing in Buffer `buffer`: a done notice, or a message from them. */
  stopped(serverId: string, buffer: string, nick: string): void {
    const key = this.key(serverId, buffer, nick);
    if (key !== undefined) this.end(key);
  }

  /** `nick` left the server (QUIT): it types nowhere now. */
  quit(serverId: string, nick: string): void {
    const folded = this.fold(serverId, nick);
    for (const [key, s] of this.shown) if (s.serverId === serverId && s.nick === folded) this.end(key);
  }

  /**
   * The input for `target` holds `text` now, after a change you made. Sends "active"
   * while there is text that is not a slash command, at most every SEND_EVERY_MS, and
   * "done" once when that text goes away without being sent.
   */
  typed(serverId: string, target: string, text: string): void {
    const key = `${serverId}\0${target}`;
    const told = this.told.get(key);
    const typing = text !== "" && !text.startsWith("/");
    if (!typing) {
      if (told?.active && told.doneTimer === undefined) {
        const wait = Math.max(0, told.at + SEND_EVERY_MS - this.clock.now());
        told.doneTimer = this.clock.setTimeout(() => {
          told.doneTimer = undefined;
          this.notify(serverId, target, "done");
        }, wait);
      }
      return;
    }
    if (told?.doneTimer !== undefined) {
      this.clock.clearTimeout(told.doneTimer);
      told.doneTimer = undefined;
    }
    if (told && this.clock.now() - told.at < SEND_EVERY_MS) return;
    this.notify(serverId, target, "active");
  }

  /** You sent a message to `target`: it ends your typing there, with no "done". */
  sentMessage(serverId: string, target: string): void {
    const told = this.told.get(`${serverId}\0${target}`);
    if (!told) return;
    this.clock.clearTimeout(told.doneTimer);
    told.doneTimer = undefined;
    told.active = false;
  }

  /** Sends `state` to `target` when "sendTyping" is on and the server lets it through. */
  private notify(serverId: string, target: string, state: "active" | "done"): void {
    if (!this.host.canSend(serverId)) return;
    this.told.set(`${serverId}\0${target}`, { at: this.clock.now(), active: state === "active" });
    this.host.send(serverId, target, state);
  }

  /** The connection to the server ended: nobody there is typing for honk any more. */
  reset(serverId: string): void {
    for (const [key, s] of this.shown) if (s.serverId === serverId) this.end(key);
    for (const [key, told] of this.told) {
      if (!key.startsWith(`${serverId}\0`)) continue;
      this.clock.clearTimeout(told.doneTimer);
      this.told.delete(key);
    }
  }

  private end(key: string): void {
    const s = this.shown.get(key);
    if (!s) return;
    this.clock.clearTimeout(s.timer);
    this.shown.delete(key);
    this.setShown(s.serverId, s.buffer, s.nick, false);
  }

  private fold(serverId: string, nick: string): string {
    return nameKey(nick, casemappingOf(this.host.server(serverId)));
  }

  /** The key in `shown` for `nick` in `buffer`. Undefined when the server is gone. */
  private key(serverId: string, buffer: string, nick: string): string | undefined {
    if (!this.host.server(serverId)) return undefined;
    return `${serverId}\0${buffer}\0${this.fold(serverId, nick)}`;
  }

  /** Adds `nick` to the Buffer's typing list, or removes it, in any case. */
  private setShown(serverId: string, buffer: string, nick: string, on: boolean): void {
    const server = this.host.server(serverId);
    const buf = server?.buffers[buffer];
    if (!server || !buf) return;
    const mapping = casemappingOf(server);
    const now = buf.typing ?? [];
    const has = now.some((n) => sameNick(n, nick, mapping));
    if (on === has) return;
    const next = on ? [...now, nick] : now.filter((n) => !sameNick(n, nick, mapping));
    putBuffer(server, buffer, { ...buf, typing: next });
    this.host.emit();
  }
}
