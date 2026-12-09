/**
 * History: CHATHISTORY on top of request(), and the messages of a History batch with
 * the same typed view as live lines. Both read the closed batch. The lines inside it
 * also stream live, marked `history`, and the live code skips them.
 *
 *   const { messages } = await fetchHistory(session, "LATEST", "#honk", "*", 50);
 *   messages[0].view -> { type: "privmsg", from: "alice", text: "\x01ACTION waves\x01",
 *                         ctcp: { command: "ACTION", text: "waves" }, ... }
 */

import { nickOf, type Param, type Params } from "./message.ts";
import type { Reply, RequestOptions } from "./requests.ts";
import { type LineTime, timeOf } from "../../clock.ts";
import { HISTORY_TYPES, linesOf, type Batch, type Line } from "./stream.ts";
import { textView, view, type Known } from "./view.ts";

/** The batch type of one message in several lines (IRCv3 draft/multiline). */
export const MULTILINE_BATCH = "draft/multiline";

export type HistoryCommand = "LATEST" | "BEFORE" | "AFTER" | "AROUND";

/**
 * One message, live or in History. Its time is the one Stream decided for its line, or
 * for a draft/multiline message, for its BATCH line (see LineTime).
 */
export interface HistoryMessage extends LineTime {
  /** For a draft/multiline message, the msgid of its BATCH line (ergo), else of its first line. */
  readonly msgid: string | undefined;
  /**
   * The same view as a live line. A draft/multiline message is one privmsg or notice,
   * with its lines joined. Undefined for a command with no view.
   */
  readonly view: Known | undefined;
  /** The lines it was made of: more than one for a draft/multiline message. */
  readonly lines: readonly Line[];
}

/** Clamps to ISUPPORT CHATHISTORY (#147): soju answers FAIL to a bigger limit. */
export function clampLimit(limit: number, serverMax: number | undefined): number {
  return serverMax ? Math.max(1, Math.min(limit, serverMax)) : limit;
}

/** The History batch in a reply: ergo sends it bare, soju and UnrealIRCd wrap it in labeled-response. */
export function historyBatch(r: Reply): Batch | undefined {
  if (r.kind !== "batch") return undefined;
  const find = (b: Batch): Batch | undefined => {
    if (HISTORY_TYPES.includes(b.type)) return b;
    for (const item of b.items) {
      if ("kind" in item) continue;
      const found = find(item);
      if (found) return found;
    }
    return undefined;
  };
  return find(r.batch);
}

/**
 * The messages of a History batch (chathistory or znc.in/playback), in order. An inner
 * draft/multiline batch becomes one message: its lines joined with "\n", or with
 * nothing when a line has the draft/multiline-concat tag.
 */
export function historyMessages(b: Batch): HistoryMessage[] {
  const out: HistoryMessage[] = [];
  for (const item of b.items) {
    if ("kind" in item) {
      out.push({ msgid: item.msg.tags.get("msgid"), ...timeOf(item), view: view(item.msg), lines: [item] });
    } else if (item.type === MULTILINE_BATCH) {
      const message = multilineMessage(item);
      if (message) out.push(message);
    } else {
      out.push(...historyMessages(item));
    }
  }
  return out;
}

/**
 * The text of one draft/multiline batch, as a client with the cap joins it: a "\n"
 * between lines, nothing before a draft/multiline-concat part. honk sends with the same
 * rule (multiline.ts), so its Echo matches the Line it shows.
 *
 *   [{ "one", false }, { "two", false }, { "more", true }] -> "one\ntwomore"
 */
export function batchText(parts: readonly { readonly text: string; readonly concat: boolean }[]): string {
  return parts.map((p, i) => (i === 0 || p.concat ? p.text : `\n${p.text}`)).join("");
}

/**
 * A draft/multiline batch as one message, live or in History. Undefined for an empty one.
 *
 *   @msgid=ml BATCH +m draft/multiline #c
 *   @batch=m PRIVMSG #c :one
 *   @batch=m;draft/multiline-concat PRIVMSG #c :more   -> privmsg "onemore", msgid "ml"
 */
export function multilineMessage(b: Batch): HistoryMessage | undefined {
  const lines = [...linesOf(b)];
  const first = lines[0];
  if (!first) return undefined;
  const text = batchText(lines.map((l) => ({ text: l.msg.params[1] ?? "", concat: l.msg.tags.has("draft/multiline-concat") })));
  const m = first.msg;
  const type = m.command === "NOTICE" ? "notice" : "privmsg";
  // The msgid and time of a multiline message are on its BATCH line (ergo).
  return {
    msgid: b.tags.get("msgid") ?? m.tags.get("msgid"),
    ...timeOf(b.time ?? first),
    view: textView(type, nickOf(m), m.params[0] ?? "", text),
    lines,
  };
}

/** What fetchHistory needs: a Session. */
export interface HistoryClient {
  request(command: string, params: Params, o?: RequestOptions): Promise<Reply>;
  readonly chathistoryLimit: number | undefined;
}

/**
 * One CHATHISTORY request, on the background lane. `at` is "*" for LATEST, or
 * "msgid=..." or "timestamp=..." (msgid only when ISUPPORT MSGREFTYPES allows it).
 */
export async function fetchHistory(
  c: HistoryClient,
  cmd: HistoryCommand,
  target: Param,
  at: string,
  limit: number,
  o: Omit<RequestOptions, "match"> = {},
): Promise<{ batch: Batch; limit: number; messages: HistoryMessage[] }> {
  const n = clampLimit(limit, c.chathistoryLimit);
  const r = await c.request("CHATHISTORY", [cmd, target, at, String(n)], {
    ...o,
    lane: o.lane ?? "background",
    match: (x) => x.kind === "batch" && x.batch.type === "chathistory" && x.batch.params[0] === target,
  });
  const batch = historyBatch(r);
  if (!batch) throw new Error(`CHATHISTORY ${cmd}: no chathistory batch in the reply (${r.kind})`);
  return { batch, limit: n, messages: historyMessages(batch) };
}

