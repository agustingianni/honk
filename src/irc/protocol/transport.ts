/**
 * The transport: TCP or TLS, closed by an AbortSignal. Reading is `for await` over the
 * socket chunks. Nothing above this file knows about sockets, so tests pass a fake
 * Transport (fakeServer.ts).
 */

import net from "node:net";
import tls from "node:tls";
import { isCertErrorCode, parseFingerprint, PIN_MISMATCH, PROXY_CERT_REJECTED, TLS_HANDSHAKE_TIMEOUT, type CertError } from "./certErrors.ts";
import { hostPort } from "./socks5.ts";
import { httpConnect } from "./httpProxy.ts";
import { PROXY_CLOSED_SILENTLY, PROXY_ERROR, proxyError, proxyTarget, socks5Connect, type ProxyServer } from "./socks5.ts";

export interface Target {
  readonly host: string;
  readonly port: number;
  readonly tls: boolean;
  /** The name for SNI and the certificate check, when it is not `host`. */
  readonly servername?: string;
  /** An extra CA (PEM), for a server or bouncer with its own certificate (#180). */
  readonly ca?: string;
  /**
   * The SHA-256 fingerprint of the server's certificate, "6C:BA:...", as Bun's
   * `fingerprint256` prints it. When set, it replaces the CA, host name and expiry checks
   * (and `ca`): the server's own certificate must have exactly this fingerprint (#180).
   */
  readonly fingerprint?: string;
  /** A client certificate (PEM), for SASL EXTERNAL (#157). */
  readonly cert?: string;
  readonly key?: string;
  /** A SOCKS5 or HTTP proxy that every connection to this server goes through (#377, #516). */
  readonly proxy?: ProxyServer;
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
   * proxy's. "" if the socket could not tell, or through a proxy, which counts as a
   * public address.
   */
  readonly peer: string;
  /**
   * honk's own address on this link, such as "192.168.1.5": where the server sees it
   * come from, before any NAT. "" when the socket could not tell, or through a proxy. DCC
   * offers it when "dcc" has no "publicAddress" (src/irc/dcc/send.ts).
   */
  readonly local: string;
}

export interface Transport {
  /** Opens a link. `signal` owns the link for its whole life: aborting it closes the link. */
  open(target: Target, signal: AbortSignal): Promise<Link>;
  /**
   * The SHA-256 fingerprint of the certificate a TLS server sends, read on a connection
   * that checks nothing and writes nothing. Only for the text of a certificate error.
   */
  fingerprint?(target: Target, signal: AbortSignal): Promise<string>;
}


/** How long close() waits for the server to close after our last line, before it cuts the socket. */
const CLOSE_GRACE_MS = 1_000;
/**
 * The most honk lets wait unsent on one link (#653). A healthy link stays far below it:
 * the send queue's window (DEFAULT_WINDOW in sendQueue.ts) paces what the user sends. So
 * more means the server stopped reading, while it may still send, such as PINGs whose
 * PONGs pile up here. Like an ircd's "Max SendQ exceeded", the link ends. Bun counts a
 * string's characters, not its bytes, so text in CJK can hold up to 3 MB.
 */
const MAX_UNSENT = 1_000_000;

/** The `code` of a socket or TLS error ("ECONNREFUSED", "CERT_HAS_EXPIRED"), if it has one. */
export function errorCode(e: unknown): string | undefined {
  if (!e || typeof e !== "object" || !("code" in e)) return undefined;
  return typeof e.code === "string" ? e.code : undefined;
}

/** The peer, or a proxy on the way, closed the socket hard: ECONNRESET or EPIPE. */
export function isReset(e: unknown): boolean {
  const code = errorCode(e);
  return code === "ECONNRESET" || code === "EPIPE";
}

/**
 * How a TLS hello to a plain-text IRC port fails, measured on libera, oftc and
 * overthewire port 6667 and on fake servers: the server's first bytes are text, not a
 * TLS record (WRONG_VERSION_NUMBER), it hangs up (ECONNRESET), or it waits for the
 * client to speak first and says nothing until the connect timeout
 * (TLS_HANDSHAKE_TIMEOUT). Each may also be something else, so Session asks the port in
 * plain text before it says "no TLS".
 */
export function mayBePlainText(e: unknown): boolean {
  const code = errorCode(e);
  return code === "ERR_SSL_WRONG_VERSION_NUMBER" || code === "ECONNRESET" || code === TLS_HANDSHAKE_TIMEOUT;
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

/**
 * The fingerprint a server sent that did not match the pin, from the error of a
 * rejected certificate, or undefined.
 */
export function sentFingerprint(e: unknown): string | undefined {
  if (errorCode(e) !== PIN_MISMATCH) return undefined;
  const fp = field(e, "fingerprint");
  return typeof fp === "string" ? fp : undefined;
}

/** A certificate problem, which a retry won't fix. See certErrors.ts. */
export function isCertError(e: unknown): boolean {
  const code = errorCode(e);
  return code !== undefined && isCertErrorCode(code);
}

/**
 * Where a TLS connection goes. RFC 6066: no SNI for an IP address. Bun throws on one,
 * and without it still checks the IP in the certificate (#160).
 */
function tlsAddress(t: Pick<Target, "host" | "port" | "servername">): { host: string; port: number; servername?: string } {
  const servername = t.servername ?? (net.isIP(t.host) === 0 ? t.host : undefined);
  return { host: t.host, port: t.port, ...(servername ? { servername } : {}) };
}

/**
 * The CAs an "https://" proxy's certificate may come from (#541): Bun's own list,
 * NODE_EXTRA_CA_CERTS, and the OS store (Keychain, /etc/ssl), where a company puts the
 * CA of its proxy. Only for the proxy: the check of an IRC server inside it stays as
 * it was, so a CA that inspects TLS in the Keychain does not pass there. On Linux, Bun
 * already reads /etc/ssl for every connection; on macOS it never reads the Keychain
 * unless asked. Bun reads the OS store once, on the first call. A store it can't
 * read adds nothing: the proxy's certificate error then says what to do.
 */
function proxyCAs(): string[] {
  let system: string[] = [];
  try {
    system = tls.getCACertificates("system");
  } catch {}
  return [...tls.getCACertificates("default"), ...system];
}

/**
 * The abort reason of Session's connect timeout. open() tells it from a stop or a
 * reconnect, to say when a TLS server took the connection but never ended the handshake.
 */
export class ConnectTimeoutError extends Error {
  override name = "ConnectTimeoutError";
}

/** Destroys `sock` when `signal` aborts. Returns the function that stops that. */
function destroyOnAbort(sock: net.Socket, signal: AbortSignal): () => void {
  const onAbort = () => sock.destroy(signal.reason instanceof Error ? signal.reason : new Error(String(signal.reason)));
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

/**
 * Waits for `sock` to connect, and with `secure` for the TLS handshake too. Aborting
 * `signal` destroys it. `tcpUp` says the TCP part is already up (TLS over a proxy).
 */
function handshake(sock: net.Socket, secure: boolean, signal: AbortSignal, tcpUp = false): Promise<net.Socket> {
  return new Promise<net.Socket>((resolve, reject) => {
    // An abort that came before, such as during the host lookup of socks5, fires no more.
    if (signal.aborted) {
      sock.destroy();
      return reject(signal.reason);
    }
    sock.setNoDelay(true);
    const unhook = destroyOnAbort(sock, signal);
    // For a TLS socket, "connect" ends the TCP part and "secureConnect" the handshake.
    // A timeout between the two gets TLS_HANDSHAKE_TIMEOUT, so Session can probe (#321).
    sock.once("connect", () => (tcpUp = true));
    const fail = (e: Error) => {
      unhook();
      reject(tcpUp && e instanceof ConnectTimeoutError ? Object.assign(e, { code: TLS_HANDSHAKE_TIMEOUT }) : e);
    };
    sock.once("error", fail);
    sock.once(secure ? "secureConnect" : "connect", () => {
      sock.off("error", fail);
      unhook();
      resolve(sock);
    });
  });
}

/**
 * A socket to the server of `t`, connected, and with `secure` past the TLS handshake.
 * With `t.proxy`, the socket goes to the proxy, which connects on to the server
 * (socks5.ts, httpProxy.ts), and TLS starts after that, so its checks are with the server. A proxy
 * error never falls back to a direct connection. The IRC link and image previews
 * (fetchImage.ts) both connect here, so a proxy works the same for both.
 */
export async function connectSocket(t: Target, signal: AbortSignal, secure: tls.ConnectionOptions | undefined): Promise<net.Socket> {
  const proxy = t.proxy;
  const tlsOptions = secure && { ...tlsAddress(t), ...secure };
  if (!proxy) {
    const sock = tlsOptions ? tls.connect(tlsOptions) : net.connect({ host: t.host, port: t.port });
    return handshake(sock, tlsOptions !== undefined, signal);
  }
  const target = await unlessAborted(proxyTarget(proxy, t.host), signal);
  const toProxy = proxy.tls ? tls.connect({ ...tlsAddress(proxy), ca: proxyCAs() }) : net.connect({ host: proxy.host, port: proxy.port });
  const raw = await handshake(toProxy, proxy.tls === true, signal).catch((e: unknown) => {
    // A connect timeout in the proxy's TLS handshake is the proxy's: with its own code,
    // Session would take the IRC port for plain text and probe it.
    throw signal.aborted && errorCode(e) !== TLS_HANDSHAKE_TIMEOUT ? e : proxyFailed(proxy, e, "reach");
  });
  const unhook = destroyOnAbort(raw, signal);
  try {
    await proxyHandshake(raw, proxy, target, t.port);
  } catch (e) {
    raw.destroy();
    throw signal.aborted || errorCode(e) === PROXY_ERROR ? e : proxyFailed(proxy, e, "talk");
  } finally {
    unhook();
  }
  // handshake() checks for an abort; without TLS, open() does.
  if (!tlsOptions) return raw;
  // See PROXY_CLOSED_SILENTLY; Session's silentProxy does the same for plain text. Not
  // mayBePlainText, so no probe through the same proxy. A byte from the server means the
  // proxy did reach it.
  const replied = raw.bytesRead;
  return handshake(tls.connect({ ...tlsOptions, socket: raw }), true, signal, true).catch((e: unknown) => {
    throw !signal.aborted && raw.bytesRead === replied && isReset(e) ? proxyError(PROXY_CLOSED_SILENTLY) : e;
  });
}

/**
 * Asks the proxy on `sock` to connect to `target` port `port`, in the proxy's own
 * protocol: SOCKS5 (socks5.ts) or HTTP CONNECT (httpProxy.ts). `target` comes from
 * proxyTarget. Any other connection through a server's proxy should use this too.
 */
export function proxyHandshake(sock: net.Socket, proxy: ProxyServer, target: string, port: number): Promise<void> {
  return (proxy.protocol === "http" ? httpConnect : socks5Connect)(sock, proxy, target, port);
}

/** `work`, or the abort reason if `signal` aborts first. A host lookup can't be stopped, but the attempt need not wait for it. */
export async function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let off = () => {};
  const stop = new Promise<never>((_, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    off = () => signal.removeEventListener("abort", onAbort);
  });
  try {
    return await Promise.race([work, stop]);
  } finally {
    off();
  }
}

/**
 * An "https://" proxy's certificate was rejected (#541). Only the facts: replies.ts
 * says what to do, as for a server's certificate.
 *
 *   message: "the certificate of the proxy proxy.example:443 was rejected: CERT_HAS_EXPIRED"
 */
export class ProxyCertRejected extends Error {
  readonly code = PROXY_CERT_REJECTED;
  constructor(
    readonly host: string,
    readonly port: number,
    /** The TLS code, such as "DEPTH_ZERO_SELF_SIGNED_CERT". */
    readonly certCode: CertError,
    /** For ERR_TLS_CERT_ALTNAME_INVALID: the names the certificate is for. */
    readonly names: readonly string[],
  ) {
    super(`the certificate of the proxy ${hostPort(host, port)} was rejected: ${certCode}`);
  }
}

/**
 * A socket error on the way to the proxy, as a PROXY_ERROR: its own code, such as
 * ECONNREFUSED, would make the text name the IRC server. `stage` says whether honk
 * was still connecting to the proxy, or already talking SOCKS5 or HTTP with it.
 *
 *   ECONNREFUSED -> "nothing listens on the proxy 127.0.0.1:9050. Check that Tor, ssh -D or your other proxy is running"
 *   EODD         -> "can't reach the proxy 127.0.0.1:9050: EODD"
 */
function proxyFailed(proxy: ProxyServer, e: unknown, stage: "reach" | "talk"): Error {
  const where = `the proxy ${hostPort(proxy.host, proxy.port)}`;
  const code = errorCode(e);
  // Only the system's CAs vouch for a proxy (#541): no /trust, no pin.
  if (code !== undefined && isCertErrorCode(code)) return new ProxyCertRejected(proxy.host, proxy.port, code, certNames(e));
  switch (code) {
    case "ECONNREFUSED":
      return proxyError(`nothing listens on ${where}. Check that Tor, ssh -D or your other proxy is running`);
    case "ENOTFOUND":
    case "EAI_AGAIN":
    case "EAI_NONAME":
      return proxyError(`could not find the host of the proxy, ${proxy.host}. Check the name in "proxy" and your network`);
    case "ETIMEDOUT":
      return proxyError(`${where} did not answer`);
    case "EHOSTUNREACH":
    case "ENETUNREACH":
    case "ENETDOWN":
      return proxyError(`can't reach ${where}. Check your network`);
    case "ECONNRESET":
    case "EPIPE":
      return proxyError(`${where} closed the connection`);
    // An https:// proxy (#541) that answered the TLS hello in plain text, as Squid's http_port does.
    case "ERR_SSL_WRONG_VERSION_NUMBER":
      return proxyError(`${where} does not speak TLS: if its URL should start with "http://", change "proxy"`);
    case TLS_HANDSHAKE_TIMEOUT:
      return proxyError(`${where} took the connection but did not finish the TLS handshake`);
  }
  const why = code ?? (e instanceof Error ? e.message : String(e));
  return proxyError(stage === "reach" ? `can't reach ${where}: ${why}` : `the connection to ${where} failed: ${why}`);
}

export const tcpTransport: Transport = {
  async open(t, signal) {
    const sock = await connectSocket(
      t,
      signal,
      t.tls
        ? {
            // A pin replaces the checks, so they must not stop the handshake. The pin is
            // compared below, before anything is written. Bun never calls
            // checkServerIdentity for a self-signed certificate, so it can't go there.
            ...(t.fingerprint ? { rejectUnauthorized: false } : t.ca ? { ca: t.ca } : {}),
            ...(t.cert ? { cert: t.cert, key: t.key } : {}),
          }
        : undefined,
    );
    if (signal.aborted) {
      sock.destroy();
      throw signal.reason;
    }
    if (t.tls && t.fingerprint) {
      // Only the server's own certificate: the handshake proves it holds that key. A
      // match on any other certificate in the chain would prove nothing.
      const got = (sock as tls.TLSSocket).getPeerCertificate().fingerprint256;
      // Not only config.ts makes a Target: compare the normal forms. A pin that is
      // no fingerprint matches nothing, so two bad values can't pass as equal.
      const pin = parseFingerprint(t.fingerprint);
      if (!got || pin === undefined || parseFingerprint(got) !== pin) {
        sock.destroy();
        throw Object.assign(new Error(`the certificate does not match the pinned fingerprint: got ${got ?? "none"}`), {
          code: PIN_MISMATCH,
          ...(got ? { fingerprint: got } : {}),
        });
      }
    }
    sock.on("error", () => {}); // the read loop reports it instead
    // destroy() would drop what is still buffered, such as the QUIT that stop()
    // just wrote. end() sends it first; a server that doesn't close is cut off later.
    const close = () => {
      if (sock.destroyed || sock.writableEnded) return;
      sock.end();
      setTimeout(() => sock.destroy(), CLOSE_GRACE_MS).unref();
    };
    signal.addEventListener("abort", close, { once: true });
    return {
      write: (line) => {
        if (sock.destroyed || sock.writableEnded) return;
        // The read loop reports the error, and the usual reconnect follows.
        if (sock.writableLength > MAX_UNSENT) sock.destroy(new Error("the server stopped reading what honk sends"));
        else sock.write(line + "\r\n");
      },
      chunks: () => sock,
      close,
      // Through a proxy, the socket's own addresses are the proxy's and the way to it:
      // neither says where the server is, or where it sees honk come from.
      peer: t.proxy ? "" : (sock.remoteAddress ?? ""),
      local: t.proxy ? "" : (sock.localAddress ?? ""),
    };
  },

  async fingerprint(t, signal) {
    // Validation is off on purpose: this only reads the certificate's fingerprint, so
    // the user can pin it, and closes the socket before anything is written.
    // No client certificate: it would name the user to a server nobody checked.
    const sock = (await connectSocket(t, signal, { rejectUnauthorized: false })) as tls.TLSSocket;
    const fp = sock.getPeerCertificate().fingerprint256;
    sock.destroy();
    if (!fp) throw new Error("the server sent no certificate");
    return fp;
  },
};
