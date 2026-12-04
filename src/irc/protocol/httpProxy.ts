/**
 * An HTTP CONNECT client (RFC 9110, section 9.3.6), for an "http://" "proxy" (#516). It
 * asks the proxy to connect to the IRC server on a socket that is already connected to
 * the proxy, as socks5Connect does. TLS, if any, starts on that socket after, so the
 * certificate checks are with the IRC server, end to end.
 *
 *   honk:  CONNECT irc.libera.chat:6697 HTTP/1.1
 *          Host: irc.libera.chat:6697
 *          Proxy-Authorization: Basic YWxpY2U6czNjcmV0      (only with alice:s3cret@ in the URL)
 *   proxy: HTTP/1.1 200 Connection established
 */

import type { Socket } from "node:net";
import { hostPort } from "../../connectTarget.ts";
import { oneLine, withoutControls } from "../../safeText.ts";
import { LOGIN_REFUSED, LOGIN_WANTED, NO_CONNECT, NOT_ALLOWED, proxyError, Reader, TIMED_OUT, type ProxyServer } from "./socks5.ts";

/** The most bytes of a proxy's answer honk reads before it gives up on finding its end. */
const MAX_HEAD_BYTES = 16 * 1024;

const UNREACHED = "the proxy could not connect to the server: nothing listens on that port, the server refused it, or the proxy can't find the host";

/** The refusals that say more than "refused", in the SOCKS5 words where they mean the same. */
const REFUSALS: Record<number, string> = {
  403: NOT_ALLOWED,
  405: NO_CONNECT,
  501: NO_CONNECT,
  // gost answers 503 for a closed port and for a host it can't find (the proxy lab, #516).
  502: UNREACHED,
  503: UNREACHED,
  504: TIMED_OUT,
};

/** The most characters of a proxy's reason phrase that honk shows. */
const MAX_REASON = 60;

/**
 * The reason phrase of a status line, to show, cleaned as other text from the network
 * (safeText.ts). tinyproxy says "Unable to connect", Privoxy "No such domain".
 */
function reason(text: string): string {
  const clean = withoutControls(oneLine(text)).trim();
  return clean.length > MAX_REASON ? `${clean.slice(0, MAX_REASON - 3)}...` : clean;
}

/**
 * Asks the HTTP proxy on `sock` to connect to `host` port `port`. Resolves when the
 * proxy answers 2xx; from then on the socket carries the IRC server's bytes. Rejects
 * with a PROXY_ERROR for a refusal, or the socket's own error.
 */
export async function httpConnect(sock: Socket, proxy: ProxyServer, host: string, port: number): Promise<void> {
  const reader = new Reader(sock, `the proxy ${hostPort(proxy.host, proxy.port)} closed the connection`);
  try {
    // Nothing checks a host for this: a line break would add lines to the request.
    if (/[\s\x00-\x1f\x7f]/.test(host)) throw proxyError(`the host name can't go to an HTTP proxy: ${JSON.stringify(host)}`);
    const target = hostPort(host, port);
    const login = proxy.username !== undefined;
    const auth = login ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password ?? ""}`).toString("base64")}\r\n` : "";
    sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
    const head = (await reader.readThrough("\r\n\r\n", MAX_HEAD_BYTES, "the proxy's answer is too long")).toString();
    const status = /^HTTP\/1\.[01] (\d{3})(?!\d)([^\r\n]*)/.exec(head);
    if (!status) throw proxyError("the proxy does not speak HTTP");
    const code = Number(status[1]);
    // tinyproxy answers a wrong password with 401, not 407.
    if (code === 407 || code === 401) throw proxyError(login ? LOGIN_REFUSED : LOGIN_WANTED);
    if (code >= 200 && code <= 299) return;
    // A status honk has no words for keeps the proxy's own: "(HTTP 500 Unable to connect)".
    const known = REFUSALS[code];
    const why = reason(status[2]!);
    const text = known ? `${known} (HTTP ${code})` : `the proxy did not connect to the server (HTTP ${why ? `${code} ${why}` : code})`;
    // Squid's default config: "http_access deny CONNECT !SSL_ports", and SSL_ports is 443.
    throw proxyError(code === 403 && port !== 443 ? `${text}. Many HTTP proxies, such as Squid, allow CONNECT only to port 443` : text);
  } finally {
    reader.done();
  }
}
