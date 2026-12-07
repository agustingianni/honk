/**
 * The DMs you missed, for one server. Channel History comes with the JOIN, but a DM has
 * no JOIN, so once a connection is ready honk asks who wrote to you while it was down
 * (CHATHISTORY TARGETS), and then loads the History of those DMs:
 *
 *   honk -> CHATHISTORY TARGETS timestamp=<since> timestamp=<now> 50
 *   :srv BATCH +t draft/chathistory-targets
 *   :srv CHATHISTORY TARGETS dave timestamp=...   -> dave wrote to you
 *   :srv BATCH -t                                 -> a full page asks for the next one
 *   honk -> MARKREAD dave, CHATHISTORY LATEST dave timestamp=<since> 100
 *
 * The DMs open on screen ask too, since the list is only a hint. With no missed window
 * (the Log is off, or this is its first run), the open DMs ask for their latest History.
 *
 * The missed window itself lives in the server's MissedLines (see missed.ts), because
 * missed mentions use it too. It starts when a connection drops. MissedDms
 * starts it from the Log's Sync marker on the first connection, and adds the DMs it
 * loads to it. Each server has its own MissedDms, which gets what it needs from
 * the manager through MissedDmsHost.
 */

import type { ServerState } from "../types.ts";
import { LATEST_LIMIT } from "../log/logSync.ts";
import { bufferKey, dmNames } from "./buffers.ts";
import { requestHistory, requestTargets } from "./history.ts";
import { timestampParam } from "./protocol/message.ts";
import {
  dmTargets,
  MISSED_MARGIN_MS,
  MISSED_TARGETS,
  type MissedTargetsPaging,
  type MissedWindow,
  nextTargetsFrom,
  targetsOf,
  type TargetsLine,
} from "./missed.ts";
import { casemappingOf, chantypesOf } from "./names.ts";
import { nameKey } from "./protocol/casemapping.ts";
import type { Message, Session } from "./protocol/index.ts";
import { clampLimit } from "./protocol/history.ts";

/** What MissedDms needs from the manager, for its server. */
export interface MissedDmsHost {
  /** The server's state: your nick, its casemapping, and its open DMs. */
  server(): ServerState | undefined;
  /** What honk knew when the connection was lost. See missed.ts. */
  missed(): MissedWindow | undefined;
  setMissed(window: MissedWindow): void;
  /** The Log's Sync marker for this server: when honk last had everything. */
  syncMarker(): number | undefined;
  /** The Log waits for the reply to TARGETS. */
  askedTargets(): void;
  /** The DMs whose History was asked after TARGETS. */
  answeredTargets(nicks: readonly string[]): void;
  /** The latest History of `nick` was asked. */
  askedLatest(nick: string): void;
}

/**
 * Asks for each DM's read marker and its newest History, from `anchor` ("*" or a
 * timestamp=). A DM has no JOIN to bring its marker, so honk asks (with
 * draft/read-marker). The server answers before the History, so a line you read on
 * another client isn't counted as missed. The Log asks for the rest. See logSync.ts.
 */
function askDmHistory(session: Session, nicks: readonly string[], anchor: string): void {
  const limit = clampLimit(LATEST_LIMIT, session.chathistoryLimit);
  for (const nick of nicks) {
    session.markRead(nick);
    requestHistory(session, "LATEST", nick, anchor, limit);
  }
}

export class MissedDms {
  /** True once this connection asked who wrote to you while it was down (TARGETS). */
  private targetsAsked = false;
  /** The TARGETS pages for the DMs you missed, while their reply is coming. */
  private paging?: MissedTargetsPaging;

  constructor(private readonly host: MissedDmsHost) {}

  /** A new login (001): this connection has asked nothing yet. */
  startLogin(): void {
    this.targetsAsked = false;
    this.paging = undefined;
  }

  /**
   * Asks who sent you DMs while the connection was down, or since the Log's Sync marker
   * when honk was closed. Channel history comes with the join; DMs have no join. The
   * reply is handled in the TARGETS batch_end. Once per connection: /motd ends with the
   * same reply.
   */
  askTargets(session: Session): void {
    const server = this.host.server();
    if (!server || this.targetsAsked || !session.caps.has("draft/chathistory")) return;
    this.targetsAsked = true;
    const marker = this.host.syncMarker();
    // The first connection of this run: what you missed is what the Log misses. No
    // channel counts as missed, the same as on any start.
    let missed = this.host.missed();
    if (!missed && marker !== undefined) {
      missed = { since: marker, nick: server.nick, buffers: new Set() };
      this.host.setMissed(missed);
    }
    if (!missed) return this.loadOpenDms(server, session);
    // From the earlier of the two, so a DM the Log misses is found too.
    const from = Math.min(missed.since, marker ?? Infinity) - MISSED_MARGIN_MS;
    const limit = clampLimit(MISSED_TARGETS, session.chathistoryLimit);
    this.paging = { from, to: Date.now(), limit, pages: 1, lines: [] };
    requestTargets(session, from, this.paging.to, limit);
    this.host.askedTargets();
  }

  /**
   * A page of the reply to TARGETS came. A full page may have left the newest targets
   * out, and those are most often the DMs you missed, so honk asks for the next page
   * (see nextTargetsFrom). The DMs of every page load once the last one came.
   */
  targetsCame(session: Session, lines: readonly Message[]): void {
    const paging = this.paging;
    // Not a reply to `askTargets`, or one that came after its last page.
    if (!paging) return;
    paging.lines.push(...lines);
    const next = nextTargetsFrom(targetsOf(lines), paging);
    if (next === undefined) return this.loadMissedDms(session, paging.lines);
    paging.from = next;
    paging.pages++;
    requestTargets(session, next, paging.to, paging.limit);
    // The Sync marker waits SETTLE_MS for each page, not for all of them.
    this.host.askedTargets();
  }

  /**
   * The server answered TARGETS with a FAIL. No more pages come. The DMs the earlier
   * pages named, and the ones open on screen, still ask.
   */
  targetsFailed(session: Session): void {
    this.loadMissedDms(session, this.paging?.lines ?? []);
  }

  /**
   * The reply to TARGETS came (`lines`, of every page), or a FAIL (the lines of the
   * pages before it). Loads each DM that wrote to you since the missed window began:
   * the missed-line checks in pushMessage then badge and notify it. See missed.ts.
   */
  private loadMissedDms(session: Session, lines: readonly TargetsLine[]): void {
    const server = this.host.server();
    this.paging = undefined;
    const missed = this.host.missed();
    if (!server || !missed) return;
    const casemapping = casemappingOf(server);
    const nicks = dmTargets(lines, [missed.nick, server.nick], casemapping, chantypesOf(server));
    // The list is a hint, not complete (ircv3-specifications#604), so the DMs open on
    // screen ask too.
    const named = new Set(nicks.map((n) => nameKey(n, casemapping)));
    for (const name of dmNames(server)) {
      if (!named.has(nameKey(name, casemapping))) nicks.push(name);
    }
    const buffers = new Set(missed.buffers);
    for (const nick of nicks) buffers.add(bufferKey(server, nick));
    this.host.setMissed({ ...missed, buffers });
    askDmHistory(session, nicks, timestampParam(missed.since - MISSED_MARGIN_MS));
    this.host.answeredTargets(nicks);
  }

  /**
   * With no missed window (the Log is off, or this is its first run), nothing was
   * missed, but a DM open from the last run (addServer) has no join to bring its read
   * marker and History. So ask for them as a join does.
   */
  private loadOpenDms(server: ServerState, session: Session): void {
    const nicks = dmNames(server);
    askDmHistory(session, nicks, "*");
    for (const nick of nicks) this.host.askedLatest(nick);
  }
}
