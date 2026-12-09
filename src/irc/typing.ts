/**
 * Typing notices (IRCv3 client tag `+typing`, #190): who is typing in a Buffer, from
 * the TAGMSGs of other clients, and the notices honk sends with "sendTyping": true.
 *
 *   @+typing=active :alice!a@h TAGMSG #honk   -> "alice is typing" in #honk, for 6 s
 */

import type { Clock } from "../clock.ts";
import { findBuffer, putBuffer } from "./buffers.ts";
import { casemappingOf, sameNick } from "./names.ts";
import { nameKey } from "./protocol/casemapping.ts";
import type { BufferName, ServerState } from "../types.ts";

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
  /** Sends `@+typing=<state> TAGMSG <target>`. A refusal comes back as `refused`. */
  send(serverId: string, target: BufferName, state: TypingState): void;
  /** Tells React the state changed. */
  emit(): void;
}

/** One nick shown as typing, and the timer that ends it. */
interface Shown {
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
  /** The server refused a notice to it, such as a 404 in a +m channel: send it no more. */
  refused?: boolean;
}

/** The typing on one server. */
interface ServerTyping {
  /** Each nick shown as typing, by Buffer and folded nick. */
  readonly shown: Map<string, Shown>;
  /** What honk told each target about your typing, by target. */
  readonly told: Map<string, Told>;
}

export class Typing {
  private readonly servers = new Map<string, ServerTyping>();

  constructor(
    private readonly host: TypingHost,
    private readonly clock: Clock,
  ) {}

  /** A `+typing` notice from `nick` in Buffer `buffer` (its key). */
  received(serverId: string, buffer: string, nick: string, state: TypingState): void {
    if (state === "done") return this.stopped(serverId, buffer, nick);
    const server = this.host.server(serverId);
    if (!findBuffer(server, buffer)) return;
    const { shown } = this.of(serverId);
    const folded = nameKey(nick, casemappingOf(server));
    const key = `${buffer}\0${folded}`;
    this.clock.clearTimeout(shown.get(key)?.timer);
    const timer = this.clock.setTimeout(() => this.end(serverId, key), state === "active" ? ACTIVE_FOR_MS : PAUSED_FOR_MS);
    shown.set(key, { buffer, nick: folded, timer });
    this.setShown(serverId, buffer, nick, true);
  }

  /** `nick` stopped typing in Buffer `buffer`: a done notice, or a message from them. */
  stopped(serverId: string, buffer: string, nick: string): void {
    if (this.someoneTypes(serverId)) this.end(serverId, `${buffer}\0${this.fold(serverId, nick)}`);
  }

  /** `nick` left the server (QUIT), or took a new nick: it types nowhere now. */
  quit(serverId: string, nick: string): void {
    if (!this.someoneTypes(serverId)) return;
    const folded = this.fold(serverId, nick);
    for (const [key, s] of this.of(serverId).shown) if (s.nick === folded) this.end(serverId, key);
  }

  /** True when someone on the server shows as typing. Cheap: for every incoming line. */
  someoneTypes(serverId: string): boolean {
    return (this.servers.get(serverId)?.shown.size ?? 0) > 0;
  }

  /**
   * The input for `target` holds `text` now, after a change you made. Sends "active"
   * while there is text that is not a slash command (but /me, which sends a message
   * too), at most every SEND_EVERY_MS, and "done" once when that text goes away
   * without being sent.
   */
  typed(serverId: string, target: BufferName, text: string): void {
    const told = this.servers.get(serverId)?.told.get(target);
    if (told?.refused) return;
    const typing = text !== "" && (!text.startsWith("/") || /^\/me /i.test(text));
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
    if (told) this.cancelDone(told);
    if (told && this.clock.now() - told.at < SEND_EVERY_MS) return;
    this.notify(serverId, target, "active");
  }

  /** You sent a message to `target`: it ends your typing there, with no "done". */
  sentMessage(serverId: string, target: BufferName): void {
    const told = this.servers.get(serverId)?.told.get(target);
    if (told) this.quiet(told, false);
  }

  /**
   * The server refused a notice to `target`, such as 401 for a nick that left or 404
   * in a +m channel: honk sends it no more until you send it a message.
   */
  refused(serverId: string, target: BufferName): void {
    const told = this.servers.get(serverId)?.told.get(target);
    if (told) this.quiet(told, true);
  }

  /**
   * Nobody types in Buffer `buffer` any more: you were kicked from it, or it was
   * renamed, merged or closed. A Buffer that took another's place starts empty too.
   */
  clearBuffer(serverId: string, buffer: string): void {
    const shown = this.servers.get(serverId)?.shown;
    for (const [key, s] of shown ?? []) if (s.buffer === buffer) this.drop(serverId, key);
    const server = this.host.server(serverId);
    const buf = findBuffer(server, buffer);
    if (!server || !buf?.typing?.length) return;
    putBuffer(server, buffer, { ...buf, typing: [] });
    this.host.emit();
  }

  /** The connection to the server ended: nobody there is typing for honk any more. */
  reset(serverId: string): void {
    const typing = this.servers.get(serverId);
    if (!typing) return;
    for (const key of typing.shown.keys()) this.end(serverId, key);
    for (const told of typing.told.values()) this.clock.clearTimeout(told.doneTimer);
    this.servers.delete(serverId);
  }

  /**
   * "sendTyping" goes off: a "done" to each target that sees you typing now, sent while
   * the notices can still go out.
   */
  stopSending(): void {
    for (const [serverId, typing] of this.servers) {
      for (const [target, told] of typing.told) {
        if (!told.active || told.refused) continue;
        this.cancelDone(told);
        this.notify(serverId, target, "done");
      }
    }
  }

  /** Sends `state` to `target` when "sendTyping" is on and the server lets it through. */
  private notify(serverId: string, target: BufferName, state: "active" | "done"): void {
    if (!this.host.canSend(serverId)) return;
    this.of(serverId).told.set(target, { at: this.clock.now(), active: state === "active" });
    this.host.send(serverId, target, state);
  }

  /** Your typing to that target is over: no "done" waits, and with `refused`, no more notices. */
  private quiet(told: Told, refused: boolean): void {
    this.cancelDone(told);
    told.active = false;
    told.refused = refused;
  }

  private cancelDone(told: Told): void {
    this.clock.clearTimeout(told.doneTimer);
    told.doneTimer = undefined;
  }

  private of(serverId: string): ServerTyping {
    let typing = this.servers.get(serverId);
    if (!typing) this.servers.set(serverId, (typing = { shown: new Map(), told: new Map() }));
    return typing;
  }

  /** Ends the nick shown under `key`, and takes it off the Buffer's typing list. */
  private end(serverId: string, key: string): void {
    const s = this.drop(serverId, key);
    if (s) this.setShown(serverId, s.buffer, s.nick, false);
  }

  /** Forgets the nick shown under `key` and stops its timer. Returns what it held. */
  private drop(serverId: string, key: string): Shown | undefined {
    const shown = this.servers.get(serverId)?.shown;
    const s = shown?.get(key);
    if (!s) return undefined;
    this.clock.clearTimeout(s.timer);
    shown!.delete(key);
    return s;
  }

  private fold(serverId: string, nick: string): string {
    return nameKey(nick, casemappingOf(this.host.server(serverId)));
  }

  /** Adds `nick` to the Buffer's typing list, or removes it, in any case. */
  private setShown(serverId: string, buffer: string, nick: string, on: boolean): void {
    const server = this.host.server(serverId);
    const buf = findBuffer(server, buffer);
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
