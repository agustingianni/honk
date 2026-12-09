/**
 * Turns what happens on a connection into Lines for the Log (src/log/log.ts). IrcManager
 * says what happened; this decides what enters the Log, and when:
 *
 *   alice: hello goose          -> a Chat line, a Mention
 *   bob left #honk              -> an Event
 *   you: brb                    -> logged when its Echo comes, with the server's msgid;
 *                                  without echo-message, when the delivery check confirms it
 *   REDACT #honk <msgid>        -> the Line is marked, and kept
 *   a CHATHISTORY batch         -> each Line gets the Replay check (ADR 0003), its
 *                                  Events too (draft/event-playback)
 *
 * *status is never logged. It also asks for the History the Log misses after a
 * reconnect (see logSync.ts).
 */

import { isChannelName } from "./names.ts";
import { DEFAULT_CASEMAPPING } from "./protocol/casemapping.ts";
import type { ChatMessage } from "../types.ts";
import type { LineTags } from "./ircLine.ts";
import { type Known, type Line, nickOf, type ViewOf } from "./protocol/index.ts";
import { isHistoryService } from "./readMarker.ts";
import { HistoryBatch } from "./replay.ts";
import type { SentLine } from "./delivery.ts";
import type { HistoryRequest } from "./history.ts";
import type { Log, LogLine, LogNetwork } from "../log/log.ts";
import { type Fill, type HistoryPage, LogSync } from "../log/logSync.ts";
import { Backfill, type BackfillPage, type BackfillTarget } from "../log/backfill.ts";

/** A shown Line's time as the Log keeps it, in ms. */
function toLogTime(
  t: Pick<ChatMessage, "timestamp" | "timeFromServer" | "serverTime">,
): Pick<LogLine, "time" | "timeFromServer" | "serverTime"> {
  return {
    time: t.timestamp,
    timeFromServer: t.timeFromServer,
    ...(t.serverTime !== undefined && { serverTime: t.serverTime }),
  };
}

/** A Chat line as IrcManager hands it over. */
export interface ChatInput {
  kind: "message" | "action" | "notice";
  from: string;
  text: string;
  tags: LineTags;
  self: boolean;
}

/** What LogRecorder needs from IrcManager. */
export interface LogHost {
  /** The name of the Buffer as honk shows it ("Dave" for "dave"), or `name` if none is open. */
  bufferName(serverId: string, name: string): string;
  /** True if `name` is the server's *status buffer. */
  isStatus(serverId: string, name: string): boolean;
  /** `name` folded with the server's casemapping. See nameKey. */
  key(serverId: string, name: string): string;
  /** The server's CHANTYPES, which decide which names are channels. See isChannelName. */
  chantypes(serverId: string): string;
  /** True if the server sees `a` and `b` as one name. */
  same(serverId: string, a: string | undefined, b: string | undefined): boolean;
  /** Your nick on the server. */
  nick(serverId: string): string | undefined;
  /** True if a line with `text` is a Mention: it names your nick or a Highlight word, in a channel or a DM. */
  isMentionIn(serverId: string, text: string): boolean;
  /**
   * True if a History line in `bufferName` at `time` arrived while the connection was
   * down, and `text` names the nick you had then: "goose" while you are back as
   * "goose_". The screen counts such a line as a Mention too. See missed.ts.
   */
  namesMissedNick(serverId: string, bufferName: string, text: string, time: number): boolean;
  /** Your line `messageId` in `bufferName`, as the screen shows it now. */
  shownLine(serverId: string, bufferName: string, messageId: string): ChatMessage | undefined;
  /** The server time of the newest live Line on the connection. */
  newestServerTime(serverId: string): number | undefined;
  /** True if the connection has this IRCv3 cap. */
  hasCap(serverId: string, cap: string): boolean;
  /**
   * Sends CHATHISTORY AFTER <target> timestamp=<fill.after> FILL_LIMIT, and keeps it with
   * the other History requests. Its batch comes back to `history` with this fill.
   */
  requestFill(serverId: string, target: string, fill: Fill): void;
  /** Shows a line in the server's *status. */
  notice(serverId: string, text: string): void;
  /** Sends CHATHISTORY TARGETS for the backfill. Its reply comes back to `backfillTargets`. */
  requestBackfillTargets(serverId: string, from: number, to: number): void;
  /** Sends a page of the backfill. Its batch comes back to `history` with this page. */
  requestBackfill(serverId: string, page: BackfillPage): void;
}

/** The Log's own History request a batch answers: a fill (logSync.ts) or a backfill page (backfill.ts). */
type LogRequest = Pick<HistoryRequest, "fill" | "backfill">;

/** What an Event is, without its time. */
export type EventInput = Pick<LogLine, "kind" | "nick" | "subject" | "text">;

/** The typed views of the IRC lines that are Events or topics. */
export type EventView = ViewOf<"join" | "part" | "kick" | "quit" | "nick" | "topic" | "mode" | "rename">;

/**
 * The Event (or topic) an IRC line stands for, and the channel it names. A QUIT or
 * NICK names no channel; the caller picks its Buffers. Undefined for a line that is
 * not an Event or a topic, or that has no sender.
 *
 *   :dave JOIN #honk           -> join by dave, in #honk
 *   :alice KICK #honk dave :x  -> kick by alice of dave, reason "x", in #honk
 *   :dave NICK dave_           -> nick change of dave to dave_, no channel
 *   :alice MODE #honk +o dave  -> mode "+o dave" by alice, in #honk
 *   :alice RENAME #a #b :x     -> rename by alice, subject "#a #b", reason "x", in #b
 *
 * Live lines and History both go through here. The Replay check (ADR 0003) merges a
 * live Event with its History copy only when kind, nick, subject and text match, so
 * the two must never be built apart (#133).
 */
export function eventOf(v: Known | undefined, chantypes: string): { channel?: string; event: EventInput } | undefined {
  let found: { channel?: string; event: EventInput } | undefined;
  switch (v?.type) {
    case "join":
      found = { channel: v.channel, event: { kind: "join", nick: v.nick, text: "" } };
      break;
    case "part":
      found = { channel: v.channel, event: { kind: "part", nick: v.nick, text: v.reason } };
      break;
    case "kick":
      found = { channel: v.channel, event: { kind: "kick", nick: v.by, subject: v.nick, text: v.reason } };
      break;
    case "topic":
      found = { channel: v.channel, event: { kind: "topic", nick: v.nick, text: v.text } };
      break;
    case "quit":
      found = { event: { kind: "quit", nick: v.nick, text: v.reason } };
      break;
    case "nick":
      found = { event: { kind: "nick", nick: v.from, subject: v.to, text: "" } };
      break;
    case "mode":
      // Only a channel's modes. Your own user modes stay out of the Log.
      if (isChannelName(v.target, chantypes)) found = { channel: v.target, event: { kind: "mode", nick: v.nick, text: v.modes.join(" ") } };
      break;
    case "rename":
      // The subject holds both names, "#old #new": a channel name has no space.
      found = { channel: v.to, event: { kind: "rename", nick: v.by, subject: `${v.from} ${v.to}`, text: v.reason } };
      break;
  }
  return found?.event.nick ? found : undefined;
}

/** One CHATHISTORY batch on its way to the Log. */
export interface LogHistory {
  add(target: string, line: ChatInput): void;
  /**
   * An Event or topic of the batch (any line but PRIVMSG and NOTICE). One with no
   * channel, such as a QUIT, goes in the batch's target. Other lines are left out.
   */
  event(v: Known | undefined, tags: LineTags): void;
  /**
   * Call after the last Line, with the number of lines the batch held in all, how many
   * a first page asked for (the server's page cap may lower it, #147), and whether honk
   * cut the batch short: asks for the next page of a gap, if one is open.
   */
  end(page: Omit<HistoryPage, "times">): void;
}

export class LogRecorder {
  private readonly sync: LogSync;
  private readonly backfill: Backfill;

  /** `backfillAfterMs`: see START_AFTER_MS in backfill.ts. Tests pass 0. */
  constructor(
    private readonly log: Log,
    private readonly host: LogHost,
    options: { backfillAfterMs?: number } = {},
  ) {
    this.sync = new LogSync(log, (serverId) => host.newestServerTime(serverId));
    this.backfill = new Backfill(
      log,
      {
        askTargets: (serverId, from, to) => host.requestBackfillTargets(serverId, from, to),
        askPage: (serverId, page) => host.requestBackfill(serverId, page),
        skip: (serverId, name) =>
          host.isStatus(serverId, name) || host.same(serverId, name, host.nick(serverId)),
        key: (serverId, name) => host.key(serverId, name),
      },
      { startAfterMs: options.backfillAfterMs },
    );
  }

  /** Updates what the Log knows about a Server's Network (see Log.setNetwork). */
  setNetwork(serverId: string, info: Partial<LogNetwork>): void {
    this.log.setNetwork(serverId, info);
  }

  /**
   * A connection registered. Its 005 lines come next: CASEMAPPING, and BOUNCER_NETID
   * from a bouncer. Until then the defaults hold. The mode syntax is unset, so a Line
   * logged before the 005 can't write the last Network's syntax to another one; the
   * Log keeps what it has.
   */
  registered(serverId: string): void {
    this.log.setNetwork(serverId, { bouncerNetId: "", casemapping: DEFAULT_CASEMAPPING, modeSyntax: undefined });
    if (this.host.hasCap(serverId, "draft/chathistory")) this.sync.start(serverId);
  }

  /** The 005 lines are over: the Log writes what they said of the Network. */
  ready(serverId: string): void {
    this.log.saveNetwork(serverId);
    // The backfill matches its replies by label: without labeled-response, one could be
    // taken for the History of a JOIN in the same channel.
    if (this.host.hasCap(serverId, "draft/chathistory") && this.host.hasCap(serverId, "labeled-response")) {
      this.backfill.ready(serverId);
    }
  }

  /** The connection is gone. */
  connectionLost(serverId: string): void {
    this.sync.stop(serverId);
    this.backfill.stop(serverId);
  }

  /** The reply to the backfill's TARGETS came. */
  backfillTargets(serverId: string, targets: readonly BackfillTarget[]): void {
    this.backfill.targetsCame(serverId, targets);
  }

  /** The server sent a FAIL for a page of the backfill, or for its TARGETS (no `page`). */
  backfillFailed(serverId: string, page: BackfillPage | undefined): void {
    if (page) this.backfill.pageFailed(serverId, page);
    else this.backfill.stop(serverId);
  }

  /** Call every few seconds: moves the Sync markers that may move. */
  tick(serverIds: readonly string[]): void {
    for (const id of serverIds) this.sync.moveMarker(id);
  }

  /**
   * The time to ask the latest History after when you join a channel: a little before
   * the Sync marker, since the Log has the Lines up to it. Undefined: ask for all.
   */
  historySince(serverId: string): number | undefined {
    return this.sync.historySince(serverId);
  }

  /**
   * honk asked for the latest History of `target`: a channel you joined, or a DM that
   * wrote to you while you were away.
   */
  askedLatest(serverId: string, target: string): void {
    this.sync.askedLatest(serverId, this.host.key(serverId, target));
  }

  /** The server sent a FAIL instead of the History of `target`. See LogSync.historyFailed. */
  historyFailed(serverId: string, target: string): void {
    this.sync.historyFailed(serverId, this.host.key(serverId, target));
  }

  /** The Sync marker of the connection's Network, or undefined if it has none. */
  syncMarker(serverId: string): number | undefined {
    return this.sync.syncMarker(serverId);
  }

  /** honk asked who wrote to you (CHATHISTORY TARGETS). The Sync marker waits for the reply. */
  askedTargets(serverId: string): void {
    this.sync.askedTargets(serverId);
  }

  /**
   * The reply to TARGETS came (`nicks`: the DMs honk asked the latest History of), or a
   * FAIL (no nicks).
   */
  answeredTargets(serverId: string, nicks: readonly string[]): void {
    this.sync.answeredTargets(serverId, nicks.map((nick) => this.host.key(serverId, nick)));
  }

  /** Adds a Line to the Log of Buffer `bufferName`, unless it is *status. */
  private add(serverId: string, bufferName: string, line: LogLine, batch?: HistoryBatch): void {
    if (this.host.isStatus(serverId, bufferName)) return;
    const name = this.host.bufferName(serverId, bufferName);
    this.log.add(serverId, { name, kind: isChannelName(name, this.host.chantypes(serverId)) ? "channel" : "dm" }, line, batch);
  }

  /** A Chat line as the Log stores it. A DM line is a Mention only when it names you (#707). */
  private chatLine(serverId: string, target: string, input: ChatInput): LogLine {
    return {
      kind: input.kind,
      nick: input.from,
      text: input.text,
      ...input.tags,
      self: input.self,
      mention: !input.self && this.host.isMentionIn(serverId, input.text),
    };
  }

  /** A History Chat line: also a Mention when it names the nick you had before a drop (#734). */
  private historyChatLine(serverId: string, target: string, input: ChatInput): LogLine {
    const line = this.chatLine(serverId, target, input);
    if (line.mention || input.self) return line;
    return { ...line, mention: this.host.namesMissedNick(serverId, target, input.text, input.tags.time) };
  }

  /** A live Chat line in `target`. */
  chat(serverId: string, target: string, input: ChatInput): void {
    this.add(serverId, target, this.chatLine(serverId, target, input));
  }

  /** A live Event in `bufferName`, with the time and msgid tags of its IRC line. */
  event(serverId: string, bufferName: string, tags: LineTags, v: EventView): void {
    const found = eventOf(v, this.host.chantypes(serverId));
    if (found) this.add(serverId, bufferName, this.eventLine(serverId, found.event, tags));
  }

  /** A channel was renamed: its Log rows stay findable under the new name. */
  rename(serverId: string, from: string, to: string): void {
    if (this.host.isStatus(serverId, from) || this.host.isStatus(serverId, to)) return;
    this.log.renameBuffer(serverId, from, to);
  }

  /** An Event as the Log stores it. */
  private eventLine(serverId: string, event: EventInput, tags: LineTags): LogLine {
    const me = this.host.nick(serverId);
    return {
      ...event,
      ...tags,
      self: this.host.same(serverId, event.nick, me),
      // A kick of you is a Mention, as it is on screen.
      mention: event.kind === "kick" && this.host.same(serverId, event.subject, me),
    };
  }

  /**
   * A CHATHISTORY batch for `target` (empty for one without a target) begins. `request`:
   * the Log's own request it answers, if it is one.
   */
  history(serverId: string, target: string, request: LogRequest = {}): LogHistory {
    const { fill, backfill } = request;
    const targetKey = target ? this.host.key(serverId, target) : undefined;
    // The Replay counts of this batch, per Buffer. See replay.ts.
    const batches = new Map<string, HistoryBatch>();
    // The server times of its Lines, for the gap check.
    const times: number[] = [];
    const noteTime = (line: Pick<LogLine, "time" | "timeFromServer">) => {
      if (line.timeFromServer) times.push(line.time);
    };
    const addLine = (lineTarget: string, line: LogLine) => {
      noteTime(line);
      const key = this.host.key(serverId, lineTarget);
      let batch = batches.get(key);
      if (!batch) batches.set(key, (batch = new HistoryBatch()));
      this.add(serverId, lineTarget, { ...line, history: true }, batch);
    };
    return {
      add: (lineTarget, input) => {
        // An Ergo HistServ line is an Event played back as a PRIVMSG, for a client without
        // draft/event-playback. Its text is translated, so honk can't read the Event back
        // out of it. It still counts for the gap check.
        if (isHistoryService(input.from)) noteTime(input.tags);
        else addLine(lineTarget, this.historyChatLine(serverId, lineTarget, input));
      },
      event: (v, tags) => {
        const found = eventOf(v, this.host.chantypes(serverId));
        const lineTarget = found?.channel || target;
        if (found && lineTarget) addLine(lineTarget, this.eventLine(serverId, found.event, tags));
      },
      end: (page) => {
        if (backfill) this.backfill.pageEnded(serverId, backfill, { ...page, times });
        else if (targetKey !== undefined) this.afterHistory(serverId, target, targetKey, { ...page, times }, fill);
      },
    };
  }

  /** Asks for the next page of a gap, or says in *status that honk stopped filling it. */
  private afterHistory(
    serverId: string,
    target: string,
    targetKey: string,
    page: HistoryPage,
    fill: Fill | undefined,
  ): void {
    const step = this.sync.batchEnded(serverId, targetKey, page, fill);
    if (step.type === "gave-up") {
      this.host.notice(
        serverId,
        `The log still misses older lines of ${target}: honk stopped asking the server after ${fill!.pages} pages. The next connect goes on from there, if honk keeps running.`,
      );
    } else if (step.type === "next") {
      this.host.requestFill(serverId, target, step.request);
    }
  }

  /**
   * The delivery check confirmed these lines. A line the server echoes enters the Log
   * with its Echo instead, with the server's text and msgid (ADR 0003, rule 5).
   */
  delivered(serverId: string, lines: SentLine[]): void {
    for (const line of lines) {
      if (!line.echoed) this.echoed(serverId, line.bufferName, line.messageId);
    }
  }

  /**
   * Your line `messageId` is confirmed: its Echo arrived and the screen took its text,
   * msgid and time, or the delivery check confirmed a line with no Echo.
   */
  echoed(serverId: string, bufferName: string, messageId: string): void {
    const m = this.host.shownLine(serverId, bufferName, messageId);
    if (!m || (m.kind !== "message" && m.kind !== "action" && m.kind !== "notice")) return;
    this.add(serverId, bufferName, {
      kind: m.kind,
      nick: m.from ?? this.host.nick(serverId) ?? "",
      text: m.text,
      ...toLogTime(m),
      msgid: m.msgid,
      self: true,
    });
  }

  /**
   * Someone deleted a Line: "@time=... :alice!a@h REDACT #honk <msgid> :reason". The Log
   * marks it and keeps it. One whose Line the Log does not have yet, such as a Line later
   * in the same History batch or in a later page, waits in the Log for it.
   */
  redact(serverId: string, line: Line): void {
    const msg = line.msg;
    const msgid = msg.params[1];
    if (!msgid) return;
    this.log.redact(serverId, msgid, nickOf(msg), line.time);
  }
}
