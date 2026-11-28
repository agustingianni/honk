/**
 * The transport: TCP or TLS, closed by an AbortSignal. Reading is `for await` over the
 * socket chunks. Nothing above this file knows about sockets, so tests pass a fake
 * Transport (fakeServer.ts).
 */

import net from "node:net";
import tls from "node:tls";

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
  close(): void;
}

export interface Transport {
  /** Opens a link. `signal` owns the link for its whole life: aborting it closes the link. */
  open(target: Target, signal: AbortSignal): Promise<Link>;
}

const CERT_ERRORS = new Set([
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);

/** A certificate problem, which a retry won't fix. */
export function isCertError(e: unknown): boolean {
  if (!e || typeof e !== "object" || !("code" in e)) return false;
  return typeof e.code === "string" && CERT_ERRORS.has(e.code);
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
        resolve({
          write: (line) => void (sock.destroyed || sock.write(line + "\r\n")),
          chunks: () => sock,
          close: () => sock.destroy(),
        });
      });
    });
  },
};
