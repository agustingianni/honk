/**
 * A SOCKS5 client (RFC 1928), with user and password login (RFC 1929), for the
 * "proxy" config key (#377). It asks the proxy to CONNECT to the IRC server on a socket
 * that is already connected to the proxy. TLS, if any, starts on that socket after, so
 * the certificate checks are with the IRC server, end to end.
 *
 *   "socks5://127.0.0.1:9050"           -> honk looks up the IRC host, the proxy gets its IP address
 *   "socks5h://127.0.0.1:9050"          -> the proxy gets the host name, and looks it up (.onion needs this)
 *   "socks5h://alice:s3cret@proxy:1080" -> also logs in to the proxy as alice
 *
 * It also reads "http://" proxy URLs (#516), and holds what both kinds share: the
 * errors, and the Reader. httpProxy.ts speaks HTTP CONNECT.
 */

import { lookup } from "node:dns/promises";
import { isIP, isIPv6, type Socket } from "node:net";
import { bareHost } from "../../net/ip.ts";

/**
 * "host:port", with an IPv6 host in brackets, so that the two read apart and /connect
 * reads the text back:
 *
 *   ("2001:db8::1", 7000) -> "[2001:db8::1]:7000"
 */
export function hostPort(host: string, port: number): string {
  return isIPv6(host) ? `[${host}]:${port}` : `${host}:${port}`;
}

export interface ProxyServer {
  /** "http" speaks HTTP CONNECT (httpProxy.ts); without it, the proxy speaks SOCKS5. */
  readonly protocol?: "http";
  /**
   * An "https://" proxy (#541): honk speaks TLS to the proxy itself, and sends CONNECT
   * inside it. Only a certificate the system trusts passes, never /trust or a pin.
   */
  readonly tls?: true;
  readonly host: string;
  readonly port: number;
  /** "proxy" (socks5h, http) sends the host name; "local" (socks5) looks it up and sends the address. */
  readonly resolve: "local" | "proxy";
  readonly username?: string;
  readonly password?: string;
  /**
   * The user name honk makes up for one server when the URL has none, such as
   * "honk-libera" (#485). Tor keeps connections with different user names on different
   * circuits (IsolateSOCKSAuth), so two networks can't link your nicks. A proxy that
   * needs no login picks "no login" and never sees it.
   */
  readonly madeUpUser?: string;
}

/** The password that goes with madeUpUser. Tor takes any; RFC 1929 wants at least one byte. */
const MADE_UP_PASSWORD = "honk";

/** RFC 1929 gives the user name and the password one byte each for their length. */
const MAX_LOGIN_BYTES = 255;

/** The port of a SOCKS5 proxy URL that names none, as curl uses. Tor listens on 9050. */
const DEFAULT_PORT = 1080;

/** The port of an http:// proxy URL that names none, or names 80: the URL parser can't tell them apart. */
const HTTP_PORT = 80;

/** The same for https:// and 443 (#541). */
const HTTPS_PORT = 443;

/**
 * The proxy a "proxy" config value names, or what is wrong with it:
 *
 *   "socks5h://alice:s%40cret@127.0.0.1:9050" -> { host: "127.0.0.1", port: 9050, resolve: "proxy",
 *                                                 username: "alice", password: "s@cret" }
 *   "http://proxy.example:3128"                 -> { protocol: "http", host: "proxy.example", port: 3128, resolve: "proxy" }
 *   "https://proxy.example"                     -> { protocol: "http", tls: true, host: "proxy.example", port: 443, resolve: "proxy" }
 *   "ftp://proxy.example"                       -> 'must start with "socks5://", "socks5h://", "http://" or "https://"'
 */
export function parseProxyUrl(text: string): ProxyServer | string {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "is not a URL";
  }
  const scheme = url.protocol;
  if (!["socks5:", "socks5h:", "http:", "https:"].includes(scheme)) return 'must start with "socks5://", "socks5h://", "http://" or "https://"';
  const socks = scheme.startsWith("socks5");
  const https = scheme === "https:";
  // A URL with a scheme of its own keeps the host as written: "[::1]", "Proxy.Example".
  // An http URL gets the URL parser's normal form: "0x7f.1" is "127.0.0.1".
  const host = bareHost(url).toLowerCase();
  if (!host) return "must name the proxy's host, such as socks5h://127.0.0.1:9050";
  if ((url.pathname !== "" && url.pathname !== "/") || url.search || url.hash) return "must have no path, query or fragment";
  // The URL parser drops http's own port, so "http://h:80" has none, as "http://h" does.
  const port = url.port !== "" ? Number(url.port) : socks ? DEFAULT_PORT : https ? HTTPS_PORT : HTTP_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return "must have a port from 1 to 65535";
  let username: string, password: string;
  try {
    username = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    return "has a user name or password with a wrong %-escape";
  }
  if (!username && password) return "has a password but no user name";
  // Basic login (RFC 7617) sends "user:password", so the first colon ends the user name.
  if (!socks && username.includes(":")) return "has a user name with a colon, which an HTTP proxy can't take";
  if (socks && (Buffer.byteLength(username) > MAX_LOGIN_BYTES || Buffer.byteLength(password) > MAX_LOGIN_BYTES)) {
    return "has a user name or password longer than 255 bytes";
  }
  // An HTTP proxy always gets the host name: CONNECT names it, as socks5h does.
  return {
    ...(socks ? {} : { protocol: "http" as const }),
    ...(https ? { tls: true as const } : {}),
    host,
    port,
    resolve: scheme === "socks5:" ? "local" : "proxy",
    ...(username ? { username, password } : {}),
  };
}

/**
 * The proxy of a "proxy" URL that config.ts checked, so a bad one is a bug: it throws,
 * as honk must never connect straight to a server that should go through a proxy.
 * Without a user name in the URL, the server `serverId` gets a made-up one, but not
 * through an HTTP proxy, which has no circuits to keep apart:
 *
 *   ("socks5h://127.0.0.1:9050", "libera")          -> { ..., madeUpUser: "honk-libera" }
 *   ("socks5h://alice:pw@127.0.0.1:9050", "libera") -> { ..., username: "alice", password: "pw" }
 *   ("http://127.0.0.1:3128", "libera")             -> { protocol: "http", ... }
 */
export function socksProxy(url: string, serverId: string): ProxyServer {
  const proxy = parseProxyUrl(url);
  if (typeof proxy === "string") throw new Error(`the proxy URL ${url} ${proxy}`);
  const madeUpUser = `honk-${serverId}`;
  // A server id too long for MAX_LOGIN_BYTES sends no name.
  if (proxy.protocol === "http" || proxy.username !== undefined || Buffer.byteLength(madeUpUser) > MAX_LOGIN_BYTES) return proxy;
  return { ...proxy, madeUpUser };
}

/**
 * Why `proxy` can't reach `host`, or undefined: an onion through socks5://, which honk
 * would look up with your own DNS server, sending it the name and finding nothing.
 *
 *   (socks5://..., "abc.onion") -> 'only the proxy can look up the onion abc.onion, so "proxy" must start with "socks5h://", not "socks5://"'
 */
export function onionProblem(proxy: ProxyServer, host: string): string | undefined {
  if (proxy.resolve !== "local" || !isOnion(host)) return undefined;
  return `only the proxy can look up the onion ${host}, so "proxy" must start with "socks5h://", not "socks5://"`;
}

/** The `code` of every proxy error, so a test or a caller can tell one apart. */
export const PROXY_ERROR = "ERR_SOCKS_PROXY";

/**
 * Why a connection ended when the proxy said "connected" and then closed before the
 * server sent a byte. shadowsocks, xray and 3proxy do that when they can't reach the
 * server. The transport uses it for a TLS handshake, Session for plain text (#490).
 */
export const PROXY_CLOSED_SILENTLY = "the proxy closed the connection before the server said anything: it may not reach the server, so check the host and port";

/** A proxy that wants a login refused the one in the URL: SOCKS5 and HTTP. */
export const LOGIN_REFUSED = "the proxy refused the user name and password";

/** A proxy wants a login, and the URL has none: SOCKS5 and HTTP. */
export const LOGIN_WANTED = "the proxy wants a user name and password: put them in the proxy URL";

/** Refusals that SOCKS5 and HTTP proxies both give. */
export const NOT_ALLOWED = "the proxy's rules do not allow this connection";
export const NO_CONNECT = "the proxy does not support CONNECT";
export const TIMED_OUT = "the proxy's connection timed out";

/** The text of each reply code of RFC 1928, section 6. */
const REPLIES: Record<number, string> = {
  1: "the proxy could not connect to the server, and gave no reason (SOCKS error 1)",
  2: NOT_ALLOWED,
  3: "the proxy can't reach the network",
  4: "the proxy can't reach the host",
  5: "the proxy refused the connection: nothing listens on that port, or the server refused it",
  6: TIMED_OUT,
  7: NO_CONNECT,
  8: "the proxy does not support this kind of address",
  // Tor's own codes for an onion, sent with "ExtendedErrors" on its SocksPort (Tor
  // Browser's has it): tor's doc/socks-extensions.txt.
  0xf0: "Tor can't find the onion: it is offline, or the address is wrong",
  0xf1: "Tor found the onion's descriptor, but it is invalid",
  0xf2: "Tor could not reach the onion: its introduction failed",
  0xf3: "Tor could not reach the onion: the rendezvous failed",
  0xf4: "the onion asks for client authorization, which honk can't give: add the key to Tor (ClientOnionAuthDir)",
  0xf5: "the onion refused Tor's client authorization: check the key in ClientOnionAuthDir",
  0xf6: "the onion address is invalid: check it, letter by letter",
  0xf7: "Tor could not reach the onion in time: its introduction timed out",
};

export function proxyError(text: string): Error {
  return Object.assign(new Error(text), { code: PROXY_ERROR });
}

/** The proxy refused madeUpUser: the next attempt offers no login. */
export class MadeUpUserRefused extends Error {
  readonly code = PROXY_ERROR;
  constructor(user: string) {
    super(`the proxy refused honk's own user name ${user}, which honk sends when the proxy URL has none, so the next attempt asks for no login`);
  }
}

/** Reads the bytes asked for from a socket, in order: SOCKS5's here, HTTP's in httpProxy.ts. */
export class Reader {
  private buf = Buffer.alloc(0);
  private wake: (() => void) | undefined;
  private failure: Error | undefined;

  constructor(
    private readonly sock: Socket,
    private readonly closed: string,
  ) {
    sock.on("data", this.onData);
    sock.once("end", this.onEnd);
    sock.once("close", this.onEnd);
    sock.once("error", this.onError);
  }

  private onData = (d: Buffer) => {
    this.buf = Buffer.concat([this.buf, d]);
    this.wake?.();
  };
  private onEnd = () => {
    this.failure ??= proxyError(this.closed);
    this.wake?.();
  };
  private onError = (e: Error) => {
    this.failure ??= e;
    this.wake?.();
  };

  /** Exactly `n` bytes. */
  async read(n: number): Promise<Buffer> {
    while (this.buf.length < n) await this.more();
    return this.take(n);
  }

  /**
   * The bytes up to and with the first `end`, such as "\r\n\r\n" after an HTTP head.
   * Rejects with `tooLong` if `max` bytes come without it.
   */
  async readThrough(end: string, max: number, tooLong: string): Promise<Buffer> {
    for (;;) {
      const at = this.buf.indexOf(end);
      if (at >= 0) return this.take(at + end.length);
      if (this.buf.length >= max) throw proxyError(tooLong);
      await this.more();
    }
  }

  /** Waits for more bytes, or throws why none will come. */
  private async more(): Promise<void> {
    if (this.failure) throw this.failure;
    await new Promise<void>((r) => (this.wake = r));
    this.wake = undefined;
  }

  private take(n: number): Buffer {
    const out = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return out;
  }

  /** Stops listening. Bytes after the proxy's reply belong to the IRC server: they are given back. */
  done(): void {
    this.sock.off("data", this.onData);
    this.sock.off("end", this.onEnd);
    this.sock.off("close", this.onEnd);
    this.sock.off("error", this.onError);
    // Paused, so nothing flows out before the read loop takes the socket: its for-await
    // reads the bytes given back first.
    this.sock.pause();
    if (this.buf.length) this.sock.unshift(this.buf);
  }
}

/** The address part of a CONNECT request: ATYP and the address, for an IP or a host name. */
function address(host: string): Buffer {
  const family = isIP(host);
  if (family === 4) return Buffer.from([1, ...host.split(".").map(Number)]);
  if (family === 6) return Buffer.concat([Buffer.from([4]), ipv6Bytes(host)]);
  const name = Buffer.from(host);
  if (name.length > 255) throw proxyError(`the host name is too long for the proxy: ${host}`);
  return Buffer.concat([Buffer.from([3, name.length]), name]);
}

/**
 * The 16 bytes of an IPv6 address. A zone ("%en0") is left out; an IPv4 tail is two words:
 *
 *   "::1"             -> 00 00 ... 00 01
 *   "::ffff:1.2.3.4"  -> the same as "::ffff:102:304"
 */
export function ipv6Bytes(host: string): Buffer {
  const hex = host
    .replace(/%.*$/, "")
    .replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}`);
  const [head = "", tail] = hex.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const words = tail === undefined ? h : [...h, ...Array<string>(8 - h.length - t.length).fill("0"), ...t];
  const out = Buffer.alloc(16);
  words.forEach((w, i) => out.writeUInt16BE(parseInt(w, 16), i * 2));
  return out;
}

/**
 * The host the CONNECT request names: with socks5h the name, with socks5 the first
 * address honk finds for it. A failed lookup keeps its code, such as ENOTFOUND.
 */
export async function proxyTarget(proxy: ProxyServer, host: string): Promise<string> {
  if (proxy.resolve === "proxy" || isIP(host) !== 0) return host;
  const onion = onionProblem(proxy, host);
  if (onion) throw proxyError(onion);
  return (await lookup(host)).address;
}

/** Whether `host` is a Tor onion service, which only Tor can look up: "abc.onion", "irc.abc.onion.". */
export function isOnion(host: string): boolean {
  return /\.onion\.?$/i.test(host);
}

/**
 * Asks the proxy on `sock` to connect to `target` port `port` (see proxyTarget).
 * Resolves when the proxy says it is connected; from then on the socket carries the IRC
 * server's bytes. Rejects with a PROXY_ERROR for a refusal, or the socket's own error.
 */
export async function socks5Connect(sock: Socket, proxy: ProxyServer, target: string, port: number): Promise<void> {
  const reader = new Reader(sock, `the proxy ${hostPort(proxy.host, proxy.port)} closed the connection`);
  try {
    const login = proxy.username !== undefined;
    const user = login ? proxy.username! : proxy.madeUpUser;
    sock.write(Buffer.from(user !== undefined ? [5, 2, 0, 2] : [5, 1, 0]));
    const [version, method] = await reader.read(2);
    if (version !== 5) throw proxyError("the proxy does not speak SOCKS5");
    if (method === 2 && user !== undefined) {
      const name = Buffer.from(user);
      const pass = Buffer.from(login ? (proxy.password ?? "") : MADE_UP_PASSWORD);
      sock.write(Buffer.concat([Buffer.from([1, name.length]), name, Buffer.from([pass.length]), pass]));
      const refusal = login ? proxyError(LOGIN_REFUSED) : new MadeUpUserRefused(user);
      // Some proxies close the connection on a wrong login, with no status: for the made-up
      // name, that is a refusal too.
      const [, status] = await reader.read(2).catch((e: unknown) => {
        throw login ? e : refusal;
      });
      if (status !== 0) throw refusal;
    } else if (method !== 0) {
      throw proxyError(
        login ? "the proxy refused every login method honk offers" : LOGIN_WANTED,
      );
    }
    const portBytes = Buffer.alloc(2);
    portBytes.writeUInt16BE(port);
    sock.write(Buffer.concat([Buffer.from([5, 1, 0]), address(target), portBytes]));
    const [, reply, , atyp] = await reader.read(4);
    if (reply !== 0) throw proxyError(REPLIES[reply!] ?? `the proxy refused the connection (code ${reply})`);
    // The address the proxy connected from, which honk does not need.
    if (atyp !== 1 && atyp !== 3 && atyp !== 4) throw proxyError(`the proxy answered with an unknown address type ${atyp}`);
    const length = atyp === 1 ? 4 : atyp === 4 ? 16 : (await reader.read(1))[0]!;
    await reader.read(length + 2);
  } finally {
    reader.done();
  }
}
