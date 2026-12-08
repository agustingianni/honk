/**
 * The Channel list of each Server: what LIST answers, kept for the picker (#281).
 *
 *   request("libera")                            -> LIST
 *   :srv 322 goose #rust 1051 :Rust language     -> entry()
 *   :srv 323 goose :End of /LIST                 -> end(): the entries become the list
 *
 * The entries of a LIST replace the old list only at 323, so the picker keeps showing
 * the old list while a new one loads.
 */

import { type Clock, systemClock } from "../clock.ts";
import { stripIrcFormatting } from "../notify.ts";
import { type ChannelListStore, memoryChannelListStore, tooOldToShow } from "./channelListStore.ts";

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
  /** While loading: the entries so far. */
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

/** While entries arrive, the picker hears about them at most this often. */
export const LIST_EMIT_MS = 250;
/**
 * After a 263, LIST is sent once more after this long. Solanum lets one LIST through per
 * 10 s for the whole server, so a little more is enough.
 */
export const LIST_RETRY_MS = 12_000;
/** A list older than this is shown, but a new one is asked for (as Halloy does). */
export const LIST_STALE_MS = 5 * 60_000;
/** With no 323 this long after the last entry (or the request), the LIST is over. */
export const LIST_TIMEOUT_MS = 60_000;

const BUSY_NOTE = "The server is busy. Try again later.";

/** True while a LIST is on its way, or waits to be sent again after a 263. */
export function isLoading(list: ChannelList | undefined): boolean {
  return list?.state === "loading" || list?.state === "retrying";
}

/** A LIST on its way: the entries so far. */
interface Loading {
  entries: ChannelEntry[];
  /** The timer that reports the entries so far (LIST_EMIT_MS), while one waits. */
  emitTimer?: unknown;
  /** The timer that gives up waiting for 323 (LIST_TIMEOUT_MS after lastEntryAt). */
  timeout?: unknown;
  /** When the request went out or the last entry came (clock ms). */
  lastEntryAt: number;
  /**
   * Who sent this LIST: honk (`request`, or the `retry` after a 263), or the user (`raw`,
   * such as /raw LIST). Only honk's LIST lists every channel and is saved: a /raw LIST
   * may carry a filter, such as `LIST #rust*`.
   */
  kind: "request" | "retry" | "raw";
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
  /** The servers whose saved list restore() has looked for. */
  private readonly restored = new Set<string>();

  constructor(
    private readonly host: ChannelListHost,
    private readonly clock: Clock = systemClock,
    private readonly store: ChannelListStore = memoryChannelListStore(),
  ) {}

  /**
   * Shows the list saved by an earlier run, if this run has none yet. It reads the file
   * once per server, when the picker first opens, so a start with many servers reads none.
   */
  restore(serverId: string): void {
    if (this.restored.has(serverId)) return;
    this.restored.add(serverId);
    if (this.lists.has(serverId)) return;
    const saved = this.store.load(serverId);
    if (!saved) return;
    if (tooOldToShow(saved.savedAt, this.clock.now())) return;
    this.set(serverId, {
      state: "idle",
      channels: saved.channels,
      updatedAt: saved.savedAt,
      includeSmall: saved.includeSmall,
    });
  }

  get(serverId: string): ChannelList | undefined {
    return this.lists.get(serverId);
  }

  /** True once a LIST has been complete, in this run or a saved one: not after a failed one. */
  hasList(serverId: string): boolean {
    return this.lists.get(serverId)?.updatedAt !== undefined;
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
    this.send(serverId, this.newLoading("request", includeSmall));
  }

  /** True if the server can be asked for channels with 1 or 2 users too: its ELIST has U. */
  canIncludeSmall(serverId: string): boolean {
    return this.host.elist(serverId)?.toUpperCase().includes("U") ?? false;
  }

  private newLoading(kind: Loading["kind"], includeSmall: boolean): Loading {
    return { entries: [], kind, includeSmall, lastEntryAt: this.clock.now() };
  }

  private send(serverId: string, loading: Loading): void {
    this.begin(serverId, loading);
    this.host.sendList(serverId, loading.includeSmall ? [">0"] : []);
  }

  /** Starts collecting the entries of a LIST. */
  private begin(serverId: string, loading: Loading): void {
    this.loading.set(serverId, loading);
    this.waitForEnd(serverId, loading, LIST_TIMEOUT_MS);
    this.set(serverId, { state: "loading", received: 0, includeSmall: loading.includeSmall });
  }

  /**
   * Waits `ms` for 323. One timer for the whole LIST: when it fires and an entry came since,
   * it waits again for the rest of LIST_TIMEOUT_MS after that entry.
   */
  private waitForEnd(serverId: string, loading: Loading, ms: number): void {
    loading.timeout = this.clock.setTimeout(() => {
      loading.timeout = undefined;
      const left = loading.lastEntryAt + LIST_TIMEOUT_MS - this.clock.now();
      if (left > 0) return this.waitForEnd(serverId, loading, left);
      this.timedOut(serverId, loading);
    }, ms);
  }

  /** No 323 came: the entries so far are the list, or the LIST failed if none came. */
  private timedOut(serverId: string, loading: Loading): void {
    this.stop(serverId, loading);
    if (loading.entries.length === 0) {
      return this.set(serverId, { state: "failed", note: "The server did not answer LIST." });
    }
    this.set(serverId, {
      state: "idle",
      channels: loading.entries,
      updatedAt: this.clock.now(),
      note: "The list may be incomplete.",
    });
  }

  /**
   * A 263 for LIST: the server is busy. It only marks the LIST; the 323 after it ends
   * the LIST and decides on a retry (see end). A LIST honk did not ask for, such as
   * /raw LIST with no 321, gets no retry.
   */
  refused(serverId: string): void {
    const loading = this.loading.get(serverId);
    if (loading) loading.refused = true;
    else this.set(serverId, { state: "failed", note: BUSY_NOTE });
  }

  /**
   * A 321, the start of a LIST reply. It starts a LIST that honk did not ask for, such as
   * one typed with /raw LIST, so its entries land here too.
   */
  start(serverId: string): void {
    if (this.loading.has(serverId)) return;
    this.cancelRetry(serverId);
    this.begin(serverId, this.newLoading("raw", false));
  }

  /** A 322: one channel. InspIRCd shows a +p channel as "*": it is left out. */
  entry(serverId: string, name: string, users: number, topic: string): void {
    const loading = this.loading.get(serverId);
    if (!loading || name === "*") return;
    loading.entries.push({ name, users, topic: stripIrcFormatting(topic) });
    loading.lastEntryAt = this.clock.now();
    loading.emitTimer ??= this.clock.setTimeout(() => {
      loading.emitTimer = undefined;
      this.set(serverId, { received: loading.entries.length });
    }, LIST_EMIT_MS);
  }

  /**
   * A NOTICE from the server itself (not from a user). One that mentions LIST while a
   * LIST runs may say why the list is empty: ergo and Snoonet ask you to wait a minute
   * after connecting, EsperNet asks you to log in. It counts only when no channels come
   * (see end): IRCnet sends one with every full list, pointing to an alis it no longer has.
   * True when the notice was taken: like the LIST replies, it is not shown as a Line.
   */
  notice(serverId: string, text: string): boolean {
    const loading = this.loading.get(serverId);
    if (!loading || !/list/i.test(text)) return false;
    loading.notice = stripIrcFormatting(text);
    return true;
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

  /**
   * Forgets a server you close: a LIST on its way and its retry stop, and its list goes.
   * The saved one stays in the store, so the picker shows it again if the server comes back.
   */
  forget(serverId: string): void {
    const loading = this.loading.get(serverId);
    if (loading) this.stop(serverId, loading);
    this.cancelRetry(serverId);
    this.lists.delete(serverId);
    this.restored.delete(serverId);
  }

  /** A 323: the list is complete. */
  end(serverId: string): void {
    const loading = this.loading.get(serverId);
    if (!loading) return;
    this.stop(serverId, loading);
    if (loading.refused && loading.kind === "retry") {
      return this.set(serverId, { state: "failed", note: BUSY_NOTE });
    }
    if (loading.refused) {
      this.retryTimers.set(
        serverId,
        this.clock.setTimeout(() => {
          this.retryTimers.delete(serverId);
          this.send(serverId, this.newLoading("retry", loading.includeSmall));
        }, LIST_RETRY_MS),
      );
      return this.set(serverId, {
        state: "retrying",
        note: `The server is busy. Trying again in ${LIST_RETRY_MS / 1000} s.`,
      });
    }
    if (loading.entries.length === 0) {
      // A notice and no entries: the server refused, so the old list is still the best one.
      if (loading.notice) return this.set(serverId, { state: "failed", note: loading.notice });
      const note = this.alisHint(serverId);
      return this.set(serverId, { state: "idle", channels: [], updatedAt: this.clock.now(), note });
    }
    const updatedAt = this.clock.now();
    this.set(serverId, { state: "idle", channels: loading.entries, updatedAt, note: undefined });
    if (loading.kind !== "raw") {
      this.store.save(serverId, { savedAt: updatedAt, includeSmall: loading.includeSmall, channels: loading.entries });
    }
  }

  /**
   * For an empty list: how to search with alis, the channel search service of Atheme,
   * on the networks that have it.
   */
  private alisHint(serverId: string): string | undefined {
    const network = this.host.network(serverId)?.toLowerCase();
    if (network === "libera.chat" || network === "espernet") return "No channels listed. Try /msg alis LIST *words*";
    return undefined;
  }

  /** Stops the retry a 263 set up, if one waits. */
  private cancelRetry(serverId: string): void {
    const timer = this.retryTimers.get(serverId);
    if (timer === undefined) return;
    this.clock.clearTimeout(timer);
    this.retryTimers.delete(serverId);
  }

  /** Ends the LIST on its way: no more entries are kept, and its timers stop. */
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
