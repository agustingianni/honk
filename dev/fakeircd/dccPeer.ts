/**
 * The other side of a DCC connection, for tests: a sender that offers a file, and a
 * peer that offers a chat. Each listens on 127.0.0.1 on a free port, as a DCC sender
 * does, and gives the text of its offer to send over IRC:
 *
 *   const sender = await DccFileSender.start(Buffer.from("hello"));
 *   sender.offer("notes.txt") -> "DCC SEND notes.txt 2130706433 53211 5"
 *   await sender.finished     -> the acks the receiver sent, as numbers
 */

import { createServer, type Server, type Socket } from "node:net";
import { offerText } from "../../src/irc/dcc/offer.ts";

/** Starts a TCP server on 127.0.0.1 on a free port. */
async function listen(onSocket: (s: Socket) => void): Promise<{ server: Server; port: number }> {
  const server = createServer(onSocket);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return { server, port: address.port };
}

/** What a DccFileSender sends: the file, then optionally more, or it stops early. */
export interface SendPlan {
  /** Bytes written after the file, which an honest sender never sends. */
  extra?: Uint8Array;
  /** Write only this many bytes, then close: the transfer breaks. */
  stopAfter?: number;
  /** Accept the connection and send nothing. */
  silent?: boolean;
}

export class DccFileSender {
  /** How many connections came. */
  connections = 0;
  /** The acks the receiver sent, as numbers. */
  readonly acks: number[] = [];
  /** Resolves when the receiver closes the connection. */
  readonly finished: Promise<void>;
  private resolveFinished!: () => void;

  private constructor(
    private readonly server: Server,
    readonly port: number,
    readonly data: Uint8Array,
  ) {
    this.finished = new Promise((resolve) => (this.resolveFinished = resolve));
  }

  static async start(data: Uint8Array, plan: SendPlan = {}): Promise<DccFileSender> {
    let sender!: DccFileSender;
    const { server, port } = await listen((socket) => {
      sender.connections++;
      let pending = new Uint8Array(0);
      socket.on("data", (chunk: Buffer) => {
        const all = new Uint8Array(pending.length + chunk.length);
        all.set(pending);
        all.set(chunk, pending.length);
        let at = 0;
        for (; at + 4 <= all.length; at += 4) sender.acks.push(new DataView(all.buffer, at, 4).getUint32(0));
        pending = all.slice(at);
      });
      socket.on("error", () => {});
      socket.on("close", () => sender.resolveFinished());
      if (plan.silent) return;
      const body = plan.stopAfter !== undefined ? data.subarray(0, plan.stopAfter) : data;
      socket.write(body);
      if (plan.extra) socket.write(plan.extra);
      if (plan.stopAfter !== undefined) socket.end();
    });
    sender = new DccFileSender(server, port, data);
    return sender;
  }

  /** The text of the offer, after the \x01, for `file`. `size` defaults to the data's. */
  offer(file: string, size: number = this.data.length): string {
    return offerText({ type: "SEND", file, address: "127.0.0.1", port: this.port, size });
  }

  stop(): void {
    this.server.close();
  }
}

export class DccChatPeer {
  /** The lines the other side sent, without CR LF. */
  readonly lines: string[] = [];
  private socket: Socket | undefined;
  private buffered = "";
  /** Resolves when honk connects. */
  readonly connected: Promise<void>;
  private resolveConnected!: () => void;

  private constructor(
    private readonly server: Server,
    readonly port: number,
  ) {
    this.connected = new Promise((resolve) => (this.resolveConnected = resolve));
  }

  static async start(): Promise<DccChatPeer> {
    let peer!: DccChatPeer;
    const { server, port } = await listen((socket) => {
      peer.socket = socket;
      socket.setEncoding("utf8");
      socket.on("data", (text: string) => {
        peer.buffered += text;
        const parts = peer.buffered.split("\r\n");
        peer.buffered = parts.pop()!;
        peer.lines.push(...parts);
      });
      socket.on("error", () => {});
      peer.resolveConnected();
    });
    peer = new DccChatPeer(server, port);
    return peer;
  }

  /** The text of the offer, after the \x01. */
  offer(): string {
    return offerText({ type: "CHAT", address: "127.0.0.1", port: this.port });
  }

  /** Sends raw text, such as "hi\r\n". */
  send(text: string): void {
    this.socket?.write(text);
  }

  /** Closes the chat from this side. */
  close(): void {
    this.socket?.end();
  }

  stop(): void {
    this.socket?.destroy();
    this.server.close();
  }
}
