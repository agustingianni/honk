/**
 * One DCC CHAT connection: lines of text straight between two clients, with no server
 * in between. Each line ends with CR LF, and "\x01ACTION waves\x01" is an action:
 *
 *   peer -> "hi there\r\n"            -> line { text: "hi there", action: false }
 *   peer -> "\x01ACTION waves\x01\r\n" -> line { text: "waves", action: true }
 *   say("hello")                       -> "hello\r\n"
 *
 * The peer is a stranger, so its bytes are read the way a server's are: cut into
 * lines by bytes, at most MAX_CHAT_LINE_BYTES each (a longer one is dropped), and each
 * decoded as UTF-8 or else windows-1252. The text then shows like any chat line,
 * through the same cleaning as text from a server.
 */

import type { Socket } from "node:net";
import type { Clock } from "../../clock.ts";
import { decodeLine, LineFramer } from "../protocol/framer.ts";
import { parseCtcp } from "../protocol/view.ts";
import { dccConnect, type DccTimeouts } from "./transfer.ts";

/** The longest line honk reads from a DCC chat, in bytes. Longer ones are dropped. */
export const MAX_CHAT_LINE_BYTES = 8192;

/**
 * The most lines a peer may send in one second. More closes the chat: a flood of lines
 * would freeze the screen, and no person types that fast.
 */
export const MAX_CHAT_LINES_PER_SECOND = 50;

/** A chat has no idle limit: people can be quiet for hours. Only the connect has one. */
const NO_IDLE = 0;

export interface DccChatOptions {
  address: string;
  port: number;
  timeouts: DccTimeouts;
  /** For the flood limit. */
  clock: Clock;
  /** The connection is open. */
  open: () => void;
  line: (text: string, action: boolean) => void;
  /** Called once, when the chat ends, with why. */
  closed: (reason: string) => void;
}

export class DccChat {
  private readonly socket: Socket;
  private readonly framer = new LineFramer(MAX_CHAT_LINE_BYTES);
  private ended = false;
  /** The second (clock ms / 1000) the peer's lines are counted in, and how many came in it. */
  private second = 0;
  private linesThisSecond = 0;

  constructor(private readonly o: DccChatOptions) {
    this.socket = dccConnect(o.address, o.port, { ...o.timeouts, idleMs: NO_IDLE }, (reason) => this.end(reason));
    this.socket.once("connect", () => o.open());
    this.socket.on("data", (chunk: Buffer) => {
      for (const ev of this.framer.push(chunk)) {
        if (this.ended) return;
        if (ev.kind !== "line") continue;
        const second = Math.floor(this.o.clock.now() / 1000);
        if (second !== this.second) {
          this.second = second;
          this.linesThisSecond = 0;
        }
        if (++this.linesThisSecond > MAX_CHAT_LINES_PER_SECOND) {
          return this.end(`the other side sent more than ${MAX_CHAT_LINES_PER_SECOND} lines in one second`);
        }
        const text = decodeLine(ev.bytes).text;
        const ctcp = parseCtcp(text);
        // Another CTCP inside a chat, such as VERSION, gets no answer and does not show.
        if (ctcp && ctcp.command !== "ACTION") continue;
        o.line(ctcp ? ctcp.text : text, ctcp !== undefined);
      }
    });
    this.socket.on("close", () => this.end("the other side closed it"));
  }

  /** Sends one line, an action with `action`. False when the chat has ended. */
  say(text: string, action = false): boolean {
    if (this.ended) return false;
    // One line: a CR or LF inside would start a second line the peer reads.
    const line = text.replace(/[\r\n]/g, " ");
    this.socket.write(`${action ? `\x01ACTION ${line}\x01` : line}\r\n`);
    return true;
  }

  /** Ends the chat. */
  close(reason = "you closed it"): void {
    this.end(reason);
  }

  private end(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.socket.destroy();
    this.o.closed(reason);
  }
}
