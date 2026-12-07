/**
 * Away replies: your own /away as the server answers it, and someone you write to who
 * is away.
 *
 *   /away lunch   -> :srv 306 goose :You have been marked as being away      -> "You are away: lunch."
 *   /away         -> :srv 305 goose :You are no longer marked as being away  -> "You are back."
 *   /msg alice hi -> :srv 301 goose alice :Gone fishing                      -> "alice is away: Gone fishing", once
 *
 * Each server has its own Away, so nothing here takes a server id. Away gets what it
 * needs from the manager through AwayHost.
 */
import type { NumericHandlers } from "./numericTable.ts";
import type { Session } from "./protocol/index.ts";

/** What Away needs from the manager, for its server. */
export interface AwayHost {
  /** Your away text, which the status bar shows: undefined when you are not away, "" for away with no text. */
  awayText(): string | undefined;
  /** Sets your away text, after the server took your AWAY, or clears it. */
  setAwayText(text: string | undefined): void;
  /** The key of a nick or a Buffer name, in the server's casemapping (see nameKey). */
  fold(name: string): string;
  /** Where a reply about `nick` goes: their DM if it is open, else where you are (see replyWhere). */
  replyWhere(nick: string): string;
  /** Where the answer to a command goes: the Buffer you typed it in (see replyTarget). */
  replyTarget(): string;
  /** Shows `text` in `buffer` as a system line. */
  show(buffer: string, text: string): void;
}

export class Away {
  /** The text of your last /away, "" to come back, until its 305 or 306. */
  private asked?: string;
  /**
   * The away text last shown, by nick (see nameKey) and then by buffer, so a DM says
   * "is away" once, not per message.
   */
  private shown = new Map<string, Map<string, string>>();

  constructor(private readonly host: AwayHost) {}

  /**
   * The answers to your AWAY: 305 you are back, 306 you are away. 301 is not here:
   * Whois takes it inside a WHOIS reply, and the manager passes the others to someoneAway.
   */
  readonly numerics: NumericHandlers = {
    "305": () => {
      this.ownAway(false);
      return true;
    },
    "306": () => {
      this.ownAway(true);
      return true;
    },
  };

  /** You typed /away: its 306 reply shows `text`, "" to come back. */
  ask(text: string): void {
    this.asked = text;
  }

  /**
   * 301, "alice is away", outside a WHOIS reply (see whois.ts for the one inside): the
   * server answers a message to someone who is away. It says so on every message, so a
   * DM shows it only when the away text changes.
   */
  someoneAway(nick: string | undefined, away: string | undefined): void {
    if (!nick) return;
    const key = this.host.fold(nick);
    const where = this.host.replyWhere(nick);
    const text = away ?? "";
    let shown = this.shown.get(key);
    if (!shown) this.shown.set(key, (shown = new Map()));
    const whereKey = this.host.fold(where);
    if (shown.get(whereKey) === text) return;
    shown.set(whereKey, text);
    this.host.show(where, text ? `${nick} is away: ${text}` : `${nick} is away.`);
  }

  /** `nick` wrote: the next "is away" for them shows again, even with the same text. */
  spoke(nick: string): void {
    this.shown.delete(this.host.fold(nick));
  }

  /**
   * You were away when the last connection ended: a new connection starts not away, so
   * honk sends your /away text again. A Bouncer that kept you away answers 306 too.
   * An away state with no text (an unasked 306) is not sent: it is dropped. With
   * draft/pre-away the text already went before CAP END (#381), so nothing is sent.
   */
  restore(session: Session): void {
    const text = this.host.awayText();
    if (text === undefined) return;
    if (!text) {
      this.host.setAwayText(undefined);
      return;
    }
    if (session.awaySentEarly) return;
    this.asked = text;
    session.send("AWAY", [text]);
  }

  /** The connection is gone: the answer to an /away will not come. */
  connectionLost(): void {
    this.asked = undefined;
  }

  /**
   * Forgets which "is away" texts were shown, with the other requests whose answers name
   * a nick: at a new connection, and at a new casemapping, when the keys no longer match.
   */
  forgetShown(): void {
    this.shown.clear();
  }

  /**
   * 305 or 306: the server took your AWAY. One short line says so, with the text you
   * gave, and the status bar shows it (awayText):
   *
   *   /away lunch -> "You are away: lunch."
   *   /away       -> "You are back."
   */
  private ownAway(away: boolean): void {
    const asked = this.asked;
    this.asked = undefined;
    const awayText = away ? asked || this.host.awayText() || "" : undefined;
    this.host.setAwayText(awayText);
    const line = !away ? "You are back." : awayText ? `You are away: ${awayText}.` : "You are away.";
    this.host.show(this.host.replyTarget(), line);
  }
}
