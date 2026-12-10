/**
 * History: the Lines a server sends again when honk asks (CHATHISTORY). The answer is
 * one batch, or a FAIL. This module sends the requests of a /history (older Lines) and
 * of the Log (a fill, see logSync.ts), and matches each answer to its request. The
 * manager sends the other requests with requestHistory: the latest Lines on your own
 * JOIN (onOwnJoin). MissedDms sends those of the DMs you missed (see missedDms.ts).
 *
 * The lines of a batch also stream live, marked History, and change nothing there.
 * They go to the screen and the Log once the batch closes (History.batchEnd):
 *
 *   CHATHISTORY BEFORE #rust timestamp=... 50   (label history-3)
 *   BATCH +b chathistory #rust                   (label history-3)
 *   ... 12 lines ...
 *   BATCH -b                                     -> 12 Lines at the top of #rust
 *
 * src/irc/protocol/history.ts is the layer below: the CHATHISTORY command and the
 * batch types.
 */

import { relayedWithPrefix } from "./bridges.ts";
import { makeMessage } from "./buffers.ts";
import { isShown } from "./chat.ts";
import { type IgnoreType, ignoreTypeOf } from "./ignore.ts";
import { lineTags } from "./ircLine.ts";
import { timestampParam } from "./protocol/message.ts";
import type { LineTime } from "../clock.ts";
import type { LatestReply } from "./offlineTimes.ts";
import type { LogHistory } from "./logRecorder.ts";
import { routeLine, STATUS_BUFFER, UNKNOWN_SENDER } from "./names.ts";
import { isHistoryService } from "./readMarker.ts";
import { HistoryBatch } from "./replay.ts";
import { FILL_LIMIT, LATEST_LIMIT, PAGE_OVERLAP_MS, type Fill } from "../log/logSync.ts";
import { BACKFILL_TARGETS, type BackfillPage } from "../log/backfill.ts";
import {
  clampLimit,
  HISTORY_TYPES,
  historyMessages,
  linesOf,
  nickOf,
  parseCtcp,
  type Batch,
  type Line,
  type Session,
} from "./protocol/index.ts";
import type { BufferName, ChatMessage } from "../types.ts";

/** A History request waiting for its reply: a /history, or a fill or a backfill page for the Log. */
export interface HistoryRequest {
  /** The buffer it was typed in, or the one it fills, as nameKey. */
  target: string;
  /**
   * The label tag sent with it, when the server has labeled-response. The server copies
   * it onto the reply, so a FAIL or a batch matches this request and no other.
   */
  label?: string;
  /** Set for the Log's own request, which fills a gap in the Log. See logSync.ts. */
  fill?: Fill;
  /** Set for a page of the backfill, which goes to the Log only. See backfill.ts. */
  backfill?: BackfillPage;
  /** Set for the backfill's CHATHISTORY TARGETS. Its `target` is "". */
  backfillTargets?: true;
  /** When honk queued it (Date.now). Without a label it waits HISTORY_REPLY_MS for its reply. */
  askedAt?: number;
  /** Set for a /history. */
  history?: {
    /** How many lines it asked for. */
    asked: number;
    /** The oldest Line on screen when it was asked: the batch's Lines go before it. */
    beforeLineId?: string;
    /** The time it asked from, in ms: only a line older than it is older. Unset for LATEST. */
    before?: number;
  };
}

/**
 * How long a History request without a label waits for its reply, from when honk
 * queued it. A request whose reply never comes must not stay until the connection
 * ends, or it takes the reply to a later request for its Buffer (#194). A server
 * answers in well under a second, but the request may first wait in honk's background
 * lane: without SAFERATE that lane sends about one line a second, and a join of many
 * channels queues a LATEST and a WHO for each. A labeled request can't take another's
 * reply, so it waits until the connection ends.
 */
export const HISTORY_REPLY_MS = 5 * 60_000;

/**
 * CHATHISTORY, on the background lane, with a label when there is one. `limit` must be
 * clamped to the server's page cap already (#147).
 */
export function requestHistory(
  session: Session,
  subcommand: "LATEST" | "BEFORE" | "AFTER",
  target: BufferName,
  anchor: string,
  limit: number,
  label?: string,
): void {
  session.send("CHATHISTORY", [subcommand, target, anchor, String(limit)], {
    ...(label === undefined ? {} : { tags: { label } }),
    lane: "background",
  });
}

/** Counts the labels sent with History requests, so each one is new on its connection. */
let historyLabels = 0;

/** A new label for a History request, or none if the server has no labeled-response. */
function historyLabel(session: Session): string | undefined {
  return session.caps.has("labeled-response") ? `history-${++historyLabels}` : undefined;
}

/**
 * Sends CHATHISTORY AFTER for a fill of the Log, FILL_LIMIT lines or the server's page
 * cap (#147), and adds it to `pending`, so its batch goes to the Log as that fill.
 */
export function askFill(
  session: Session,
  pending: HistoryRequest[],
  target: BufferName,
  targetKey: string,
  fill: Fill,
): void {
  const limit = clampLimit(FILL_LIMIT, session.chathistoryLimit);
  const label = historyLabel(session);
  pending.push({ target: targetKey, label, askedAt: Date.now(), fill });
  requestHistory(session, "AFTER", target, timestampParam(fill.after), limit, label);
}

/**
 * Sends a page of the backfill, BEFORE its time or LATEST, clamped to the server's page
 * cap (#147), and adds it to `pending`, so its batch goes to the Log only.
 */
export function askBackfill(session: Session, pending: HistoryRequest[], targetKey: string, page: BackfillPage): void {
  const limit = clampLimit(page.limit, session.chathistoryLimit);
  const label = historyLabel(session);
  pending.push({ target: targetKey, label, askedAt: Date.now(), backfill: page });
  if (page.before === undefined) requestHistory(session, "LATEST", page.target, "*", limit, label);
  else requestHistory(session, "BEFORE", page.target, timestampParam(page.before), limit, label);
}

/** CHATHISTORY TARGETS from `from` to `to`, on the background lane, with a label when there is one. */
export function requestTargets(session: Session, from: number, to: number, limit: number, label?: string): void {
  session.send("CHATHISTORY", ["TARGETS", timestampParam(from), timestampParam(to), String(limit)], {
    ...(label === undefined ? {} : { tags: { label } }),
    lane: "background",
  });
}

/**
 * Sends CHATHISTORY TARGETS for the backfill, BACKFILL_TARGETS or the server's page cap,
 * and adds it to `pending`. Its label tells its reply apart from the one for the DMs
 * you missed: the backfill runs only with labeled-response (see LogRecorder.ready).
 */
export function askBackfillTargets(session: Session, pending: HistoryRequest[], from: number, to: number): void {
  const label = historyLabel(session);
  pending.push({ target: "", label, askedAt: Date.now(), backfillTargets: true });
  requestTargets(session, from, to, clampLimit(BACKFILL_TARGETS, session.chathistoryLimit), label);
}

/**
 * The oldest line of the last History batch of a Buffer, an Event too: its time and
 * how many lines of the batch have that time. Events go to the Log only (see
 * batchEnd), so in a busy channel the oldest chat Line on screen can be much newer,
 * or missing (#150).
 */
export interface HistoryEdge {
  time: number;
  count: number;
}

/**
 * Sends the CHATHISTORY of a /history: up to `limit` Lines older than the oldest chat
 * Line in `messages`, or than `edge` when that is older. With neither it asks for the
 * latest ones. It adds the request to `pending`, so its batch goes before that Line.
 *
 *   oldest chat Line at 21:35:07, two Lines at that time, limit 50
 *     -> CHATHISTORY BEFORE #rust timestamp=<21:35:07 + PAGE_OVERLAP_MS> 52
 *   no chat Line, edge { 21:35:02, 1 }, limit 50
 *     -> CHATHISTORY BEFORE #rust timestamp=<21:35:02 + PAGE_OVERLAP_MS> 51
 */
export function askOlder(
  session: Session,
  pending: HistoryRequest[],
  target: BufferName,
  targetKey: string,
  messages: readonly ChatMessage[],
  limit: number,
  edge?: HistoryEdge,
): void {
  const first = messages.findIndex((m) => m.kind === "message" || m.kind === "action" || m.kind === "notice");
  const oldest = messages[first];
  // It asks just after the oldest Line, as a fill's page does (see PAGE_OVERLAP_MS).
  // The Lines on screen with its time come back as Replays, so they are asked for
  // on top. The buffer is in time order, so they follow it.
  let time = oldest?.timestamp;
  let replays = 0;
  while (oldest && messages[first + replays]?.timestamp === time) replays++;
  if (edge && (time === undefined || edge.time <= time)) {
    // The Lines at that time on screen are mostly the edge's own, so the larger count.
    replays = edge.time === time ? Math.max(replays, edge.count) : edge.count;
    time = edge.time;
  }
  // At most the server's page cap (#147), or a full page would look like the end.
  const asked = clampLimit(limit + replays, session.chathistoryLimit);
  const label = historyLabel(session);
  pending.push({ target: targetKey, label, askedAt: Date.now(), history: { asked, beforeLineId: oldest?.id, before: time } });
  const [subcommand, anchor] =
    time !== undefined
      ? (["BEFORE", timestampParam(time + PAGE_OVERLAP_MS)] as const)
      : (["LATEST", "*"] as const);
  requestHistory(session, subcommand, target, anchor, asked, label);
}

/** The label of a reply: on the line, or on a batch around it (labeled-response, #44). */
export function labelOf(tags: ReadonlyMap<string, string>, batch: Batch | undefined): string | undefined {
  let label = tags.get("label");
  for (let b = batch; label === undefined && b; b = b.parent) label = b.tags.get("label");
  return label;
}

/**
 * Takes the /history request that a history batch answers out of `pending`. A labeled
 * batch matches by label. An unlabeled one (the server has no labeled-response) matches
 * an unlabeled request for the same target that it can answer (#194):
 *
 * - A /history asked for Lines older than its `before`. A batch with a newer Line, at
 *   `newest`, answers another request.
 * - A request older than HISTORY_REPLY_MS is dropped: its reply most likely never comes.
 *
 * Returns undefined when the batch answers no request, such as the history honk
 * fetches on join.
 *
 *   pending [{ target: "#a", label: "h1" }], batch label "h1"         -> the #a request
 *   pending [{ target: "#a" }],              no label, batch target #a -> the #a request
 *   pending [{ target: "#a", label: "h1" }], no label, batch target #a -> undefined
 *   pending [{ target: "#a", history: { before: 10:00 } }], no label, batch target #a,
 *     newest Line 10:05                                               -> undefined
 */
export function takeHistoryRequest(
  pending: HistoryRequest[],
  label: string | undefined,
  targetKey: string,
  newest?: number,
): HistoryRequest | undefined {
  if (label === undefined) {
    const expired = Date.now() - HISTORY_REPLY_MS;
    for (let i = pending.length - 1; i >= 0; i--) {
      const r = pending[i]!;
      if (r.label === undefined && (r.askedAt ?? Infinity) < expired) pending.splice(i, 1);
    }
  }
  const i =
    label !== undefined
      ? pending.findIndex((r) => r.label === label)
      : pending.findIndex(
          (r) =>
            r.label === undefined &&
            r.target === targetKey &&
            (newest ?? -Infinity) <= (r.history?.before ?? Infinity),
        );
  return i === -1 ? undefined : pending.splice(i, 1)[0];
}

/** The CHATHISTORY subcommands, which come before the target in a FAIL's context. */
const HISTORY_SUBCOMMANDS = new Set(["LATEST", "BEFORE", "AFTER", "AROUND", "BETWEEN", "TARGETS"]);

/**
 * The target a FAIL CHATHISTORY names. The spec form is
 * `FAIL CHATHISTORY <code> <subcommand> <target> :<description>`, so after a subcommand
 * the next param is the target, even one honk has no buffer for. Some servers leave out
 * the subcommand; then the target is the first param for which `known` says yes.
 *
 *   ["LATEST", "#a", "*"], known -  -> "#a"
 *   ["BEFORE", "after"],   known -  -> "after"  (a DM with the nick "after")
 *   ["#a"],                known #a -> "#a"
 *   ["#a"],                known -  -> undefined
 */
export function historyFailTarget(
  context: string[],
  known: (name: string) => boolean,
): string | undefined {
  if (HISTORY_SUBCOMMANDS.has((context[0] ?? "").toUpperCase())) {
    const target = context[1];
    return target && target !== "*" ? target : undefined;
  }
  return context.find(known);
}

/**
 * Takes the /history request a FAIL CHATHISTORY answers out of `pending`, the way
 * takeHistoryRequest does for a batch. A labeled FAIL matches by label. An unlabeled one
 * matches an unlabeled request for the target it names. An unlabeled FAIL that names no
 * target can't say which request it answers, so every unlabeled request stops waiting;
 * labeled ones still get their own reply.
 *
 * Without labels, a FAIL for the history honk fetches on join looks the same as a FAIL
 * for a /history in that channel, so it can take that /history request. Its own reply
 * then shows nothing.
 *
 *   [#a h1, #b h2], FAIL label h2      -> the #b request, leaves [#a h1]
 *   [#a, #b],       FAIL no label, #b  -> the #b request, leaves [#a]
 *   [#a h1],        FAIL no label, #a  -> undefined, leaves [#a h1]  (the join fetch failed)
 *   [#a, #b h2],    FAIL no label, none -> undefined, leaves [#b h2]
 */
export function takeFailedHistoryRequest(
  pending: HistoryRequest[],
  label: string | undefined,
  targetKey: string | undefined,
): HistoryRequest | undefined {
  if (label !== undefined || targetKey !== undefined) {
    return takeHistoryRequest(pending, label, targetKey ?? "");
  }
  for (let i = pending.length - 1; i >= 0; i--) {
    if (pending[i]!.label === undefined) pending.splice(i, 1);
  }
  return undefined;
}

/** What History needs from the manager, for its server. */
export interface HistoryHost {
  /** Your nick now: a History line from it is yours. */
  nick(): string;
  /** The key of a nick or a Buffer name, in the server's casemapping (see nameKey). */
  fold(name: string): string;
  /** The server's channel prefixes, such as "#&" (see chantypesOf). */
  chantypes(): string;
  /**
   * Shows a Line in a Buffer, and opens the Buffer if it has to. `replays` counts the
   * Replays of this batch in that Buffer (see replay.ts). The Line goes before the Line
   * with id `beforeLineId`, if the Buffer still has it. Returns true only if the Buffer
   * got a new Line: false for a Replay, or when there is no Buffer to show it in.
   */
  show(buffer: string, message: ChatMessage, replays?: HistoryBatch, beforeLineId?: string): boolean;
  /** REDACT <target> <msgid>: deletes that Line on screen and in the Log, now or when it comes. */
  redact(line: Line): void;
  /** The Log's side of a batch for `target`, when honk keeps a Log. See LogRecorder.history. */
  log(target: string, request: HistoryRequest | undefined): LogHistory | undefined;
  /**
   * The latest History of `target` came: the reply to the request on a JOIN or for a DM,
   * not to a /history or a fill. It may fill an Offline time. See offlineTimes.ts.
   */
  latestCame(target: string, reply: LatestReply): void;
  /** True if you ignore the sender `source` of a line of this type (see ignore.ts). The Log still keeps it. */
  ignored(source: string | undefined, type: IgnoreType | undefined): boolean;
  /** `message`, from `source` in `target`, as a Relayed line when a Bridge bot sent it (#769); else `message`. */
  relay(source: string | undefined, target: string, message: ChatMessage): ChatMessage;
  /** True if the server has Bridge bots, so a line may be relayed. */
  hasBridges(): boolean;
}

/**
 * The oldest line of `messages` with a server time, and how many have that time.
 * Undefined when there is none.
 *
 *   JOIN 21:35:02, PART 21:35:02, PRIVMSG 21:35:03 -> { time: 21:35:02, count: 2 }
 */
export function edgeOf(messages: readonly LineTime[]): HistoryEdge | undefined {
  let edge: HistoryEdge | undefined;
  for (const { time, timeFromServer } of messages) {
    if (!timeFromServer) continue;
    if (!edge || time < edge.time) edge = { time, count: 1 };
    else if (time === edge.time) edge.count++;
  }
  return edge;
}

/** The newest server time of `messages`, or undefined when none has one. */
function newestOf(messages: readonly LineTime[]): number | undefined {
  let newest: number | undefined;
  for (const { time, timeFromServer } of messages) {
    if (timeFromServer && (newest === undefined || time > newest)) newest = time;
  }
  return newest;
}

/**
 * The History of one server: its requests that wait for their reply, and where the
 * History of each Buffer reached back to. Each server has its own, so nothing here
 * takes a server id.
 */
export class History {
  /**
   * @param pending The History requests that wait for their batch or FAIL, oldest first.
   * @param edges Where the History of each Buffer (by nameKey) reached back to, oldest so
   *   far: the next /history asks from there (see askOlder). Both start empty; a test
   *   may give its own.
   */
  constructor(
    private readonly host: HistoryHost,
    private readonly pending: HistoryRequest[] = [],
    private readonly edges = new Map<string, HistoryEdge>(),
  ) {}

  /** A /history: asks for Lines older than those of `target` on screen. See askOlder. */
  askOlder(session: Session, target: BufferName, messages: readonly ChatMessage[], limit: number): void {
    const targetKey = this.host.fold(target);
    askOlder(session, this.pending, target, targetKey, messages, limit, this.edges.get(targetKey));
  }

  /** A fill of the Log. See askFill. */
  askFill(session: Session, target: BufferName, fill: Fill): void {
    askFill(session, this.pending, target, this.host.fold(target), fill);
  }

  /** A page of the backfill. See askBackfill. */
  askBackfill(session: Session, page: BackfillPage): void {
    askBackfill(session, this.pending, this.host.fold(page.target), page);
  }

  /** The backfill's CHATHISTORY TARGETS. See askBackfillTargets. */
  askBackfillTargets(session: Session, from: number, to: number): void {
    askBackfillTargets(session, this.pending, from, to);
  }

  /** True if a request for `target` waits for its reply. */
  hasRequest(target: string): boolean {
    return this.pending.some((r) => r.target === this.host.fold(target));
  }

  /** Takes the request a FAIL CHATHISTORY answers. See takeFailedHistoryRequest. */
  takeFailed(label: string | undefined, target: string | undefined): HistoryRequest | undefined {
    return takeFailedHistoryRequest(this.pending, label, target === undefined ? undefined : this.host.fold(target));
  }

  /** Takes the request a TARGETS batch with this label answers: the backfill's, if any. */
  takeTargets(label: string): HistoryRequest | undefined {
    return takeHistoryRequest(this.pending, label, "");
  }

  /** The next /history of `target` asks from its own Lines, as in a new Buffer. */
  forgetEdge(target: string): void {
    this.edges.delete(this.host.fold(target));
  }

  /** Forgets the requests: the connection that would answer them is gone, or their keys no longer match. */
  forgetRequests(): void {
    this.pending.length = 0;
  }

  /**
   * A batch closed. If it is History (chathistory, or ZNC's znc.in/playback), its chat
   * Lines go to the screen and its lines to the Log. A waiting /history or fill of the
   * Log is found by label (on the batch, or on a labeled-response batch around
   * it), or by target.
   */
  batchEnd(session: Session, batch: Batch): void {
    if (!HISTORY_TYPES.includes(batch.type)) return;
    // An inner History batch is part of the outer one, which comes whole later.
    for (let b = batch.parent; b; b = b.parent) if (HISTORY_TYPES.includes(b.type)) return;

    // The batch's messages. A draft/multiline message is one, with its lines joined.
    const messages = historyMessages(batch);
    const batchTarget = batch.params[0];
    const request = batchTarget
      ? takeHistoryRequest(
          this.pending,
          labelOf(batch.tags, batch.parent),
          this.host.fold(batchTarget),
          newestOf(messages),
        )
      : undefined;
    // A request of the Log's own (a fill) goes to the screen too: the screen shows the
    // Log's Lines, so a gap the fill closes in the Log must close on screen. See logSync.ts.
    // A backfill page goes to the Log only: nothing shows, no Buffer opens. See backfill.ts.
    const logOnly = request?.backfill !== undefined;
    const logHistory = this.host.log(batchTarget ?? "", request);
    // Whether the screen got a Line it did not have. A /history asks from the time of
    // the oldest Line on screen, so it may bring only Replays.
    let anyNew = false;
    // For the latest History: the time of its oldest Line, and of each new chat Line.
    let oldest = Infinity;
    const newTimes: number[] = [];
    // The Replay counts of this batch, per buffer. See replay.ts.
    const batchReplays = new Map<string, HistoryBatch>();
    // A line from your nick is yours.
    const you = this.host.fold(this.host.nick());
    // Its REDACTs go first: a Line of this batch they delete then shows deleted when it
    // comes, so it never counts as unread or as a Mention (see redaction.ts).
    for (const { lines } of messages) {
      const line = lines[0];
      if (line?.msg.command === "REDACT") this.host.redact(line);
    }
    for (const message of messages) {
      const msg = message.lines[0]?.msg;
      if (!msg || msg.command === "REDACT") continue;
      const cmd = msg.command;
      const tags = lineTags(message, message.msgid, msg.tags.has("bot"));
      // Events and topics (draft/event-playback) go to the Log only. See logRecorder.ts.
      if (cmd !== "PRIVMSG" && cmd !== "NOTICE") {
        logHistory?.event(message.view, tags);
        continue;
      }

      const from = nickOf(msg) || UNKNOWN_SENDER;
      const v = message.view;
      const rawText = v?.type === "privmsg" || v?.type === "notice" ? v.text : (msg.params[1] ?? "");
      const ctcp = parseCtcp(rawText);
      if (!isShown(cmd === "NOTICE" ? "notice" : "privmsg", ctcp)) continue;
      const isSelf = this.host.fold(from) === you;
      // A line to "@#rust" (its ops only) goes to #rust, marked "[@]", as it does live.
      const routed = routeLine(msg.params[0] ?? STATUS_BUFFER, ctcp ? ctcp.text : rawText, from, isSelf, session.isupport.statusmsg, this.host.chantypes());
      const target = batchTarget || routed.target;
      const { text } = routed;
      const msgKind = cmd === "NOTICE" ? "notice" : ctcp ? "action" : "message";
      const key = this.host.fold(target);
      let replays = batchReplays.get(key);
      if (!replays) batchReplays.set(key, (replays = new HistoryBatch()));
      // An Ergo HistServ line is an Event played back as a PRIVMSG, for a client without
      // draft/event-playback (#134). It shows as an Event, with its text as it came: Ergo
      // translates it, so honk can't tell a join from a part. The Log drops it by its
      // nick (LogRecorder.history). A NOTICE from HistServ is its reply to a command.
      //   :HistServ PRIVMSG #rust :dave joined the channel -> an Event "dave joined the channel"
      const event = cmd === "PRIVMSG" && isHistoryService(from);

      const raw = makeMessage(event ? "join" : msgKind, text, {
        from: event ? undefined : from,
        tags,
        isSelf,
        isHistory: true,
        ...(tags.bot && !isSelf && !event && { bot: true }),
      });
      const sent = ctcp ? ctcp.text : rawText;
      const relays = !isSelf && !event && this.host.hasBridges();
      const shown = relays ? relayedWithPrefix(raw, sent, (m) => this.host.relay(msg.source, target, m)) : raw;
      // A line of someone you ignore goes to the Log only (#361), as does a Relayed
      // line whose real name you ignore.
      const type = ignoreTypeOf(cmd.toLowerCase(), ctcp);
      const hidden = this.host.ignored(msg.source, type) || (shown.relay !== undefined && this.host.ignored(shown.from, type));
      const isNew = !logOnly && !hidden && this.host.show(target, shown, replays, request?.history?.beforeLineId);
      anyNew ||= isNew;
      if (!request) {
        const time = shown.timestamp;
        oldest = Math.min(oldest, time);
        if (isNew && !event) newTimes.push(time);
      }
      // After the screen: a Buffer this opens loads the Log, and must not find this
      // Line there already, or the screen drops it as a Replay without its badge.
      logHistory?.add(target, { kind: msgKind, from, text, tags, self: isSelf });
    }
    // Asks for the History the Log misses, if any. See logSync.ts. A batch honk closed
    // (a limit, or a disconnect) may have lost Lines after its cut, so its gap stays open.
    // Every wire line counts, also each line of a multiline message: a page that looks
    // fuller than it is costs one more request, not a gap.
    const wireLines = [...linesOf(batch)].length;
    const asked = clampLimit(LATEST_LIMIT, session.chathistoryLimit);
    logHistory?.end({ lines: wireLines, asked, incomplete: batch.incomplete });
    if (!request && batchTarget) {
      this.host.latestCame(batchTarget, {
        newTimes,
        oldest,
        full: wireLines >= asked,
        incomplete: batch.incomplete,
      });
    }
    // The latest History and a /history move the edge the next /history asks from back,
    // with their Events too: those count toward the limit but go to the Log only (#150).
    // Never forward: the latest History after a reconnect must not undo /history pages.
    const edge = !request || request.history ? edgeOf(messages) : undefined;
    if (edge && batchTarget) {
      const key = this.host.fold(batchTarget);
      const known = this.edges.get(key);
      if (!known || edge.time < known.time) this.edges.set(key, edge);
    }
    // It also says nothing about what is older.
    if (batch.incomplete) return;
    // A /history that found nothing older says so, instead of nothing happening. An Event
    // older than where it asked from is older too, though it goes to the Log only (#150).
    // A full batch of Replays may have more behind it, so it does not say so.
    const history = request?.history;
    if (!history || !batchTarget || anyNew || wireLines >= history.asked) return;
    const { before } = history;
    if (!messages.some((m) => before === undefined || (m.timeFromServer && m.time < before))) {
      this.host.show(
        batchTarget,
        makeMessage("system", `The server has no older messages in ${batchTarget}.`),
      );
    }
  }
}
