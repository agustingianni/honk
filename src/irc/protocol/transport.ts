/**
 * The transport: TCP or TLS, closed by an AbortSignal. Reading is `for await` over the
 * socket chunks. Nothing above this file knows about sockets, so tests pass a fake
 * Transport (fakeServer.ts).
 */

import net from "node:net";
import tls from "node:tls";
import { CERT_REASONS } from "../replies.ts";

export interface Target {
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
  /** The name for SNI and the certificate check, when it is not `host`. */
  readonly servername?: string;
  /** An extra CA (PEM), for a server or bouncer with its own certificate (#180). */
  readonly ca?: string;
  /** A client certificate (PEM), for SASL EXTERNAL (#157). */
  readonly cert?: string;
  readonly key?: string;
}

export interface Link {
  /** Writes one line; "\r\n" is added. */
  write(line: string): void;
  /** Socket chunks until the server closes. Throws on a socket error or an abort. */
  chunks(): AsyncIterable<Uint8Array>;
  /** Sends what is still buffered (a QUIT), then closes. Aborting the signal does the same. */
  close(): void;
  /**
   * The server's address, such as "192.168.86.253": the one the socket reached, never a
   * proxy's. "" if the socket could not tell, which counts as a public address.
   */
  readonly peer: string;
}

export interface Transport {
  /** Opens a link. `signal` owns the link for its whole life: aborting it closes the link. */
  open(target: Target, signal: AbortSignal): Promise<Link>;
}


/** How long close() waits for the server to close after our last line, before it cuts the socket. */
const CLOSE_GRACE_MS = 1_000;

/** The `code` of a socket or TLS error ("ECONNREFUSED", "CERT_HAS_EXPIRED"), if it has one. */
export function errorCode(e: unknown): string | undefined {
  if (!e || typeof e !== "object" || !("code" in e)) return undefined;
  return typeof e.code === "string" ? e.code : undefined;
}

/**
 * How a TLS hello to a plain-text IRC port fails, measured on libera, oftc and
 * overthewire port 6667 and on fake servers: the server's first bytes are text, not a
 * TLS record (WRONG_VERSION_NUMBER), or it hangs up (ECONNRESET). Each may also be
 * something else, so Session asks the port in plain text before it says "no TLS". A
 * server that stays silent ends in the connect timeout, like a host that is down, so
 * honk does not ask then: it would cost a connection on every retry.
 */
export function mayBePlainText(e: unknown): boolean {
  const code = errorCode(e);
  return code === "ERR_SSL_WRONG_VERSION_NUMBER" || code === "ECONNRESET";
}

/**
 * The host names a certificate is for, from the error of a rejected one. Bun quotes a
 * name with odd characters as JSON; one with control characters is left out.
 *
 *   e.cert.subjectaltname "DNS:ircs.overthewire.org, IP Address:192.0.2.5"
 *     -> ["ircs.overthewire.org", "192.0.2.5"]
 *   no subjectaltname, e.cert.subject.CN "only.cn.test"  -> ["only.cn.test"]
 */
export function certNames(e: unknown): string[] {
  const cert = field(e, "cert");
  const san = field(cert, "subjectaltname");
  const names =
    typeof san === "string"
      ? san.split(/, (?=[A-Za-z ]+:)/).flatMap((entry) => {
          const m = /^(?:DNS|IP Address):(.+)$/.exec(entry);
          return m ? [unquote(m[1]!)] : [];
        })
      : [];
  // node:tls checks the subject CN when the certificate has no DNS names.
  const cn = field(field(cert, "subject"), "CN");
  if (names.length === 0 && typeof cn === "string") names.push(cn);
  return names.filter((n): n is string => n !== undefined && !/[\x00-\x1f\x7f]/.test(n));
}

function field(o: unknown, key: string): unknown {
  return o && typeof o === "object" && key in o ? (o as Record<string, unknown>)[key] : undefined;
}

/** A quoted name, as Bun writes one with odd characters: decoded, or undefined. */
function unquote(name: string): string | undefined {
  if (!name.startsWith('"')) return name;
  try {
    const v: unknown = JSON.parse(name);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

/** A certificate problem, which a retry won't fix. The same list honk words in replies.ts. */
export function isCertError(e: unknown): boolean {
  const code = errorCode(e);
  return code !== undefined && Object.hasOwn(CERT_REASONS, code);
}

export const tcpTransport: Transport = {
  open(t, signal) {
    return new Promise<Link>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason);
      const sock: net.Socket = t.tls
        ? tls.connect({
            host: t.host,
            port: t.port,
            // RFC 6066: no SNI for an IP address. Bun throws on one, and without it
            // still checks the IP in the certificate (#160).
            ...(t.servername ? { servername: t.servername } : net.isIP(t.host) === 0 ? { servername: t.host } : {}),
            ...(t.ca ? { ca: t.ca } : {}),
            ...(t.cert ? { cert: t.cert, key: t.key } : {}),
          })
        : net.connect({ host: t.host, port: t.port });
      sock.setNoDelay(true);
      const onAbort = () => sock.destroy(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)));
      signal.addEventListener("abort", onAbort, { once: true });
      const fail = (e: Error) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      };
      sock.once("error", fail);
      sock.once(t.tls ? "secureConnect" : "connect", () => {
        sock.off("error", fail);
        sock.on("error", () => {}); // the read loop reports it instead
        // destroy() would drop what is still buffered, such as the QUIT that stop()
        // just wrote. end() sends it first; a server that doesn't close is cut off later.
        const close = () => {
          if (sock.destroyed || sock.writableEnded) return;
          sock.end();
          setTimeout(() => sock.destroy(), CLOSE_GRACE_MS).unref();
        };
        signal.removeEventListener("abort", onAbort);
        signal.addEventListener("abort", close, { once: true });
        resolve({
          write: (line) => void (sock.destroyed || sock.writableEnded || sock.write(line + "\r\n")),
          chunks: () => sock,
          close,
          peer: sock.remoteAddress ?? "",
        });
      });
    });
  },
};
