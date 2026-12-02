/**
 * Deleted Lines (IRCv3 draft/message-redaction): a REDACT turns a Line on screen into a
 * Redacted line, and marks it in the Log.
 *
 *   @msgid=m42 :alice!a@h PRIVMSG #honk :my password is hunter2
 *   :alice!a@h REDACT #honk m42 :oops
 *   -> alice's Line in #honk reads "[message deleted by alice]", in its place, with its time
 *
 * A REDACT can come before its Line: a History batch sends its REDACTs here first, a
 * later History page can hold the Line, and a live REDACT can come while the batch with
 * the Line is still open. Such a redaction waits, and the Line shows deleted when it
 * comes (`apply`), so it never counts as unread or as a Mention. The Log keeps its own
 * waiting redactions (Log.redact).
 */

import { dmNames, updateLines } from "./buffers.ts";
import { redactedMessage } from "./eventText.ts";
import { chantypesOf, isChannelName } from "./names.ts";
import { type Line, nickOf } from "./protocol/index.ts";
import { MAX_EARLY_REDACTIONS } from "../log/log.ts";
import type { ChatMessage, ServerState } from "../types.ts";

/** What Redactions needs from the manager. */
export interface RedactionHost {
  server(serverId: string): ServerState | undefined;
  /** The key of the Buffer called `name`. See bufferKey. */
  bufferKey(serverId: string, name: string): string;
  /** Marks the Line in the Log, when honk keeps one. See LogRecorder.redact. */
  log(serverId: string, line: Line): void;
  /** Tells React the state changed. */
  emit(): void;
}

export class Redactions {
  /** Redactions whose Line no Buffer has yet, by server id and msgid: who deleted it. */
  private readonly waiting = new Map<string, string>();

  constructor(private readonly host: RedactionHost) {}

  /**
   * REDACT <target> <msgid>: deletes that Line on screen and in the Log. In a DM the
   * target is your nick, and the one who deletes it may be an operator, so every DM is
   * searched. A Line no Buffer has yet waits for `apply`.
   */
  redact(serverId: string, line: Line): void {
    this.host.log(serverId, line);
    const server = this.host.server(serverId);
    const [target, msgid] = line.msg.params;
    if (!server || !target || !msgid) return;
    const by = nickOf(line.msg);
    const names = isChannelName(target, chantypesOf(server)) ? [this.host.bufferKey(serverId, target)] : dmNames(server);
    let found = false;
    for (const name of names) found = redactLine(server, name, msgid, by) || found;
    if (found) return this.host.emit();
    this.waiting.set(waitingKey(serverId, msgid), by);
    if (this.waiting.size > MAX_EARLY_REDACTIONS) this.waiting.delete(this.waiting.keys().next().value!);
  }

  /** `message`, or it as a Redacted line if a REDACT for it came first. */
  apply(serverId: string, message: ChatMessage): ChatMessage {
    if (message.msgid === undefined) return message;
    const key = waitingKey(serverId, message.msgid);
    const by = this.waiting.get(key);
    if (by === undefined) return message;
    this.waiting.delete(key);
    return redactedMessage(message, by);
  }
}

const waitingKey = (serverId: string, msgid: string) => `${serverId}\0${msgid}`;

/**
 * Shows the Line with `msgid` in Buffer `name` as a Redacted line, in its place, with
 * its sender and time. False if the Buffer has no such Line.
 */
function redactLine(server: ServerState, name: string, msgid: string, by: string): boolean {
  const line = server.buffers[name]?.messages.findLast((m) => m.msgid === msgid);
  if (!line) return false;
  updateLines(server, name, new Set([line.id]), (m) => redactedMessage(m, by));
  return true;
}
