/**
 * Sending a file over DCC: the file, the address honk offers, and the connection.
 *
 * Active DCC: honk listens on a port from "ports", offers its address and that port,
 * and the receiver connects:
 *
 *   -> PRIVMSG bob :\x01DCC SEND notes.txt 3232235777 5000 1200\x01
 *   bob connects to port 5000, honk writes 1200 bytes, bob acks them, honk closes
 *
 * Passive (reverse) DCC, for a sender behind NAT, whom nobody can reach: honk offers
 * port 0 and a token, the receiver listens and answers with its address, its port and
 * the same token, and honk connects:
 *
 *   -> PRIVMSG bob :\x01DCC SEND notes.txt 3232235777 0 1200 42\x01
 *   <- PRIVMSG goose :\x01DCC SEND notes.txt 1.2.3.4 6000 1200 42\x01
 *   honk connects to 1.2.3.4:6000 and writes the file
 *
 * Every field of the offer is honk's own: the cleaned name of a file you chose, an
 * address from the config or the socket, a port, a size and a token. Nothing a stranger
 * sent goes into it. A router's IRC helper (Linux nf_conntrack_irc) opens a port for an
 * outgoing "\x01DCC SEND", so text from a stranger there could open one for them
 * (NAT Slipstreaming, CVE-2022-2663).
 */

import { constants, fstatSync, openSync, read } from "node:fs";
import { type AddressInfo, createServer, isIP, type Server, type Socket } from "node:net";
import { homedir } from "node:os";
import { basename } from "node:path";
import type { DccSettings } from "../../types.ts";
import { addressScope, unmapped } from "../../net/addressScope.ts";
import { closeQuietly, safeFileName } from "./fileName.ts";
import { dccConnect, DEFAULT_TIMEOUTS, type DccTimeouts, type TransferEnd, waitText, watchIdle } from "./transfer.ts";
import { command } from "../messageLines.ts";

/** A file open for sending. */
export interface LocalFile {
  fd: number;
  /** In bytes, from fstat when it was opened. honk sends exactly this many. */
  size: number;
  /** The name the offer gives: see offerName. */
  name: string;
}

/**
 * Opens the file at `path` ("~/" is your home folder) to send it. It follows a symlink,
 * as `cat` would: you typed the path yourself. The checks are on the open file (fstat),
 * not on the path, so the file can't be swapped between the check and the read. Throws
 * with the reason, as part of a sentence, for anything but a regular file you may read:
 *
 *   openToSend("~/notes.txt") -> { fd, size: 1200, name: "notes.txt" }
 *   openToSend("~/Downloads") -> throws "it is a folder"
 *   openToSend("/dev/zero")   -> throws "it is not a regular file"
 */
export function openToSend(path: string): LocalFile {
  const full = path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
  let fd: number;
  try {
    // O_NONBLOCK: opening a named pipe (FIFO) would otherwise wait for a writer forever.
    fd = openSync(full, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch (err) {
    throw new Error(openError(err as NodeJS.ErrnoException));
  }
  const st = fstatSync(fd);
  if (!st.isFile()) {
    closeQuietly(fd);
    throw new Error(st.isDirectory() ? "it is a folder" : "it is not a regular file");
  }
  return { fd, size: st.size, name: offerName(full) };
}

/** Why a file can't be opened, as part of a sentence. */
function openError(err: NodeJS.ErrnoException): string {
  switch (err.code) {
    case "ENOENT":
    case "ENOTDIR":
      return "there is no such file";
    case "EACCES":
    case "EPERM":
      return "honk may not read it";
    default:
      return err.code ?? err.message;
  }
}

/**
 * The name an offer gives for the file at `path`: its base name only, cleaned as a
 * received name is (no control, bidi or invisible characters, no path), and without
 * double quotes, which would end the quoted name early. offerText puts a name with a
 * space in quotes.
 *
 *   offerName("/home/goose/my notes.txt") -> "my notes.txt"
 *   offerName("/tmp/a\u202Etxt.exe")      -> "atxt.exe"
 *   offerName('/tmp/say "hi".txt')        -> "say hi.txt"
 */
export function offerName(path: string): string {
  return safeFileName(basename(path).replace(/"/g, ""));
}

/** How a file goes out: active from `address` (listening on `bind`), or passive, and why. */
export type SendRoute =
  | { readonly passive: false; readonly address: string; readonly bind: string | undefined }
  | { readonly passive: true; readonly address: string; readonly why: string }
  | { readonly error: string };

/** The address an offer gives when honk knows none of its own: receivers of passive DCC ignore it. */
const NO_ADDRESS = "0.0.0.0";

/**
 * How honk sends a file, from "publicAddress" and "passive" in "dcc" and `local`, honk's
 * address on the connection to the server (the DCC spec forbids taking it from the
 * server's welcome text):
 *
 *   publicAddress "203.0.113.5"           -> active from 203.0.113.5
 *   no publicAddress, local 198.51.100.7  -> active from 198.51.100.7
 *   no publicAddress, local 192.168.1.5   -> passive ("auto"), or active from it with "never"
 *   no publicAddress, local 2a02:1:2:3::99 -> passive ("auto"): many clients can't do DCC over
 *                                            IPv6, and most home routers drop a connection to it
 *   passive "always"                      -> passive
 *
 * honk listens on `local` only, the interface the server connection uses. With
 * publicAddress, it listens on every address of its family instead when `local` can't
 * be what the router forwards to: of the other family (IPv6 next to IPv4), loopback or
 * link-local (a bouncer or an SSH tunnel on this computer).
 */
export function sendRoute(settings: Pick<DccSettings, "publicAddress" | "passive">, local: string | undefined): SendRoute {
  const own = local && unmapped(local);
  const { publicAddress, passive } = settings;
  if (passive === "always") return { passive: true, address: publicAddress ?? own ?? NO_ADDRESS, why: '"passive" in "dcc" is "always"' };
  if (publicAddress) {
    const reachable = own && isIP(own) === isIP(publicAddress) && !["loopback", "linklocal"].includes(addressScope(own, {}));
    const bind = reachable ? own : isIP(publicAddress) === 6 ? "::" : NO_ADDRESS;
    return { passive: false, address: publicAddress, bind };
  }
  if (!own) {
    return passive === "never"
      ? { error: 'honk does not know your IP address.\nAdd your public IP address to "dcc" in your config:' + command('"publicAddress": "<your IP address>"') }
      : { passive: true, address: NO_ADDRESS, why: "honk does not know your IP address" };
  }
  // The range alone: own is an address of this computer, which addressScope calls loopback.
  if (passive === "never" || (addressScope(own, {}) === "public" && isIP(own) === 4)) return { passive: false, address: own, bind: own };
  const why = addressScope(own, {}) === "public" ? `your address ${own} is IPv6, which many clients and routers do not take for DCC` : `your address ${own} is private`;
  return { passive: true, address: own, why };
}


/**
 * Listens on the first free port from `ports` on `host`, and gives the server and its
 * port. Throws with the reason when none is free.
 */
export async function listenOnPort(host: string | undefined, [first, last]: readonly [number, number]): Promise<{ server: Server; port: number }> {
  for (let port = first; port <= last; port++) {
    const server = createServer({ pauseOnConnect: true });
    const error = await new Promise<NodeJS.ErrnoException | undefined>((resolve) => {
      server.once("error", resolve);
      server.listen({ port, host, exclusive: true }, () => resolve(undefined));
    });
    // Port 0 (tests only: the config allows 1024 and up) is a free port the system picks.
    if (!error) return { server, port: (server.address() as AddressInfo).port };
    server.close();
    if (error.code !== "EADDRINUSE") throw new Error(`can't listen on ${host ?? "any address"} port ${port}: ${error.code ?? error.message}`);
  }
  throw new Error(`no port from ${first} to ${last} is free ("ports" in "dcc")`);
}

/** How many bytes honk reads from the file at once. */
const CHUNK = 64 * 1024;

export interface FileSendOptions {
  file: LocalFile;
  /** True: wait for an answer and connect (passive DCC). False: wait for a connection to listen(). */
  passive: boolean;
  timeouts?: DccTimeouts;
  /** The connection is open: `peer` is the other side's address. */
  connected?: (peer: string) => void;
  /** The other side acked `acked` bytes. */
  progress?: (acked: number) => void;
  /** Called once, when the transfer ends. */
  done: (end: TransferEnd) => void;
  /** Milliseconds, for the speed. Date.now by default. */
  now?: () => number;
}

/**
 * Sends one file over DCC SEND. It waits up to `offerMs` (5 minutes) for a connection
 * (active) or an answer (passive), then writes the file's `size` bytes, as fast as the
 * connection takes them, and ends when the receiver has acked them all. The receiver
 * acks the count of bytes it has, mod 2^32 (transfer.ts), so a file over 4 GB works.
 */
export class FileSend {
  private socket: Socket | undefined;
  private server: Server | undefined;
  private finished = false;
  private sent = 0;
  private acked = 0;
  private startedAt = 0;
  /** A read is on its way: the fd closes only after it. */
  private reading = false;
  private afterRead: (() => void) | undefined;
  /** Bytes of an ack that came split across chunks. */
  private pending: Buffer = Buffer.alloc(0);
  private readonly waitTimer: ReturnType<typeof setTimeout>;
  private readonly timeouts: DccTimeouts;
  private readonly now: () => number;

  constructor(private readonly o: FileSendOptions) {
    this.timeouts = o.timeouts ?? DEFAULT_TIMEOUTS;
    this.now = o.now ?? Date.now;
    const wait = waitText(this.timeouts.offerMs);
    this.waitTimer = setTimeout(
      () => this.finish(o.passive ? `no answer came in ${wait}` : `nobody connected in ${wait}`),
      this.timeouts.offerMs,
    );
  }

  /** The size of the file. */
  get size(): number {
    return this.o.file.size;
  }

  /** The bytes the receiver acked. */
  get bytes(): number {
    return this.acked;
  }

  /** True once the connection is open. */
  get started(): boolean {
    return this.startedAt !== 0;
  }

  /** Bytes per second since the connection opened. */
  get rate(): number {
    const seconds = (this.now() - this.startedAt) / 1000;
    return this.started && seconds > 0 ? this.acked / seconds : 0;
  }

  /**
   * Active DCC: the first connection to `server` gets the file, and `server` closes
   * then, so a second one is never accepted. A connection that comes in the same moment
   * is cut.
   */
  listen(server: Server): void {
    this.server = server;
    if (this.finished) return void server.close();
    server.on("connection", (socket: Socket) => {
      if (this.socket || this.finished) return void socket.destroy();
      server.close();
      socket.on("error", (err: NodeJS.ErrnoException) => this.failed(err.code ?? err.message));
      watchIdle(socket, this.timeouts.idleMs, (reason) => this.finish(reason));
      socket.resume();
      this.start(socket, socket.remoteAddress ?? "");
    });
  }

  /** Passive DCC: connects to the address and port of the receiver's answer. */
  connect(address: string, port: number): void {
    if (this.finished || this.socket) return;
    // From here dccConnect's own timer decides how long the connect may take.
    clearTimeout(this.waitTimer);
    const socket = dccConnect(address, port, this.timeouts, (reason) => this.failed(reason));
    this.socket = socket;
    socket.once("connect", () => this.start(socket, address));
  }

  /** Stops the transfer, or the wait for it. */
  cancel(reason = "cancelled"): void {
    this.finish(reason);
  }

  private start(socket: Socket, peer: string): void {
    if (this.finished) return void socket.destroy();
    clearTimeout(this.waitTimer);
    this.socket = socket;
    this.startedAt = this.now();
    socket.on("data", (chunk: Buffer) => this.ack(chunk));
    socket.on("close", () => this.failed("closed"));
    this.o.connected?.(peer);
    if (this.size === 0) return this.finish();
    this.pump();
  }

  /**
   * The connection broke: when the other side closed it, say how far it got. A
   * receiver that sends no acks has all the bytes then, but honk can't know it.
   */
  private failed(reason: string): void {
    if (!this.started || !["closed", "EPIPE", "ECONNRESET"].includes(reason)) return this.finish(reason);
    this.finish(
      this.sent === this.size
        ? `the other side closed the connection after honk sent all ${this.size} bytes, but it confirmed only ${this.acked}`
        : `the other side closed the connection after ${this.acked} of ${this.size} bytes`,
    );
  }

  /** Reads the next chunk of the file and writes it, until `size` bytes went out. */
  private pump(): void {
    if (this.finished || this.reading || this.sent >= this.size) return;
    const length = Math.min(CHUNK, this.size - this.sent);
    const chunk = Buffer.allocUnsafe(length);
    this.reading = true;
    read(this.o.file.fd, chunk, 0, length, this.sent, (err, n) => {
      this.reading = false;
      if (this.finished) return this.afterRead?.();
      if (err) return this.finish(`can't read the file: ${err.code ?? err.message}`);
      if (n === 0) return this.finish("the file got shorter after honk offered it");
      this.sent += n;
      // The socket's own buffer is the window: read on once it has room.
      if (this.socket!.write(chunk.subarray(0, n))) this.pump();
      else this.socket!.once("drain", () => this.pump());
    });
  }

  /** Acks from the receiver: 4 bytes each, the count it has mod 2^32. Only the last counts. */
  private ack(chunk: Buffer): void {
    if (this.finished) return;
    const all = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const whole = all.length - (all.length % 4);
    this.pending = all.subarray(whole);
    if (whole === 0) return;
    const value = all.readUInt32BE(whole - 4);
    // The count it stands for: the largest one up to what honk sent that matches it mod 2^32.
    const acked = this.sent - ((((this.sent - value) % 2 ** 32) + 2 ** 32) % 2 ** 32);
    if (acked <= this.acked) return;
    this.acked = acked;
    this.o.progress?.(acked);
    if (acked >= this.size) this.finish();
  }

  /** Ends the transfer once: complete with no reason, else failed. */
  private finish(reason?: string): void {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.waitTimer);
    this.server?.close();
    if (reason === undefined && this.socket) {
      this.socket.end();
      const socket = this.socket;
      setTimeout(() => socket.destroy(), 1000).unref?.();
    } else {
      this.socket?.destroy();
    }
    const fd = this.o.file.fd;
    if (this.reading) this.afterRead = () => closeQuietly(fd);
    else closeQuietly(fd);
    this.o.done(reason === undefined ? { ok: true } : { ok: false, reason });
  }
}
