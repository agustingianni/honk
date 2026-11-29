/**
 * The Channel list of each Server: what LIST answers, kept for the picker (#281).
 *
 *   request("libera")                 -> LIST
 *   :srv 322 goose #rust 1051 :Rust language     -> row()
 *   :srv 323 goose :End of /LIST                 -> end(): the rows become the list
 *
 * The rows of a LIST replace the old list only at 323, so the picker keeps showing the
 * old list while a new one loads.
 */

import { type Clock, systemClock } from "../clock.ts";
import { stripIrcFormatting } from "../notify.ts";

export interface ChannelEntry {
  readonly name: string;
  readonly users: number;
  readonly topic: string;
}

export interface ChannelList {
  readonly channels: readonly ChannelEntry[];
  /** When the last complete list arrived (clock ms). */
  readonly updatedAt?: number;
  readonly state: "idle" | "loading" | "retrying" | "failed";
  /** While loading: the rows so far. */
  readonly received: number;
  /** Why the last LIST failed or is retrying, as a line for the picker. */
  readonly note?: string;
  /**
   * The LIST asked for channels with 1 or 2 users too (`LIST >0`). Solanum leaves them
   * out of a plain LIST: on Libera they are almost half of all channels.
   */
  readonly includeSmall: boolean;
}

/** What ChannelLists needs from the manager. */
export interface ChannelListHost {
  /** Sends LIST with these arguments, such as [] or [">0"]. */
  sendList(serverId: string, args: readonly string[]): void;
  /** The server's ISUPPORT ELIST, such as "CMNTU", or undefined. */
  elist(serverId: string): string | undefined;
  /** The server's ISUPPORT NETWORK, such as "Libera.Chat", or undefined. */
  network(serverId: string): string | undefined;
  /** Tells React the state changed. */
  emit(): void;
}

/** While rows arrive, the picker hears about them at most this often. */
export const LIST_EMIT_MS = 250;
/**
 * After a 263, LIST is sent once more after this long. Solanum lets one LIST through per
 * 10 s for the whole server, so a little more is enough.
 */
export const LIST_RETRY_MS = 12_000;
/** A list older than this is shown, but a new one is asked for (as Halloy does). */
export const LIST_STALE_MS = 5 * 60_000;
/** With no 323 this long after the last row (or the request), the LIST is over. */
export const LIST_TIMEOUT_MS = 60_000;

/** A LIST on its way: the rows so far. */
interface Loading {
  rows: ChannelEntry[];
  /** The timer that reports the rows so far (LIST_EMIT_MS), while one waits. */
  emitTimer?: unknown;
  /** The timer that gives up waiting for 323 (LIST_TIMEOUT_MS after lastRowAt). */
  timeout?: unknown;
  /** When the request went out or the last row came (clock ms). */
  lastRowAt: number;
  /** This LIST is the retry after a 263. */
  retry: boolean;
  /** It was sent as `LIST >0`. See ChannelList.includeSmall. */
  includeSmall: boolean;
  /** The server answered 263: the 323 that follows holds no list. */
  refused?: boolean;
  /** A server NOTICE about LIST that came while this LIST ran, such as ergo's "wait 1m0s". */
  notice?: string;
}

export class ChannelLists {
  private readonly lists = new Map<string, ChannelList>();
  private readonly loading = new Map<string, Loading>();
  /** The timer that sends the retry after a 263, by server. */
  private readonly retryTimers = new Map<string, unknown>();

  constructor(
    private readonly host: ChannelListHost,
    private readonly clock: Clock = systemClock,
  ) {}

  get(serverId: string): ChannelList | undefined {
    return this.lists.get(serverId);
  }

  /** True with no list yet, or one older than LIST_STALE_MS: time to ask again. */
  isStale(serverId: string): boolean {
    const at = this.lists.get(serverId)?.updatedAt;
    return at === undefined || this.clock.now() - at >= LIST_STALE_MS;
  }

  /** Asks the server for its channel list, unless a LIST is already on its way. */
  request(serverId: string, opts: { includeSmall?: boolean } = {}): void {
    if (this.loading.has(serverId) || this.retryTimers.has(serverId)) return;
    const includeSmall = (opts.includeSmall ?? false) && this.canIncludeSmall(serverId);
    this.send(serverId, { rows: [], retry: false, includeSmall, lastRowAt: this.clock.now() });
  }

  /** True if the server can be asked for channels with 1 or 2 users too: its ELIST has U. */
  canIncludeSmall(serverId: string): boolean {
    return this.host.elist(serverId)?.toUpperCase().includes("U") ?? false;
  }

  private send(serverId: string, loading: Loading): void {
    this.begin(serverId, loading);
    this.host.sendList(serverId, loading.includeSmall ? [">0"] : []);
  }

  /** Starts collecting the rows of a LIST. */
  private begin(serverId: string, loading: Loading): void {
    this.loading.set(serverId, loading);
    this.waitForEnd(serverId, loading, LIST_TIMEOUT_MS);
    this.set(serverId, { state: "loading", received: 0, includeSmall: loading.includeSmall });
  }

  /**
   * Waits `ms` for 323. One timer for the whole LIST: when it fires and a row came since,
   * it waits again for the rest of LIST_TIMEOUT_MS after that row.
   */
  private waitForEnd(serverId: string, loading: Loading, ms: number): void {
    loading.timeout = this.clock.setTimeout(() => {
      loading.timeout = undefined;
      const left = loading.lastRowAt + LIST_TIMEOUT_MS - this.clock.now();
      if (left > 0) return this.waitForEnd(serverId, loading, left);
      this.timedOut(serverId, loading);
    }, ms);
  }

  /** No 323 came: the rows so far are the list, or the LIST failed if none came. */
  private timedOut(serverId: string, loading: Loading): void {
    this.stop(serverId, loading);
    if (loading.rows.length === 0) {
      return this.set(serverId, { state: "failed", note: "The server did not answer LIST." });
    }
    this.set(serverId, {
      state: "idle",
      channels: loading.rows,
      updatedAt: this.clock.now(),
      note: "The list may be incomplete.",
    });
  }

  /** A 263 for LIST: the server is busy. The 323 after it ends this LIST. */
  tryAgain(serverId: string): void {
    const loading = this.loading.get(serverId);
    if (loading) loading.refused = true;
  }

  /**
   * A 321, the start of a LIST reply. It starts a LIST that honk did not ask for, such as
   * one typed with /raw LIST, so its rows land here too.
   */
  start(serverId: string): void {
    if (this.loading.has(serverId)) return;
    this.cancelRetry(serverId);
    this.begin(serverId, { rows: [], retry: false, includeSmall: false, lastRowAt: this.clock.now() });
  }

  /** A 322: one channel. InspIRCd shows a +p channel as "*": it is left out. */
  row(serverId: string, name: string, users: number, topic: string): void {
    const loading = this.loading.get(serverId);
    if (!loading || name === "*") return;
    loading.rows.push({ name, users, topic: stripIrcFormatting(topic) });
    loading.lastRowAt = this.clock.now();
    loading.emitTimer ??= this.clock.setTimeout(() => {
      loading.emitTimer = undefined;
      this.set(serverId, { received: loading.rows.length });
    }, LIST_EMIT_MS);
  }

  /**
   * A NOTICE from the server itself (not from a user). One that mentions LIST while a
   * LIST runs says why the list is empty or short: ergo and Snoonet ask you to wait a
   * minute after connecting, EsperNet asks you to log in, IRCnet points to alis.
   */
  notice(serverId: string, text: string): void {
    const loading = this.loading.get(serverId);
    if (loading && /\blist\b/i.test(text)) loading.notice = stripIrcFormatting(text);
  }

  /** The connection dropped: a LIST on its way, or its retry, is over. The old list stays. */
  disconnected(serverId: string): void {
    const loading = this.loading.get(serverId);
    const retry = this.retryTimers.get(serverId);
    if (!loading && retry === undefined) return;
    if (loading) this.stop(serverId, loading);
    this.cancelRetry(serverId);
    this.set(serverId, { state: "failed", note: "The connection dropped before the list was complete." });
  }

  /** A 323: the list is complete. */
  end(serverId: string): void {
    const loading = this.loading.get(serverId);
    if (!loading) return;
    this.stop(serverId, loading);
    if (loading.refused && loading.retry) {
      return this.set(serverId, { state: "failed", note: "The server is busy. Try again later." });
    }
    if (loading.refused) {
      this.retryTimers.set(
        serverId,
        this.clock.setTimeout(() => {
          this.retryTimers.delete(serverId);
          this.send(serverId, { rows: [], retry: true, includeSmall: loading.includeSmall, lastRowAt: this.clock.now() });
        }, LIST_RETRY_MS),
      );
      return this.set(serverId, {
        state: "retrying",
        note: `The server is busy. Trying again in ${LIST_RETRY_MS / 1000} s.`,
      });
    }
    // A notice and no rows: the server refused, so the old list is still the best one.
    if (loading.notice && loading.rows.length === 0) {
      return this.set(serverId, { state: "failed", note: loading.notice });
    }
    const note = loading.notice ?? (loading.rows.length === 0 ? this.alisHint(serverId) : undefined);
    this.set(serverId, { state: "idle", channels: loading.rows, updatedAt: this.clock.now(), note });
  }

  /**
   * For an empty list: how to search with alis, the channel search service of Atheme,
   * on the networks that have it. IRCnet's runs as a service, so it takes /squery.
   */
  private alisHint(serverId: string): string | undefined {
    const network = this.host.network(serverId)?.toLowerCase();
    if (network === "libera.chat" || network === "espernet") return "No channels listed. Try /msg alis LIST *words*";
    if (network === "ircnet") return "No channels listed. Try /squery alis LIST *words*";
    return undefined;
  }

  /** Stops the retry a 263 set up, if one waits. */
  private cancelRetry(serverId: string): void {
    const timer = this.retryTimers.get(serverId);
    if (timer === undefined) return;
    this.clock.clearTimeout(timer);
    this.retryTimers.delete(serverId);
  }

  /** Ends the LIST on its way: no more rows are kept, and its timers stop. */
  private stop(serverId: string, loading: Loading): void {
    this.loading.delete(serverId);
    if (loading.emitTimer !== undefined) this.clock.clearTimeout(loading.emitTimer);
    if (loading.timeout !== undefined) this.clock.clearTimeout(loading.timeout);
  }

  private set(serverId: string, change: Partial<ChannelList>): void {
    const old = this.lists.get(serverId) ?? { channels: [], state: "idle", received: 0, includeSmall: false };
    this.lists.set(serverId, { ...old, ...change });
    this.host.emit();
  }
}
