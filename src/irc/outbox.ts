/**
 * Your lines on their way out: sent, then confirmed or failed. A line shows at once as
 * "sending" (delivery "pending"). Then:
 *
 *   Enter "hi"      -> send: shown as sending, its PRIVMSG goes into the send queue
 *   the line leaves -> sent: its delivery check starts (delivery.ts)
 *   PING marker     -> sent: the marker confirms every line before it
 *   PONG comes      -> pong: those lines are delivered
 *   or its echo     -> echo: the line is delivered, and takes the server's text (echo.ts)
 *   a refusal (404) -> refused: the line is "not sent"
 *   no PONG in time -> the lines failed, and the host ends the connection
 *   connection ends -> drop: every line still on its way failed
 *
 * The send queue can hold a line for seconds (pacing), so its check starts when it
 * leaves, not when you press Enter.
 */

import { bufferKey, bufferWithLine, makeMessage, moveOwnLine, updateLines } from "./buffers.ts";
import { DeliveryTracker, type SentLine } from "./delivery.ts";
import { type ChatKind, EchoTracker, type SentPart } from "./echo.ts";
import type { LineTags } from "./ircLine.ts";
import { type Casemapping, casemappingOf, nameKey, sameNick } from "./names.ts";
import { formatMessage, InvalidLineError, isMarker, multilineLines, type MultilinePart, type Session } from "./protocol/index.ts";
import { hidePasswords } from "./protocol/redact.ts";
import type { ChatMessage, ServerState } from "../types.ts";

/** The command a chat line goes out as: a notice as NOTICE, the rest as PRIVMSG. */
function commandOf(kind: ChatKind): "PRIVMSG" | "NOTICE" {
  return kind === "notice" ? "NOTICE" : "PRIVMSG";
}

/** A PRIVMSG or NOTICE text as a line: "\x01ACTION waves\x01" is the action "waves". */
function sentPart(kind: ChatKind, text: string): SentPart {
  if (kind === "notice") return { kind, text };
  if (!text.startsWith("\x01ACTION ")) return { kind: "message", text };
  return { kind: "action", text: text.slice(8, text.endsWith("\x01") ? -1 : undefined) };
}

/**
 * The PRIVMSG (or NOTICE) parts of `text` to `target` as they go out: a long line is
 * split into several. Or why it can't go out, to show instead of sending anything.
 */
export function splitForSend(
  session: Session,
  target: string,
  kind: ChatKind,
  text: string,
): string[] | string {
  try {
    const parts = session.split(target, text, { action: kind === "action", notice: kind === "notice" });
    // Throws as session.send would, before anything is shown or tracked.
    for (const part of parts) formatMessage(commandOf(kind), [target, part]);
    return parts;
  } catch (err) {
    // RangeError: a target so long that no text fits in the line.
    if (err instanceof RangeError) return `Can't send to ${target.slice(0, 30)}...: the name is too long.`;
    if (err instanceof InvalidLineError) return `Can't send that line: ${err.message}.`;
    throw err;
  }
}

/** The lines of one server on their way out. */
interface Queue {
  /**
   * The parts of your lines that wait in the send queue, oldest first. `line` is on
   * the last part: when it leaves, the line's delivery check starts. `first` is on the
   * first part of a split line: when it leaves, the line is `leaving`. See Outbox.sent.
   */
  outgoing: { wire: string; line?: SentLine; first?: SentLine }[];
  /**
   * The split line whose first part left the send queue and whose last part did not
   * leave yet. Its delivery check has not started, but the server can refuse it already.
   * See Outbox.refused.
   */
  leaving?: SentLine;
  /** Delivery tokens of lines sent since the last window marker. */
  unmarked: string[];
  /** Window markers sent ("honk-w3"), each with the newest delivery token its PONG confirms. */
  markers: { token: string; confirms: string }[];
  /** Ids of your lines sent as one PRIVMSG and not confirmed yet: their echo confirms them. */
  oneLine: Set<string>;
  /** Your draft/multiline batches sent, oldest first, for a FAIL BATCH (see batchRefused). */
  multiline: SentLine[];
}

/** What Outbox needs from the manager. */
export interface OutboxHost {
  server(serverId: string): ServerState | undefined;
  /** Shows a Line in a Buffer, and opens the Buffer if it has to. */
  show(serverId: string, buffer: string, message: ChatMessage): void;
  /** These lines reached the server: the Log writes them. */
  logDelivered(serverId: string, lines: SentLine[]): void;
  /** The echo of a line came: the Log writes it with the server's msgid. */
  logEchoed(serverId: string, bufferName: string, messageId: string): void;
  /** No PONG in time: the connection looks dead. The lines are marked failed already. */
  timedOut(serverId: string): void;
  /** Tells React that the state changed. */
  emit(): void;
}

export class Outbox {
  private readonly queues = new Map<string, Queue>();
  /** The last draft/multiline batch reference used: "honk3". */
  private batches = 0;
  /** Matches the echo of each line you send to the line already shown. See echo.ts. */
  private readonly echoes = new EchoTracker();
  /** Confirms that the lines you send reach the server. See delivery.ts. */
  private readonly delivery: DeliveryTracker;

  constructor(private readonly host: OutboxHost) {
    this.delivery = new DeliveryTracker({
      delivered: (serverId, lines) => {
        const queue = this.queues.get(serverId);
        for (const l of lines) queue?.oneLine.delete(l.messageId);
        if (queue?.multiline.length) queue.multiline = queue.multiline.filter((m) => !lines.some((l) => l.messageId === m.messageId));
        this.host.logDelivered(serverId, this.setDelivery(serverId, lines, undefined));
      },
      timedOut: (serverId, lines) => {
        this.setDelivery(serverId, lines, "failed");
        this.host.timedOut(serverId);
      },
    });
  }

  /**
   * Sends one of your lines in `parts` (from splitForSend), shows it as "sending", and
   * starts confirming it with a PING (see delivery.ts). With echo-message, its echo is
   * awaited (see echo.ts).
   */
  send(
    serverId: string,
    session: Session,
    target: string,
    kind: ChatKind,
    text: string,
    parts: readonly string[],
  ): void {
    const command = commandOf(kind);
    const wires = parts.map((part) => formatMessage(command, [target, part]));
    const line = this.track(serverId, session, target, kind, text, parts.map((part) => sentPart(kind, part)), wires);
    if (!line) return;
    if (parts.length === 1) this.queue(serverId).oneLine.add(line.messageId);
    for (const part of parts) session.send(command, [target, part]);
  }

  /**
   * Sends one of your messages as a draft/multiline batch (#178): its lines, and the
   * parts of a long line joined with draft/multiline-concat. It shows as one Line, and
   * its Echo comes back as one message with the same text. The batch goes out whole
   * (see Session.sendGroup).
   */
  sendMultiline(serverId: string, session: Session, target: string, text: string, parts: readonly MultilinePart[]): void {
    const ref = `honk${++this.batches}`;
    const wires = multilineLines("PRIVMSG", target, ref, parts);
    const line = this.track(serverId, session, target, "message", text, [{ kind: "message", text }], wires);
    if (!line) return;
    const queue = this.queue(serverId);
    // Its echo confirms it; a FAIL BATCH refuses it (see batchRefused).
    queue.oneLine.add(line.messageId);
    queue.multiline.push(line);
    let sent = false;
    try {
      sent = session.sendGroup(wires);
    } finally {
      // Nothing went out: the Line is "not sent", and its wires must not block the
      // delivery check of later lines (see sent).
      if (!sent) {
        queue.outgoing = queue.outgoing.filter((o) => o.line !== line && o.first !== line && !wires.includes(o.wire));
        queue.oneLine.delete(line.messageId);
        queue.multiline = queue.multiline.filter((l) => l !== line);
        this.echoes.forget(serverId, line.messageId);
        this.setDelivery(serverId, [line], "failed");
      }
    }
  }

  /**
   * The server refused a draft/multiline batch (FAIL BATCH ...). It answers in order, so
   * it is the oldest batch still on its way: mark it "not sent".
   */
  batchRefused(serverId: string): void {
    const queue = this.queues.get(serverId);
    if (!queue) return;
    // A batch no longer in oneLine was confirmed or refused already.
    while (queue.multiline[0] && !queue.oneLine.has(queue.multiline[0].messageId)) queue.multiline.shift();
    const line = queue.multiline.shift();
    if (!line) return;
    queue.oneLine.delete(line.messageId);
    this.delivery.forget(serverId, line.messageId);
    this.setDelivery(serverId, [line], "failed");
    this.echoes.forget(serverId, line.messageId);
  }

  /**
   * Shows one of your lines as "sending" and queues its wire lines for the delivery
   * check (see sent). Undefined when the server is gone.
   */
  private track(
    serverId: string,
    session: Session,
    target: string,
    kind: ChatKind,
    text: string,
    echoParts: SentPart[],
    wires: readonly string[],
  ): SentLine | undefined {
    const server = this.host.server(serverId);
    if (!server) return undefined;
    const casemapping = casemappingOf(server);
    const nick = server.nick;
    const message = makeMessage(kind, text, { from: nick, isSelf: true });
    message.delivery = "pending";
    this.host.show(serverId, target, message);
    const bufferName = bufferKey(server, target);
    // With echo-message the server sends the line back. A line to yourself comes back
    // even without it; a second copy of it is dropped by msgid (IrcManager.pushMessage).
    const echoed = session.caps.has("echo-message") || sameNick(target, nick, casemapping);
    const line: SentLine = { bufferName, messageId: message.id, echoed };
    if (echoed) this.echoes.add(serverId, nameKey(bufferName, casemapping), message.id, echoParts);
    // Its delivery check starts when its last wire line leaves the send queue. See sent.
    const queue = this.queue(serverId);
    const last = wires.length - 1;
    wires.forEach((wire, i) => {
      queue.outgoing.push({
        wire,
        ...(i === last ? { line } : {}),
        ...(i === 0 && last > 0 ? { first: line } : {}),
      });
    });
    return line;
  }

  /**
   * A line left the send queue. The last part of one of your lines starts its delivery
   * check now, not when you pressed Enter: pacing can hold a line for seconds. A window
   * marker's PONG confirms every line sent before it (see pong), so a line needs no
   * PING of its own.
   */
  sent(serverId: string, line: string): void {
    // No queue: no line of yours was sent since the connection began.
    const queue = this.queues.get(serverId);
    if (!queue) return;
    if (isMarker(line)) {
      const confirms = queue.unmarked.at(-1);
      queue.unmarked = [];
      if (confirms) queue.markers.push({ token: line.slice("PING :".length), confirms });
      return;
    }
    const head = queue.outgoing[0];
    if (head?.wire !== line) return;
    queue.outgoing.shift();
    if (head.first) queue.leaving = head.first;
    if (!head.line) return;
    queue.leaving = undefined;
    this.delivery.track(serverId, head.line, (token) => queue.unmarked.push(token));
  }

  /** A PONG with `token`: for a window marker, or for the PING of a network change (see probe). */
  pong(serverId: string, token: string): void {
    const queue = this.queues.get(serverId);
    const i = queue ? queue.markers.findIndex((m) => m.token === token) : -1;
    if (!queue || i === -1) return this.delivery.pong(serverId, token);
    const { confirms } = queue.markers[i]!;
    queue.markers.splice(0, i + 1);
    this.delivery.pong(serverId, confirms);
  }

  /** The network changed: a PING checks that the connection still works. */
  probe(serverId: string, session: Session): void {
    this.delivery.probe(serverId, (token) => session.send("PING", [token]));
  }

  /**
   * If a line of yours to `target` is the echo of one you sent here, it takes over
   * that line, and returns true. See Chat and echo.ts.
   *
   * The line then shows the text the server has (trimmed, or the first part of a split
   * line) and gets its msgid and time, so history doesn't add it again. With the
   * server's time it also moves to its place in time order: History is matched by the
   * server's time (see replay.ts), and honk's clock can be off.
   */
  echo(serverId: string, target: string, part: SentPart, tags: LineTags): boolean {
    const server = this.host.server(serverId);
    if (!server) return false;
    const shownId = this.echoes.take(serverId, nameKey(target, casemappingOf(server)), part);
    if (!shownId) return false;
    // The echo of a whole line shows it reached the server, before the PONG that
    // would also say so. A refusal that follows is then for a later line (#100).
    if (this.queues.get(serverId)?.oneLine.has(shownId)) this.delivery.confirm(serverId, shownId);
    // The echo names the nick the line was sent to, which may have changed since.
    const bufferName = bufferWithLine(server, bufferKey(server, target), shownId);
    if (!bufferName) return true;
    updateLines(server, bufferName, new Set([shownId]), (m) => ({
      ...m,
      // Hidden as the line it takes over was (#427): "IDENTIFY (hidden)".
      text: hidePasswords(target, part.text),
      ...(tags.msgid && { msgid: tags.msgid }),
      ...(tags.timeFromServer && { timestamp: new Date(tags.time), timeFromServer: true }),
      // A broken server clock: the line keeps the time you sent it, and the echo's
      // time goes aside for the Replay rule (ADR 0003, rule 6).
      ...(tags.serverTime !== undefined && { serverTime: new Date(tags.serverTime) }),
    }));
    if (tags.timeFromServer) moveOwnLine(server, bufferName, shownId);
    this.host.logEchoed(serverId, bufferName, shownId);
    this.host.emit();
    return true;
  }

  /**
   * The server refused a message to `target` (404, 401...): mark that line "not sent"
   * instead of letting the next PONG mark it delivered. The server answers in order, so
   * the refusal is for the oldest line to `target` that left: one whose delivery check
   * runs, else a split line that is still leaving.
   */
  refused(serverId: string, target: string): void {
    const mapping = casemappingOf(this.host.server(serverId));
    const refused = this.delivery.reject(serverId, target, mapping) ?? this.takeLeaving(serverId, target, mapping);
    if (!refused) return;
    const queue = this.queues.get(serverId);
    queue?.oneLine.delete(refused.messageId);
    if (queue?.multiline.length) queue.multiline = queue.multiline.filter((l) => l.messageId !== refused.messageId);
    this.setDelivery(serverId, [refused], "failed");
    this.echoes.forget(serverId, refused.messageId);
  }

  /**
   * The server's casemapping changed: the echoes waiting are keyed by the old one, so
   * they can't match any more, and are dropped. See IrcManager.settleCasemapping.
   */
  casemappingChanged(serverId: string): void {
    this.echoes.drop(serverId);
  }

  /** The connection closed: lines not sent yet, or still waiting for their PONG, may not have arrived. */
  drop(serverId: string): void {
    this.echoes.drop(serverId);
    const unsent = (this.queues.get(serverId)?.outgoing ?? []).flatMap((o) => (o.line ? [o.line] : []));
    this.queues.delete(serverId);
    this.setDelivery(serverId, [...this.delivery.drop(serverId), ...unsent], "failed");
  }

  /**
   * Takes the split line still leaving, if it goes to `target`, so that its delivery
   * check never starts when its last part leaves.
   */
  private takeLeaving(serverId: string, target: string, mapping: Casemapping): SentLine | undefined {
    const queue = this.queues.get(serverId);
    const line = queue?.leaving;
    if (!queue || !line || !sameNick(line.bufferName, target, mapping)) return undefined;
    queue.leaving = undefined;
    const last = queue.outgoing.find((o) => o.line === line);
    if (last) delete last.line;
    return line;
  }

  /** The queue of a server, made on its first line sent. drop removes it. */
  private queue(serverId: string): Queue {
    let queue = this.queues.get(serverId);
    if (!queue) {
      queue = { outgoing: [], unmarked: [], markers: [], oneLine: new Set(), multiline: [] };
      this.queues.set(serverId, queue);
    }
    return queue;
  }

  /**
   * Sets the delivery state of sent lines. `undefined` means the server has them.
   * Returns the lines still shown, each with the Buffer it is in now (see
   * bufferWithLine).
   */
  private setDelivery(serverId: string, lines: SentLine[], state: ChatMessage["delivery"]): SentLine[] {
    const server = this.host.server(serverId);
    if (!server || lines.length === 0) return [];
    const shown: SentLine[] = [];
    const idsByBuffer = new Map<string, Set<string>>();
    for (const l of lines) {
      const bufferName = bufferWithLine(server, l.bufferName, l.messageId);
      if (!bufferName) continue;
      shown.push({ ...l, bufferName });
      const ids = idsByBuffer.get(bufferName) ?? new Set<string>();
      ids.add(l.messageId);
      idsByBuffer.set(bufferName, ids);
    }
    for (const [name, ids] of idsByBuffer) {
      updateLines(server, name, ids, (m) => {
        const { delivery: _, ...rest } = m;
        return state ? { ...rest, delivery: state } : rest;
      });
    }
    this.host.emit();
    return shown;
  }
}
