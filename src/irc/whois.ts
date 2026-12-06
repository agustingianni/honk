/**
 * The WHOIS replies of one server. A reply runs from 311 to 318, and shows as one block
 * at its 318. It is tracked by the reply itself, so a /raw WHOIS works the same:
 *
 *   :srv 311 goose alice ~alice fake.host * :Alice   -> the reply starts
 *   :srv 319 goose alice :@#honk #rust               -> its channels (may come in several lines)
 *   :srv 301 goose alice :Gone fishing               -> its away text
 *   :srv 671 goose alice :is using a secure connection  -> one more line (see `detail`)
 *   :srv 318 goose alice :End of /WHOIS list.        -> the block shows
 *
 * A WHOWAS reply has a 312 and a 330 too. Its lines never join a WHOIS reply: see the
 * 312 below, and onNumericLine in manager.ts for the 330.
 *
 * Each server has its own Whois, so nothing here takes a server id. Whois gets what it
 * needs from the manager through WhoisHost.
 */

import type { NumericHandlers } from "./numericTable.ts";
import { whoisDetail, whoisLines, type WhoisInfo } from "./replies.ts";

/** What Whois needs from the manager, for its server. */
export interface WhoisHost {
  /** The name as the server compares names: see nameKey. */
  fold(name: string): string;
  /** Shows the lines of a reply to a command, where you are. */
  showReply(lines: readonly string[]): void;
  /** True while a WHOWAS reply you asked for arrives for `nick`: its 312 is not a WHOIS line. */
  inWhowas(nick: string | undefined): boolean;
  /** `nick` is a bot (#378): its WHOIS reply said so. */
  markBot(nick: string): void;
}

export class Whois {
  /** WHOIS replies being collected, from 311 to 318, by nameKey. */
  private readonly replies = new Map<string, WhoisInfo>();
  /** The nicks (by nameKey) whose WHOIS reply is arriving (311 to 318): their "is away" goes in the WHOIS lines. */
  private readonly pending = new Set<string>();

  constructor(private readonly host: WhoisHost) {}

  /** The numerics of a WHOIS reply, for the manager's lookup table. */
  readonly numerics: NumericHandlers = {
    // 301, "alice is away": in a WHOIS reply it goes in the WHOIS lines. Otherwise it
    // answers a message to someone who is away: the manager shows that one (onAway).
    "301": (args) => {
      const [nick, away] = args;
      if (!nick) return false;
      const key = this.host.fold(nick);
      if (this.replies.has(key)) this.add(nick, { away });
      return this.pending.has(key);
    },
    "311": (args) => {
      const [nick = "", username, host, , realname] = args;
      const key = this.host.fold(nick);
      this.pending.add(key);
      this.replies.set(key, { ...this.replies.get(key), nick, username, host, realname });
      return true;
    },
    "312": (args) => {
      // In a WHOWAS reply: the server they were on. The manager keeps it for that reply.
      if (this.host.inWhowas(args[0])) return false;
      this.add(args[0], { server: args[1], serverInfo: args[2] });
      return true;
    },
    "313": (args) => {
      this.add(args[0], { operator: args[1] });
      return true;
    },
    "317": (args) => {
      this.add(args[0], { idle: parseInt(args[1] ?? "", 10) });
      return true;
    },
    "319": (args) => {
      // A long channel list comes in several 319 lines.
      const before = this.replies.get(this.host.fold(args[0] ?? ""))?.channels ?? [];
      const channels = (args[1] ?? "").split(" ").filter(Boolean);
      this.add(args[0], { channels: [...before, ...channels] });
      return true;
    },
    "318": (args) => {
      const key = this.host.fold(args[0] ?? "");
      this.pending.delete(key);
      const info = this.replies.get(key);
      this.replies.delete(key);
      if (info) this.host.showReply(whoisLines(info));
      return true;
    },
  };

  /**
   * Any other reply between 311 and 318, such as 330 (logged in as) or 671 (uses TLS),
   * is one more WHOIS line. False outside a WHOIS reply for that nick. The manager calls
   * it late, after the errors and the replies it has words for.
   */
  detail(code: string, args: readonly string[]): boolean {
    const whoisKey = this.host.fold(args[0] ?? "");
    if (!this.pending.has(whoisKey)) return false;
    // "335 ci :is a Bot": ci is a bot (#378).
    if (code === "335" && args[0]) this.host.markBot(args[0]);
    const details = this.replies.get(whoisKey)?.details ?? [];
    const line = whoisDetail(code, args);
    if (!details.includes(line)) this.add(args[0], { details: [...details, line] });
    return true;
  }

  /**
   * A new login starts: the replies collected so far get no 318, so they go. Only the
   * replies: clear() also forgets the nicks whose reply is arriving.
   */
  startLogin(): void {
    this.replies.clear();
  }

  /** Forgets the replies that are arriving: the connection is gone, or the casemapping changed. */
  clear(): void {
    this.pending.clear();
    this.replies.clear();
  }

  private add(nick: string | undefined, fields: Partial<WhoisInfo>): void {
    if (!nick) return;
    const key = this.host.fold(nick);
    const before = this.replies.get(key);
    this.replies.set(key, { ...before, nick: before?.nick ?? nick, ...fields });
  }
}
