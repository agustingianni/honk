/**
 * The connections of DCC: receiving a file, and the timers both sides need. Sending a
 * file (send.ts) uses the same acknowledgements and timers from the other side.
 *
 * DCC SEND: the receiver connects to the sender, and the sender writes the file's
 * bytes. After each chunk, the receiver sends the count of bytes it has so far, as a
 * 32-bit number in network byte order (an "ack"). Old senders wait for each ack before
 * they send more, so honk always sends them. Sizes over 4 GB wrap around in 32 bits,
 * as in every other client.
 *
 *   sender -> 1024 bytes        receiver -> 00 00 04 00
 *   sender -> 176 bytes         receiver -> 00 00 04 b0   (1200: done, honk closes)
 */

import { write } from "node:fs";
import { connect, type Socket } from "node:net";
import { closeQuietly } from "./fileName.ts";

/** How long honk waits for a DCC connection to open. */
export const CONNECT_TIMEOUT_MS = 30_000;
/** How long a transfer may go without a byte before honk gives up on it. */
export const IDLE_TIMEOUT_MS = 60_000;

/** The ack for `received` bytes: the count mod 2^32, as 4 bytes in network byte order. */
export function ackBytes(received: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, received % 2 ** 32);
  return out;
}

/** How long a file you send waits for the other side to connect, or to answer a passive offer. */
export const OFFER_WAIT_MS = 5 * 60_000;

/** Timers for a DCC connection. Tests pass shorter ones. */
export interface DccTimeouts {
  connectMs: number;
  idleMs: number;
  /** How long a file you send waits for a connection or an answer. */
  offerMs: number;
}

/** A wait as a line says it: "5 minutes", or "30 seconds" when shorter than one. */
export function waitText(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`;
}

/**
 * Gives up on an open connection after `idleMs` with no byte: `fail` gets the reason.
 * 0 means no limit. dccConnect and the listener of a file you send use it.
 */
export function watchIdle(socket: Socket, idleMs: number, fail: (reason: string) => void): void {
  socket.setTimeout(idleMs);
  socket.on("timeout", () => fail(`nothing came for ${Math.round(idleMs / 1000)} seconds`));
}

export const DEFAULT_TIMEOUTS: DccTimeouts = { connectMs: CONNECT_TIMEOUT_MS, idleMs: IDLE_TIMEOUT_MS, offerMs: OFFER_WAIT_MS };

/**
 * Opens a TCP connection to `address`:`port`. It fails if it is not open within
 * `connectMs`, and once open, after `idleMs` with no byte from the other side. A
 * failure destroys the socket and calls `fail` once with the reason.
 */
export function dccConnect(
  address: string,
  port: number,
  timeouts: DccTimeouts,
  fail: (reason: string) => void,
): Socket {
  const socket = connect({ host: address, port });
  let failed = false;
  const end = (reason: string) => {
    if (failed) return;
    failed = true;
    clearTimeout(connectTimer);
    socket.destroy();
    fail(reason);
  };
  const connectTimer = setTimeout(
    () => end(`no connection after ${Math.round(timeouts.connectMs / 1000)} seconds`),
    timeouts.connectMs,
  );
  socket.once("connect", () => {
    clearTimeout(connectTimer);
    watchIdle(socket, timeouts.idleMs, end);
  });
  // Also when the caller destroys it before it opened.
  socket.once("close", () => clearTimeout(connectTimer));
  socket.on("error", (err: NodeJS.ErrnoException) => end(err.code ?? err.message));
  return socket;
}

/** How a file transfer ended. */
export type TransferEnd =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface FileReceiveOptions {
  address: string;
  port: number;
  /** The size the offer gave. Bytes past it are never written. */
  size: number;
  /** The open file: the .part of openDownload. */
  fd: number;
  /** Deletes the files of a failed transfer (Download.discard). Called after the fd is closed. */
  discard: () => void;
  timeouts?: DccTimeouts;
  /** Called after each chunk is on disk, with the bytes so far. */
  progress?: (received: number) => void;
  /** Called once, when the transfer ends. A failed one has called `discard`. */
  done: (end: TransferEnd) => void;
}

/**
 * Receives one file over DCC SEND. It writes at most `size` bytes: when they are on
 * disk, the file is complete, and honk closes the connection, even if the sender would
 * send more. A connection that ends first is a failure, and the incomplete file is
 * deleted, so a half file never looks like a whole one.
 */
export class FileReceive {
  private received = 0;
  private finished = false;
  /** A chunk is on its way to the disk. */
  private writing = false;
  /** What finish left to do once the chunk on its way to the disk is written. */
  private afterWrite: (() => void) | undefined;
  /** The sender closed its side. The transfer ends once the chunk being written is on disk. */
  private peerEnded = false;
  private readonly socket: Socket;

  constructor(private readonly o: FileReceiveOptions) {
    this.socket = dccConnect(o.address, o.port, o.timeouts ?? DEFAULT_TIMEOUTS, (reason) => this.finish(reason));
    // An empty file is complete as soon as it is open.
    this.socket.once("connect", () => {
      if (o.size === 0) this.finish();
    });
    this.socket.on("data", (chunk: Buffer) => this.data(chunk));
    // Bytes still on their way to the disk count, so wait for them.
    this.socket.on("end", () => this.peerEnd());
    this.socket.on("close", () => this.peerEnd());
  }

  /** The bytes on disk so far. */
  get bytes(): number {
    return this.received;
  }

  /** The size the offer gave: the transfer ends there. */
  get size(): number {
    return this.o.size;
  }

  /** Stops the transfer and deletes the incomplete file. */
  cancel(reason = "cancelled"): void {
    this.finish(reason);
  }

  /** Chunks that came while another was being written. */
  private readonly queue: Buffer[] = [];

  private data(chunk: Buffer): void {
    if (this.finished) return;
    this.queue.push(chunk);
    // One write at a time, in order: the socket waits for the disk.
    this.socket.pause();
    if (!this.writing) this.writeNext();
  }

  /** Writes the next queued chunk, cut at the offered size, then acks it. */
  private writeNext(): void {
    const chunk = this.queue.shift();
    if (!chunk || this.finished) return;
    const room = this.o.size - this.received;
    const part = chunk.length > room ? chunk.subarray(0, room) : chunk;
    this.writing = true;
    write(this.o.fd, part, 0, part.length, null, (err, written) => {
      this.writing = false;
      if (this.finished) return this.afterWrite?.();
      if (err) return this.finish(`can't write the file: ${err.code ?? err.message}`);
      this.received += written;
      if (written < part.length) return this.finish("can't write the file: the disk took only part of it");
      this.socket.write(ackBytes(this.received));
      this.o.progress?.(this.received);
      if (this.received >= this.o.size) return this.finish();
      if (this.queue.length > 0) return this.writeNext();
      if (this.peerEnded) return this.peerEnd();
      this.socket.resume();
    });
  }

  /** The sender closed the connection: a failure, unless the whole file is on disk. */
  private peerEnd(): void {
    this.peerEnded = true;
    if (this.writing || this.queue.length > 0 || this.finished) return;
    this.finish(`the sender closed the connection after ${this.received} of ${this.o.size} bytes`);
  }

  /** Ends the transfer once: complete with no reason, else failed, and the file deleted. */
  private finish(reason?: string): void {
    if (this.finished) return;
    this.finished = true;
    if (reason === undefined) {
      // Let the last ack go out, then close.
      closeQuietly(this.o.fd);
      this.socket.end();
      setTimeout(() => this.socket.destroy(), 1000).unref?.();
      return this.o.done({ ok: true });
    }
    this.socket.destroy();
    // A write still in the thread pool would land in whatever file reuses the fd
    // number, so the fd closes only after it.
    if (this.writing) this.afterWrite = () => this.discard(reason);
    else this.discard(reason);
  }

  /** Closes and deletes the incomplete file, and says why the transfer failed. */
  private discard(reason: string): void {
    closeQuietly(this.o.fd);
    this.o.discard();
    this.o.done({ ok: false, reason });
  }
}
