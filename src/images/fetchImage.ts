/**
 * Downloads one image for a preview, with every limit checked by honk itself. A link
 * in a message comes from anyone in the channel, so the request is treated as hostile
 * from the URL to the last byte:
 *
 * - Only http and https, without a user name or password in the URL.
 * - Only public addresses (see address.ts). The check runs on the address the socket
 *   connects to: honk resolves the name once, checks every address it got, and connects
 *   to a checked address itself. So a DNS answer that changes between a check and the
 *   connection (DNS rebinding) changes nothing.
 * - With the server's `proxy` (#512), every connection goes through it, as the IRC link
 *   does (transport.ts connectSocket). With socks5://, honk still resolves and checks
 *   the name, and gives the proxy the address. With socks5h://, the proxy looks the name
 *   up, so honk never sees the address: it checks an address in the URL, refuses local
 *   names such as "localhost" or "router.lan" (see localName), and leaves the rest to
 *   the proxy. Tor refuses private addresses itself; an ssh -D proxy does not.
 * - honk speaks HTTP/1.1 itself on that socket: Bun's fetch() takes no SOCKS proxy, and
 *   its node:http ignores a socket made elsewhere (checked on Bun 1.4.5). Bun tracks SOCKS
 *   support in https://github.com/oven-sh/bun/issues/16812. Once fetch() takes socks5h://,
 *   that path could use it; with socks5:// or no proxy, honk must still connect to the
 *   address it checked, which fetch() can't be told to do.
 * - At most MAX_REDIRECTS redirects, each one checked as a new URL. A redirect from
 *   https to http is refused, since it would send the request in plain text.
 * - One time limit for the whole download, redirects included: 10 s, or 30 s through a proxy.
 * - A byte cap counted while reading, so a server that sends no Content-Length, or a
 *   wrong one, still stops at the cap.
 * - "Accept-Encoding: identity", and a compressed answer is refused: a few kilobytes of
 *   gzip can grow to gigabytes.
 * - The declared type must be PNG, JPEG, GIF or WebP, and so must the real type that the
 *   first bytes show, and the two must match. SVG is never accepted.
 * - The pixel size from the header must be within MAX_IMAGE_SIDE and MAX_IMAGE_PIXELS,
 *   checked before any decoder sees the bytes.
 * - No cookies, no Referer, and a generic User-Agent, so the image host learns as little
 *   as it can: it still learns your IP address (or the proxy's) and when you looked.
 *
 * Every failure is a PreviewError with a plain sentence to show.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP, type Socket } from "node:net";
import { PROXY_CERT_REJECTED } from "../irc/protocol/certErrors.ts";
import { isOnion, MadeUpUserRefused, PROXY_ERROR } from "../irc/protocol/socks5.ts";
import { connectSocket, errorCode, isReset, type Target, unlessAborted } from "../irc/protocol/transport.ts";
import { bareHost } from "../net/ip.ts";
import { withoutControls } from "../safeText.ts";
import { isPublicAddress } from "./address.ts";
import { FORMAT_NAMES, type ImageFormat, type ImageHeader, sizeProblem, sniffImage } from "./sniff.ts";

/** The most bytes honk downloads for one image: 10 MB, as Halloy, kokoIRC and Synapse use. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** The time limit for one image, redirects included. */
const FETCH_TIMEOUT_MS = 10_000;
/** The time limit for one image through a proxy: Tor may take longer than 10 s to build its first circuit. */
const PROXY_FETCH_TIMEOUT_MS = 30_000;
/** The most redirects honk follows for one image. */
const MAX_REDIRECTS = 3;

/** A failed preview, from the download or the decoder, with a plain sentence for the user. */
export class PreviewError extends Error {
  override name = "PreviewError";
}

export interface FetchImageOptions {
  /** Stops the download, such as when you close the preview. */
  signal?: AbortSignal;
  maxBytes?: number;
  /** The limit for the whole download. FETCH_TIMEOUT_MS, or PROXY_FETCH_TIMEOUT_MS through a proxy, when left out. */
  timeoutMs?: number;
  maxRedirects?: number;
  /** The addresses of a host name. The system resolver when left out. For tests. */
  resolve?: (host: string) => Promise<string[]>;
  /** Whether honk may connect to an address. isPublicAddress when left out. For tests. */
  isAllowed?: (address: string) => boolean;
  /** Extra certificate authorities for https. For tests. */
  ca?: string;
  /** The proxy of the server the link came from (see previewRoute.ts). Every connection goes through it. */
  proxy?: PreviewProxy;
}

/** A proxy as the IRC link takes it (transport.ts Target), so previews take every kind it does. */
export type PreviewProxy = NonNullable<Target["proxy"]>;

export interface FetchedImage {
  bytes: Uint8Array;
  header: ImageHeader;
  /** The URL the image came from, after redirects. */
  url: string;
}

/** The media types honk accepts, and the format each one must really be. */
// A Map, not an object: a type such as "constructor" must find nothing.
const DECLARED_TYPES: ReadonlyMap<string, ImageFormat> = new Map([
  ["image/png", "png"],
  ["image/apng", "png"],
  ["image/jpeg", "jpeg"],
  ["image/jpg", "jpeg"],
  ["image/pjpeg", "jpeg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
]);

const REQUEST_HEADERS = {
  // Generic: no honk version for the image host to log.
  "User-Agent": "Mozilla/5.0",
  Accept: "image/png,image/jpeg,image/gif,image/webp",
  "Accept-Encoding": "identity",
  Connection: "close",
};

/** Text from a URL or the network, safe to show and short. */
function shown(text: string, max = 80): string {
  const clean = withoutControls(text);
  return clean.length > max ? `${clean.slice(0, max - 3)}...` : clean;
}

/** The host of a URL, safe to show (see shown): "img.example.com", or "::1" for an IPv6 address. */
const hostOf = (url: URL) => shown(bareHost(url));

/**
 * The URL to fetch, checked: http or https, no user name or password. The same rules as
 * safeLinkUrl (openUrl.ts), with a sentence for each refusal.
 */
function checkImageUrl(text: string): URL {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new PreviewError(`"${shown(text)}" is not a link.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PreviewError(`honk loads images only from http and https links, not ${shown(url.protocol)} links.`);
  }
  if (url.username || url.password) {
    throw new PreviewError("honk does not load images from a link with a user name or password in it.");
  }
  return url;
}

function refused(url: URL, address: string): PreviewError {
  const host = hostOf(url);
  const where = host === address ? shown(address) : `${host}: it is at ${shown(address)}`;
  return new PreviewError(`honk does not load images from ${where}, a private, local or reserved address.`);
}

async function systemResolve(host: string): Promise<string[]> {
  const found = await dnsLookup(host, { all: true, verbatim: true });
  return found.map((a) => a.address);
}

/**
 * Whether a host name only means something inside a network, so a socks5h proxy would
 * look it up in its own: one label ("router"), or a special-use name of RFC 6761 and
 * later ("localhost", "printer.local", "nas.home.arpa", "db.internal", "box.lan").
 *
 *   localName("localhost") -> true
 *   localName("i.imgur.com") -> false
 */
export function localName(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return !name.includes(".") || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/.test(name);
}

/** The largest header block honk reads. */
const MAX_HEAD_BYTES = 64 * 1024;
/** The longest line of chunk size honk reads: hex digits and extensions. */
const MAX_CHUNK_LINE = 1024;

/** The port of a URL, with the scheme's default when it names none. */
const portOf = (url: URL) => Number(url.port) || (url.protocol === "https:" ? 443 : 80);

/**
 * A socket to the host of `url`, past TLS for https: straight, or through `proxy`. A name
 * is resolved and every address checked first, except through socks5h (see the top).
 */
async function open(
  url: URL,
  { resolve, isAllowed, ca, proxy }: { resolve: (host: string) => Promise<string[]>; isAllowed: (address: string) => boolean; ca?: string; proxy?: PreviewProxy },
  signal: AbortSignal,
): Promise<Socket> {
  const host = bareHost(url);
  let addresses = [host];
  if (isIP(host)) {
    if (!isAllowed(host)) throw refused(url, host);
  } else if (isOnion(host) && proxy?.resolve !== "proxy") {
    // A lookup would send the onion's name to your DNS server, and find nothing.
    throw new PreviewError(`honk loads an image from an onion such as ${hostOf(url)} only through a socks5h:// proxy.`);
  } else if (proxy?.resolve === "proxy") {
    if (localName(host)) throw new PreviewError(`honk does not load images from ${hostOf(url)}, a local name.`);
  } else {
    addresses = await unlessAborted(resolve(host), signal).catch((err: unknown) => {
      throw signal.aborted || err instanceof PreviewError ? err : new PreviewError(`honk could not find ${hostOf(url)}.`);
    });
    if (addresses.length === 0) throw new PreviewError(`${hostOf(url)} has no address.`);
    const bad = addresses.find((a) => !isAllowed(a));
    if (bad !== undefined) throw refused(url, bad);
  }
  const https = url.protocol === "https:";
  const connect = (address: string) =>
    connectSocket(
      { host: address, port: portOf(url), tls: https, proxy, ...(address !== host ? { servername: host } : {}) },
      signal,
      https ? (ca ? { ca } : {}) : undefined,
    );
  // Straight, each checked address in turn, as on a network with broken IPv6. Through a
  // proxy, one attempt: a proxy that fails would fail again for the next address.
  if (proxy) return connect(addresses[0]!);
  for (let i = 0; ; i++) {
    try {
      return await connect(addresses[i]!);
    } catch (err) {
      if (signal.aborted || i === addresses.length - 1) throw err;
    }
  }
}

/** The request honk sends: a GET with REQUEST_HEADERS, and nothing about you. */
function request(url: URL): string {
  const head = Object.entries(REQUEST_HEADERS).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  return `GET ${url.pathname}${url.search} HTTP/1.1\r\nHost: ${url.host}\r\n${head}\r\n`;
}

type Answer = { kind: "redirect"; location: string } | { kind: "image"; bytes: Uint8Array; format: ImageFormat };

/** The status and the headers of an answer, names in lowercase. A header sent twice keeps both values, joined by ", ". */
interface Head {
  status: number;
  headers: Map<string, string>;
}

function parseHead(text: string, url: URL): Head {
  const [statusLine = "", ...lines] = text.split("\r\n");
  const match = /^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(statusLine);
  if (!match) throw new PreviewError(`${hostOf(url)} did not answer with HTTP.`);
  const headers = new Map<string, string>();
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    const before = headers.get(name);
    headers.set(name, before === undefined ? value : `${before}, ${value}`);
  }
  return { status: Number(match[1]), headers };
}

/** An interim answer, which a real one follows. 101 (Switching Protocols) is final, and refused as a status. */
const isInterim = (status: number) => status >= 100 && status < 200 && status !== 101;

/**
 * The body of an answer as it arrives: `length` bytes, chunks (Transfer-Encoding:
 * chunked), or everything until the server closes. The cap counts the body's own bytes.
 */
class Body {
  private readonly parts: Buffer[] = [];
  private total = 0;
  /** Bytes of a chunk size line not yet complete. */
  private pending: Buffer = Buffer.alloc(0);
  /** Chunked: bytes left in this chunk, or "size" for a size line next, or "crlf" for the CRLF after a chunk. */
  private chunk: number | "size" | "crlf" = "size";
  complete = false;

  constructor(
    private readonly mode: { kind: "length"; length: number } | { kind: "chunked" } | { kind: "close" },
    private readonly maxBytes: number,
    private readonly url: URL,
  ) {
    if (mode.kind === "length" && mode.length === 0) this.complete = true;
  }

  /** The body has no length: the server closing the connection ends it. */
  get endsWithClose(): boolean {
    return this.mode.kind === "close";
  }

  get bytes(): Uint8Array {
    // A Buffer is a Uint8Array already: no second copy.
    return Buffer.concat(this.parts, this.total);
  }

  private keep(data: Buffer): void {
    this.total += data.length;
    if (this.total > this.maxBytes) throw tooLarge(this.maxBytes);
    this.parts.push(data);
  }

  push(data: Buffer): void {
    if (this.complete) return;
    if (this.mode.kind === "close") return this.keep(data);
    if (this.mode.kind === "length") {
      const wanted = this.mode.length - this.total;
      this.keep(data.subarray(0, wanted));
      this.complete = this.total === this.mode.length;
      return;
    }
    let rest = data;
    while (rest.length > 0 && !this.complete) {
      if (typeof this.chunk === "number") {
        const take = rest.subarray(0, this.chunk);
        this.keep(take);
        this.chunk -= take.length;
        rest = rest.subarray(take.length);
        if (this.chunk === 0) this.chunk = "crlf";
        continue;
      }
      // Copied only while a size line is split between reads: a copy of the whole rest at
      // each chunk would make many tiny chunks quadratic.
      this.pending = this.pending.length > 0 ? Buffer.concat([this.pending, rest]) : rest;
      rest = Buffer.alloc(0);
      if (this.chunk === "crlf") {
        if (this.pending.length < 2) return;
        if (this.pending[0] !== 13 || this.pending[1] !== 10) throw this.broken();
        rest = this.pending.subarray(2);
        this.pending = Buffer.alloc(0);
        this.chunk = "size";
        continue;
      }
      const end = this.pending.indexOf("\r\n");
      if (end < 0) {
        if (this.pending.length > MAX_CHUNK_LINE) throw this.broken();
        return;
      }
      const size = /^([0-9a-f]+)[ \t]*(;.*)?$/i.exec(this.pending.subarray(0, end).toString("latin1"));
      if (!size || size[1]!.length > 8) throw this.broken();
      rest = this.pending.subarray(end + 2);
      this.pending = Buffer.alloc(0);
      const length = parseInt(size[1]!, 16);
      // Trailers after the last chunk are never read: the connection closes.
      if (length === 0) this.complete = true;
      else this.chunk = length;
    }
  }

  /** The server closed the connection: fine for "close", early for the others. */
  end(): void {
    if (this.mode.kind === "close") this.complete = true;
    if (!this.complete) throw new PreviewError(`${hostOf(this.url)} stopped sending the image before its end.`);
  }

  private broken(): PreviewError {
    return new PreviewError(`${hostOf(this.url)} sent the image in broken chunks.`);
  }
}

/**
 * The checks on the head of an answer, which can stop it before the body: a redirect,
 * an error status, compression, a type that is no image, a size over the cap.
 */
function checkHead({ status, headers }: Head, url: URL, maxBytes: number): Answer | { kind: "body"; format: ImageFormat; body: Body } {
  if ([301, 302, 303, 307, 308].includes(status)) {
    const location = headers.get("location");
    if (!location) throw new PreviewError(`${hostOf(url)} sent a redirect without a target.`);
    return { kind: "redirect", location };
  }
  if (status !== 200) throw new PreviewError(`${hostOf(url)} answered with HTTP status ${status}.`);
  const encoding = (headers.get("content-encoding") ?? "identity").trim().toLowerCase();
  const transfer = (headers.get("transfer-encoding") ?? "").trim().toLowerCase();
  // "gzip, chunked" is compressed too.
  if (encoding !== "identity" || (transfer !== "" && transfer !== "chunked")) {
    const what = encoding !== "identity" ? encoding : transfer;
    throw new PreviewError(`${hostOf(url)} sent the image compressed (${shown(what, 20)}), which honk does not accept.`);
  }
  const type = (headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const format = DECLARED_TYPES.get(type);
  if (!format) {
    const what = type ? `a file of type ${shown(type, 40)}` : "a file without a type";
    throw new PreviewError(`The link is ${what}, not a PNG, JPEG, GIF or WebP image.`);
  }
  if (transfer === "chunked") return { kind: "body", format, body: new Body({ kind: "chunked" }, maxBytes, url) };
  const declared = headers.get("content-length");
  if (declared !== undefined && /^\d+$/.test(declared)) {
    const length = Number(declared);
    if (length > maxBytes) throw tooLarge(maxBytes);
    return { kind: "body", format, body: new Body({ kind: "length", length }, maxBytes, url) };
  }
  return { kind: "body", format, body: new Body({ kind: "close" }, maxBytes, url) };
}

/**
 * One request on `sock` and its answer: a redirect to follow, or the checked bytes of an
 * image. The socket is closed when it settles, so a redirect's body, which could be
 * endless, is never read. Aborting `signal` rejects with its reason.
 */
function exchange(sock: Socket, url: URL, maxBytes: number, signal: AbortSignal): Promise<Answer> {
  return new Promise<Answer>((done, fail) => {
    let head = Buffer.alloc(0);
    let reading: { format: ImageFormat; body: Body } | undefined;

    const settle = (result: Answer | Error) => {
      sock.off("data", onData);
      sock.off("end", onEnd);
      sock.off("close", onEnd);
      sock.off("error", onError);
      signal.removeEventListener("abort", onAbort);
      sock.destroy();
      if (result instanceof Error) fail(result);
      else done(result);
    };
    const finishIfComplete = () => {
      if (reading?.body.complete) settle({ kind: "image", bytes: reading.body.bytes, format: reading.format });
    };

    const onData = (data: Buffer) => {
      try {
        if (reading) {
          reading.body.push(data);
          return finishIfComplete();
        }
        head = Buffer.concat([head, data]);
        for (;;) {
          const end = head.indexOf("\r\n\r\n");
          if (end < 0) {
            if (head.length > MAX_HEAD_BYTES) throw new PreviewError(`${hostOf(url)} sent headers longer than ${MAX_HEAD_BYTES / 1024} KB.`);
            return;
          }
          const parsed = parseHead(head.subarray(0, end).toString("latin1"), url);
          head = head.subarray(end + 4);
          // An interim answer, such as "103 Early Hints", comes before the real one: skip it.
          if (isInterim(parsed.status)) continue;
          const next = checkHead(parsed, url, maxBytes);
          if (next.kind !== "body") return settle(next);
          reading = next;
          reading.body.push(head);
          return finishIfComplete();
        }
      } catch (err) {
        settle(err as Error);
      }
    };
    const onEnd = () => {
      try {
        if (!reading) throw new PreviewError(`${hostOf(url)} closed the connection without an answer.`);
        reading.body.end();
        finishIfComplete();
      } catch (err) {
        settle(err as Error);
      }
    };
    // A body that ends with the connection may end in a reset too: the bytes that came are the body.
    const onError = (err: Error) => {
      if (reading?.body.endsWithClose && isReset(err)) onEnd();
      else settle(err);
    };
    const onAbort = () => settle(signal.reason as Error);

    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    sock.on("data", onData);
    sock.once("end", onEnd);
    sock.once("close", onEnd);
    sock.once("error", onError);
    // Paused by socks5Connect, so no byte is lost before "data" is listened to.
    sock.resume();
    sock.write(request(url));
  });
}

function tooLarge(maxBytes: number): PreviewError {
  return new PreviewError(`The image is larger than ${Math.round(maxBytes / 1024 / 1024)} MB, so honk stopped loading it.`);
}

/**
 * Downloads the image at `text` and checks it, or throws an PreviewError. The bytes
 * are not decoded here: see decodeImage.
 *
 *   await fetchImage("https://i.example.com/cat.png")
 *     -> { bytes, header: { format: "png", width: 640, height: 480 }, url: "https://i.example.com/cat.png" }
 *   await fetchImage("https://i.example.com/cat.png", { proxy: socksProxy("socks5h://127.0.0.1:9050", "libera-images") })
 *     -> the same, through Tor, which looks up i.example.com itself
 */
export async function fetchImage(text: string, options: FetchImageOptions = {}): Promise<FetchedImage> {
  const {
    signal,
    maxBytes = MAX_IMAGE_BYTES,
    timeoutMs = options.proxy ? PROXY_FETCH_TIMEOUT_MS : FETCH_TIMEOUT_MS,
    maxRedirects = MAX_REDIRECTS,
    resolve = systemResolve,
    isAllowed = isPublicAddress,
    ca,
  } = options;
  let proxy = options.proxy;

  // One signal for the whole download: a timeout, or a cancel from the caller.
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(new PreviewError(`The image did not load within ${timeoutMs / 1000} seconds.`)), timeoutMs);
  const onAbort = () => stop.abort(new PreviewError("Loading the image was cancelled."));
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort);

  try {
    let url = checkImageUrl(text);
    for (let redirects = 0; ; redirects++) {
      const connect = () => open(url, { resolve, isAllowed, ca, proxy }, stop.signal);
      let answer: Answer;
      try {
        const sock = await connect().catch((err: unknown) => {
          // The proxy refused the user name honk made up: ask again with no login, as Session does.
          if (!(err instanceof MadeUpUserRefused) || !proxy) throw err;
          proxy = { ...proxy, madeUpUser: undefined };
          return connect();
        });
        answer = await exchange(sock, url, maxBytes, stop.signal);
      } catch (err) {
        if (stop.signal.aborted) throw stop.signal.reason;
        if (err instanceof PreviewError) throw err;
        // The IRC link says what to do; a preview only says why it stopped (#541).
        if (errorCode(err) === PROXY_CERT_REJECTED) throw new PreviewError("The image did not load: the proxy's certificate was rejected.");
        // A proxy error is honk's own sentence, such as "nothing listens on the proxy 127.0.0.1:9050": shown whole.
        const viaProxy = errorCode(err) === PROXY_ERROR;
        const message = shown(String((err as Error)?.message ?? err), viaProxy ? 200 : 80);
        throw new PreviewError(`honk could not load the image from ${hostOf(url)}${viaProxy ? " through the proxy" : ""}: ${message}`);
      }

      if (answer.kind === "redirect") {
        if (redirects >= maxRedirects) {
          throw new PreviewError(`The link redirects more than ${maxRedirects} times, so honk stopped following it.`);
        }
        let next: URL;
        try {
          next = checkImageUrl(new URL(answer.location, url).href);
        } catch (err) {
          throw err instanceof PreviewError ? err : new PreviewError(`${hostOf(url)} sent a redirect honk cannot follow.`);
        }
        if (url.protocol === "https:" && next.protocol === "http:") {
          throw new PreviewError(`${hostOf(url)} redirects from https to plain http, which honk does not follow.`);
        }
        url = next;
        continue;
      }

      const header = sniffImage(answer.bytes);
      if (!header) throw new PreviewError("The file is not a PNG, JPEG, GIF or WebP image, though the server says it is.");
      if (header.format !== answer.format) {
        throw new PreviewError(
          `The server says the file is a ${FORMAT_NAMES[answer.format]} image, but it is a ${FORMAT_NAMES[header.format]} image.`,
        );
      }
      const problem = sizeProblem(header);
      if (problem) throw new PreviewError(problem);
      return { bytes: answer.bytes, header, url: url.href };
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
