/**
 * Reopen: the buffer that was on screen when honk quit (see state.ts) shows again at
 * the next start. An open buffer (*status, a DM, a pin) shows at once. A channel of the
 * config shows when it joins: until then its server's *status does, and the server's
 * other auto-joins do not take the focus. Anything else is forgotten.
 *
 *   saved libera #rust, config joins #go and #rust -> libera *status, then #rust
 *
 * The wait for the channel ends when it joins (the join takes the focus), when the focus
 * moves (setActive), when the join fails, or when its server closes.
 *
 * There is one Reopen for the whole manager: honk waits for one buffer at most. It gets
 * what it needs from the manager through ReopenHost.
 */

import type { ActiveBuffer } from "../types.ts";
import { STATUS_BUFFER } from "./names.ts";

/** What Reopen needs from the manager. */
export interface ReopenHost {
  /** True when the server sees `a` and `b` as one name. See sameNick. */
  same(serverId: string, a: string | undefined, b: string | undefined): boolean;
  /** True when the server has a buffer named `name`. */
  hasBuffer(serverId: string, name: string): boolean;
  /** The channels the server joins at its first connection (see wantedChannels). */
  configChannels(serverId: string): string[];
  /**
   * Shows `name` at startup. Not setActive: at startup no buffer is left. `chosen`: it
   * counts as your choice, which honk saves.
   */
  showAtStart(serverId: string, name: string, chosen: boolean): void;
  /**
   * The channel to reopen could not be joined. The *status on screen is saved, unless
   * a channel replaces it: the first channel honk is in shows, as it would have
   * without a saved buffer.
   */
  showFirstChannel(serverId: string): void;
}

export class Reopen {
  /**
   * The channel that was on screen when honk quit (see restoreActive), while honk waits
   * for it to join. It ends when the focus moves, the join fails, or its server closes.
   */
  private reopen: ActiveBuffer | null = null;

  constructor(private readonly host: ReopenHost) {}

  /** The buffer honk waits for, which honk saves while it waits. See activeToSave. */
  get waiting(): ActiveBuffer | null {
    return this.reopen;
  }

  /** Waits for `buffer` to show: the buffer of the last run, or a link's channel. */
  waitFor(buffer: ActiveBuffer): void {
    this.reopen = { ...buffer };
  }

  /**
   * addServer of the server of `reopen`: shows its buffer now, or its *status while it
   * waits for the channel to join.
   */
  serverAdded(serverId: string): void {
    if (this.reopen?.serverId !== serverId) return;
    const name = this.reopen.buffer;
    if (this.host.hasBuffer(serverId, name)) {
      this.reopen = null;
      this.host.showAtStart(serverId, name, true);
    } else if (this.host.configChannels(serverId).some((c) => this.isReopen(serverId, c))) {
      this.host.showAtStart(serverId, STATUS_BUFFER, false);
    } else {
      this.reopen = null;
    }
  }

  /**
   * You joined `channel`, and the server's *status is on screen. It takes the focus
   * when honk waits for nothing, or for this channel.
   */
  takesFocus(serverId: string, channel: string): boolean {
    return !this.reopen || this.isReopen(serverId, channel);
  }

  /** The server forwarded `from` to `to`: the channel to reopen moved too. */
  forwarded(serverId: string, from: string, to: string): void {
    if (this.isReopen(serverId, from)) this.reopen = { serverId, buffer: to };
  }

  /** `channel` could not be joined: if honk waits for it, it stops waiting. */
  joinFailed(serverId: string, channel: string): void {
    if (!this.isReopen(serverId, channel)) return;
    this.reopen = null;
    this.host.showFirstChannel(serverId);
  }

  /** The focus moved: the buffer you chose shows, not the one honk waited for. */
  focusMoved(): void {
    this.reopen = null;
  }

  /** The server closed: honk stops waiting for its channel. */
  serverRemoved(serverId: string): void {
    if (this.reopen?.serverId === serverId) this.reopen = null;
  }

  /** `channel` is the channel honk waits for to reopen. */
  private isReopen(serverId: string, channel: string): boolean {
    return this.reopen?.serverId === serverId && this.host.same(serverId, this.reopen.buffer, channel);
  }
}
