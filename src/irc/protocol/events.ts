/**
 * The events the manager gets from session.subscribe(), synchronously, once per event,
 * in order (ADR 0005). The protocol work (PONG, registration, batches, request
 * replies) is done before an event is made. Each event carries `ctx`, a snapshot of
 * the state it needs as it was right after its line was handled, so the manager never
 * reads newer state than the event.
 */

import type { Casemapping } from "./casemapping.ts";
import type { SessionState } from "./session.ts";
import type { Lane } from "./sendQueue.ts";
import type { Batch, Line } from "./stream.ts";
import type { Known } from "./view.ts";

export interface Snapshot {
  readonly nick: string;
  readonly casemapping: Casemapping;
  readonly network: string | undefined;
  readonly isBouncer: boolean;
  /** A name folded with this event's casemapping. See nameKey. */
  readonly fold: (name: string) => string;
}

/** Why the NickServ method did not send the password. See "identify-skipped". */
export type IdentifySkipped = "not-a-service" | "not-online" | "no-reply";

interface Base {
  /** 1, 2, 3, ... in the order the events were made. */
  readonly seq: number;
  readonly ctx: Snapshot;
}

export type ProtocolEvent =
  | (Base & {
      readonly kind: "message";
      readonly line: Line;
      readonly view: Known | undefined;
      /**
       * In a chathistory or znc.in/playback batch. Change no live state: take the
       * History from the batch-end instead (historyMessages).
       */
      readonly history: boolean;
      /** Our JOIN that a Bouncer replayed: not a new join, so no "You joined" (#51). */
      readonly replayed: boolean;
      /**
       * The echo of a JOIN honk sent on its own, at login or to rejoin after a
       * reconnect: no "You joined" either, or each restart would add one.
       */
      readonly ownJoin: boolean;
      /** For a KICK of us: the channel's key, which the Session forgets, for a /join back. */
      readonly kickedKey: string | undefined;
      /** For a 442 or 403: it answered a PART we sent (see Session.part), so we are out. */
      readonly answersPart: boolean;
      /**
       * Our nick before this line. `ctx.nick` is after it, so for our own NICK line
       * they differ: nickBefore "goose", ctx.nick "goose2".
       */
      readonly nickBefore: string;
    })
  /** A batch closed. `batch` is the whole tree. */
  | (Base & { readonly kind: "batch-end"; readonly batch: Batch })
  | (Base & { readonly kind: "state"; readonly state: SessionState })
  /** The server refused our nick at login; honk tries `next` (#166). */
  | (Base & { readonly kind: "nick-retry"; readonly tried: string; readonly next: string; readonly numeric: string })
  /** A line over 64 KiB was dropped, unread. */
  | (Base & { readonly kind: "too-long"; readonly bytes: number })
  /**
   * A line from the user or background lane left the send queue now. Pacing can hold
   * a line for seconds, so a delivery timer starts here, not when the app calls
   * send() (see src/irc/outbox.ts). A window marker ("PING :honk-w7", lane "immediate") comes here too: its
   * PONG confirms every line sent before it.
   */
  | (Base & { readonly kind: "sent"; readonly line: string; readonly lane: Lane })
  /**
   * The lag to the server (through a Bouncer, to the Bouncer). `ms` is the round trip
   * time of the last lag probe, unset before the first PONG. `waitingSince` is when the
   * probe that has no PONG yet went, so the app can show the wait growing.
   */
  | (Base & { readonly kind: "lag"; readonly ms: number | undefined; readonly waitingSince: number | undefined })
  | (Base & { readonly kind: "registered"; readonly nick: string; readonly caps: ReadonlySet<string> })
  /**
   * The MOTD has ended (376 or 422), so ISUPPORT is complete, and the Session has not
   * yet sent its own rejoin: a line sent now goes out before those JOINs. Also after a
   * second 001 on the same link.
   */
  | (Base & { readonly kind: "motd-end" })
  /**
   * The NickServ method did not send the password: the WHOIS NickServ before it did
   * not show a network service (#513). "not-a-service": a user holds the nick, as
   * anyone can while services are down. "not-online": no one has the nick (401).
   * "no-reply": no 318 within `timeouts.identify`.
   */
  | (Base & { readonly kind: "identify-skipped"; readonly why: IdentifySkipped })
  /**
   * Time for autojoin. The MOTD has ended, so ISUPPORT is complete. With the NickServ
   * method, the identify is over: 900 came, or 10 s passed. Through a Bouncer that
   * replays our channels, the replay is over. It comes again after a second 001 on the
   * same link (ZNC's upstream reconnected).
   */
  | (Base & {
      readonly kind: "ready";
      /** A copy, so it can't change later. */
      readonly isupport: ReadonlyMap<string, string>;
      /** The account we are logged in as (900), if any. */
      readonly account: string | undefined;
      /** The channels a Bouncer replayed during its replay, in order. Empty without a Bouncer. */
      readonly restored: readonly string[];
    });
