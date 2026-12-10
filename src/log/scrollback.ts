/**
 * Scrollback from the Log: the Lines a Buffer shows when it opens, and the older pages
 * it loads when you scroll to its top (see Log.scrollback):
 *
 *   open #honk           -> the newest 200 Lines, oldest first
 *   scroll to the top    -> the 200 Lines before the oldest one shown, and so on
 *
 * Redacted lines come too, with who deleted them; storedMessages words them.
 */

import { joinText, kickText, modeText, nickText, partText, quitText, redactedMessage, renameText, selfJoinText, selfKickText, topicText } from "../irc/eventText.ts";
import { messageTime } from "../clock.ts";
import type { ChatMessage, MessageKind } from "../types.ts";
import type { StoredLine } from "./storedLine.ts";
import { relayedLine } from "../irc/bridges.ts";

/** How many Lines a Buffer loads when it opens, and with each older page. */
export const SCROLLBACK_LINES = 200;

/**
 * Lines of Buffer `buffer` from the Log as ChatMessages, worded as the chat pane words
 * them live. A Redacted line reads "[message deleted by alice]". A message from one of
 * `bridges`, the nicks of the Bridge bots of a channel, is a Relayed line (#769).
 */
export function storedMessages(buffer: string, lines: readonly StoredLine[], bridges: readonly string[] = []): ChatMessage[] {
  const relay = (m: ChatMessage) =>
    (m.from !== undefined && bridges.some((b) => b.toLowerCase() === m.from!.toLowerCase()) && relayedLine(m)) || m;
  return lines.map((row) => relay(storedMessage(buffer, row)));
}

/** One Line of Buffer `buffer` from the Log. See storedMessages. */
function storedMessage(buffer: string, row: StoredLine): ChatMessage {
  {
    const line = (kind: MessageKind, text: string, from?: string, event?: ChatMessage["event"]): ChatMessage => ({
      id: `log-${row.id}`,
      logId: row.id,
      msgid: row.msgid,
      ...messageTime(row),
      kind,
      from,
      text,
      isSelf: row.self,
      isMention: row.mention,
      ...(event && { event }),
    });
    if (row.redactedBy !== undefined) {
      // It keeps its msgid, so a Replay of the deleted text is dropped (ADR 0003).
      return redactedMessage(line("message", "", row.nick), row.redactedBy);
    }
    switch (row.kind) {
      case "message":
      case "action":
      case "notice":
        return line(row.kind, row.text, row.nick);
      case "join":
        return row.self
          ? line("join", selfJoinText(buffer))
          : line("join", joinText(row.nick, buffer), undefined, { nick: row.nick, move: "join" });
      case "part":
        return line("part", partText(row.nick, buffer, row.text), undefined, { nick: row.nick, move: "part" });
      case "quit":
        return line("part", quitText(row.nick, row.text), undefined, { nick: row.nick, move: "quit" });
      case "nick":
        return line("system", nickText(row.nick, row.subject ?? ""));
      case "rename": {
        const [from = "", to = buffer] = (row.subject ?? "").split(" ");
        return line("system", renameText(row.nick, from, to, row.text));
      }
      case "mode":
        return Object.assign(line("system", modeText(row.nick, row.text)), {
          modeChange: { by: row.nick, args: row.text.split(" ") },
        });
      case "kick":
        // A kick of you is logged as a Mention.
        return line("error", row.mention ? selfKickText(row.nick, buffer, row.text) : kickText(row.subject ?? "", row.nick, row.text));
      default:
        return line("system", topicText(row.nick, row.text));
    }
  }
}
