/**
 * Client-only tags that honk sends on its own, such as `+typing` (#190), each in a
 * TAGMSG with a label. A server refuses a TAGMSG as it refuses a PRIVMSG: 401 for a
 * nick that left, 404 in a +m channel. The label tells honk that such an error answers
 * the TAGMSG, so the error shows nothing and marks no message of yours "not sent".
 *
 *   -> @+typing=active;label=ct5 TAGMSG alice
 *   <- @label=ct5 :srv 401 goose alice :No such nick   -> answered: true, onRefused runs
 *
 * Only for a server with labeled-response: without it, honk can't tell the answers apart.
 */

import { isErrorNumeric } from "./replies.ts";
import type { BufferName } from "../types.ts";

/** The most TAGMSGs that wait for the server's answer, on all servers together. */
const MAX_WAITING = 100;

/** True for an answer that refuses a command: an error numeric, or FAIL. */
function isRefusal(command: string): boolean {
  return command === "FAIL" || isErrorNumeric(command);
}

export class ClientTagSender {
  /** What to do on a refusal, for each TAGMSG that waits for its answer, by label. */
  private readonly waiting = new Map<string, () => void>();
  private seq = 0;

  constructor(
    /** Sends `tags` (the label among them) in a TAGMSG to `target`. False when it can't. */
    private readonly sendTagmsg: (serverId: string, target: BufferName, tags: Record<string, string>) => boolean,
  ) {}

  /** Sends `tags` to `target` in a labeled TAGMSG. `onRefused` runs if the server refuses it. */
  send(serverId: string, target: BufferName, tags: Record<string, string>, onRefused: () => void): void {
    // Unique on every server, so the label alone finds its TAGMSG.
    const label = `ct${++this.seq}`;
    if (!this.sendTagmsg(serverId, target, { ...tags, label })) return;
    this.waiting.set(label, onRefused);
    if (this.waiting.size > MAX_WAITING) this.waiting.delete(this.waiting.keys().next().value!);
  }

  /** True when a line with `label` and `command` answers a TAGMSG sent here: it shows nothing. */
  answered(label: string, command: string): boolean {
    const onRefused = this.waiting.get(label);
    if (onRefused === undefined) return false;
    this.waiting.delete(label);
    if (isRefusal(command)) onRefused();
    return true;
  }

  /** False while no TAGMSG waits, so a line's label need not be looked at. */
  get waitsForAnswers(): boolean {
    return this.waiting.size > 0;
  }
}
