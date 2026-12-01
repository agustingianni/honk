/**
 * Downloads one image for a preview, with every limit checked by honk itself. A link
 * in a message comes from anyone in the channel, so the request is treated as hostile
 * from the URL to the last byte:
 *
 * - Only http and https, without a user name or password in the URL.
 * - Only public addresses (see address.ts). The check runs on the address the socket
 *   connects to: honk resolves the name once, checks every address it got, and hands
 *   only those to the connection through node:http's `lookup`. So a DNS answer that
 *   changes between a check and the connection (DNS rebinding) changes nothing. The
 *   address of the connected socket is checked once more.
 * - At most MAX_REDIRECTS redirects, each one checked as a new URL. A redirect from
 *   https to http is refused, since it would send the request in plain text.
 * - One time limit for the whole download, redirects included.
 * - A byte cap counted while reading, so a server that sends no Content-Length, or a
 *   wrong one, still stops at the cap.
 * - "Accept-Encoding: identity", and a compressed answer is refused: a few kilobytes of
 *   gzip can grow to gigabytes.
 * - The declared type must be PNG, JPEG, GIF or WebP, and so must the real type that the
 *   first bytes show, and the two must match. SVG is never accepted.
 * - The pixel size from the header must be within MAX_IMAGE_SIDE and MAX_IMAGE_PIXELS,
 *   checked before any decoder sees the bytes.
 * - No cookies, no Referer, and a generic User-Agent, so the image host learns as little
 *   as it can: it still learns your IP address and when you looked.
 *
 * Every failure is a PreviewError with a plain sentence to show.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { withoutControls } from "../safeText.ts";
import { isPublicAddress } from "./address.ts";
import { FORMAT_NAMES, type ImageFormat, type ImageHeader, sizeProblem, sniffImage } from "./sniff.ts";

/** The most bytes honk downloads for one image: 10 MB, as Halloy, kokoIRC and Synapse use. */
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** The time limit for one image, redirects included. */
const FETCH_TIMEOUT_MS = 10_000;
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
  timeoutMs?: number;
  maxRedirects?: number;
  /** The addresses of a host name. The system resolver when left out. For tests. */
  resolve?: (host: string) => Promise<string[]>;
  /** Whether honk may connect to an address. isPublicAddress when left out. For tests. */
  isAllowed?: (address: string) => boolean;
  /** Extra certificate authorities for https. For tests. */
  ca?: string;
}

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

/** "img.example.com", or "::1" for an IPv6 address: the host without the brackets of a URL. */
const bareHost = (url: URL) => url.hostname.replace(/^\[(.*)\]$/, "$1");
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

type Answer = { kind: "redirect"; location: string } | { kind: "image"; bytes: Uint8Array; format: ImageFormat };

interface Exchange {
  url: URL;
  maxBytes: number;
  resolve: (host: string) => Promise<string[]>;
  isAllowed: (address: string) => boolean;
  ca?: string;
  /** Set to the request in flight, so a timeout or an abort can stop it. */
  onRequest: (req: http.ClientRequest) => void;
}

/** One request and its answer: a redirect to follow, or the checked bytes of an image. */
function exchange({ url, maxBytes, resolve, isAllowed, ca, onRequest }: Exchange): Promise<Answer> {
  return new Promise<Answer>((done, fail) => {
    // The reason a request stopped, kept here: node:http may wrap an error from `lookup`.
    let reason: Error | undefined;
    const stop = (req: http.ClientRequest, error: Error) => {
      reason ??= error;
      req.destroy(error);
    };

    // node:http calls this instead of the system resolver, and connects only to the
    // addresses it gives back. A host name is resolved once, here, and checked here.
    const lookup = (hostname: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
      resolve(hostname).then(
        (addresses) => {
          if (addresses.length === 0) throw new PreviewError(`${hostOf(url)} has no address.`);
          const bad = addresses.find((a) => !isAllowed(a));
          if (bad !== undefined) throw refused(url, bad);
          const all = addresses.map((address) => ({ address, family: isIP(address) === 6 ? 6 : 4 }));
          if (options?.all) callback(null, all);
          else callback(null, all[0]!.address, all[0]!.family);
        },
        (err: unknown) => {
          throw err instanceof PreviewError ? err : new PreviewError(`honk could not find ${hostOf(url)}.`);
        },
      ).catch((err: Error) => {
        reason ??= err;
        callback(err);
      });
    };

    const client = url.protocol === "https:" ? https : http;
    const req = client.request(
      url,
      { method: "GET", headers: REQUEST_HEADERS, agent: false, lookup: lookup as never, ...(ca && { ca }) },
      (res) => {
        // The address the socket really reached, checked once more.
        const remote = res.socket?.remoteAddress;
        if (remote && !isAllowed(remote)) return stop(req, refused(url, remote));

        const status = res.statusCode ?? 0;
        if ([301, 302, 303, 307, 308].includes(status)) {
          const location = res.headers.location;
          if (!location) return stop(req, new PreviewError(`${hostOf(url)} sent a redirect without a target.`));
          done({ kind: "redirect", location });
          // Hang up: the body of a redirect is never read, and it could be endless.
          req.destroy();
          return;
        }
        if (status !== 200) {
          return stop(req, new PreviewError(`${hostOf(url)} answered with HTTP status ${status}.`));
        }

        const encoding = (res.headers["content-encoding"] ?? "identity").trim().toLowerCase();
        if (encoding !== "identity") {
          return stop(req, new PreviewError(`${hostOf(url)} sent the image compressed (${shown(encoding, 20)}), which honk does not accept.`));
        }
        const type = (res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
        const format = DECLARED_TYPES.get(type);
        if (!format) {
          const what = type ? `a file of type ${shown(type, 40)}` : "a file without a type";
          return stop(req, new PreviewError(`The link is ${what}, not a PNG, JPEG, GIF or WebP image.`));
        }
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > maxBytes) {
          return stop(req, tooLarge(maxBytes));
        }

        // The cap counts what arrives, whatever Content-Length said.
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) return stop(req, tooLarge(maxBytes));
          chunks.push(chunk);
        });
        res.on("end", () => {
          if (reason) return;
          // Content-Length promised more than came: the server hung up early.
          if (Number.isFinite(declared) && total < declared) {
            return fail(new PreviewError(`${hostOf(url)} stopped sending the image before its end.`));
          }
          // A Buffer is a Uint8Array already: no second copy.
          done({ kind: "image", bytes: Buffer.concat(chunks, total), format });
        });
        res.on("error", (err) => fail(reason ?? err));
      },
    );
    onRequest(req);
    req.on("error", (err) => fail(reason ?? err));
    req.end();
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
 */
export async function fetchImage(text: string, options: FetchImageOptions = {}): Promise<FetchedImage> {
  const {
    signal,
    maxBytes = MAX_IMAGE_BYTES,
    timeoutMs = FETCH_TIMEOUT_MS,
    maxRedirects = MAX_REDIRECTS,
    resolve = systemResolve,
    isAllowed = isPublicAddress,
    ca,
  } = options;

  let current: http.ClientRequest | undefined;
  let stopped: PreviewError | undefined;
  const stopAll = (error: PreviewError) => {
    stopped ??= error;
    current?.destroy(error);
  };
  const timer = setTimeout(() => stopAll(new PreviewError(`The image did not load within ${timeoutMs / 1000} seconds.`)), timeoutMs);
  const onAbort = () => stopAll(new PreviewError("Loading the image was cancelled."));
  signal?.addEventListener("abort", onAbort);

  try {
    let url = checkImageUrl(text);
    for (let redirects = 0; ; redirects++) {
      if (stopped) throw stopped;
      if (signal?.aborted) throw new PreviewError("Loading the image was cancelled.");
      // An address in the URL skips `lookup`, so it is checked here.
      const literal = bareHost(url);
      if (isIP(literal) && !isAllowed(literal)) throw refused(url, literal);

      const answer = await exchange({
        url,
        maxBytes,
        resolve,
        isAllowed,
        ca,
        onRequest: (req) => {
          current = req;
          if (stopped) req.destroy(stopped);
        },
      }).catch((err: unknown) => {
        if (stopped) throw stopped;
        if (err instanceof PreviewError) throw err;
        throw new PreviewError(`honk could not load the image from ${hostOf(url)}: ${shown(String((err as Error)?.message ?? err))}`);
      });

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
