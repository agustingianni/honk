import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FakeIrcd } from "../../../dev/fakeircd/server.ts";
import { fakeHttpProxy } from "./fakeHttpProxy.ts";
import { parseProxyUrl, PROXY_ERROR, socksProxy } from "./socks5.ts";
import { readUntil } from "./testing.ts";
import { errorCode, isCertError, tcpTransport, type Link, type Target } from "./transport.ts";

/** An "http://" "proxy" (#516): honk sends CONNECT, reads the 200, then talks to the IRC server. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

test("parseProxyUrl reads an http URL: the proxy always gets the host name", () => {
  expect(parseProxyUrl("http://proxy.example:3128")).toEqual({ protocol: "http", host: "proxy.example", port: 3128, resolve: "proxy" });
  // The URL parser drops http's own port, 80, so ":80" and no port read the same.
  expect(parseProxyUrl("HTTP://[::1]")).toEqual({ protocol: "http", host: "::1", port: 80, resolve: "proxy" });
  expect(parseProxyUrl("http://proxy.example:80")).toEqual({ protocol: "http", host: "proxy.example", port: 80, resolve: "proxy" });
  expect(parseProxyUrl("http://alice:s%40cret@proxy.example:3128")).toEqual({
    protocol: "http",
    host: "proxy.example",
    port: 3128,
    resolve: "proxy",
    username: "alice",
    password: "s@cret",
  });
});

test("a 401 counts as a login refusal: tinyproxy answers a wrong password with it", async () => {
  const proxy = await startProxy({ reply: "HTTP/1.0 401 Unauthorized" });
  const t = { host: "127.0.0.1", port: 6667, tls: false } as const;
  expect(((await open(t, proxy.port, "alice:nope@").catch((x: unknown) => x)) as Error).message).toBe("the proxy refused the user name and password");
  expect(((await open(t, proxy.port).catch((x: unknown) => x)) as Error).message).toBe("the proxy wants a user name and password: put them in the proxy URL");
});

const NTLM_HELPER = ", which honk can't do: run a local helper such as cntlm or px, and point \"proxy\" at it";

/** The error message of open() through a proxy that answers 407 with these header lines. */
async function loginFailure(headers: string, login = ""): Promise<string> {
  const proxy = await startProxy({ reply: `HTTP/1.1 407 Proxy Authentication Required\r\n${headers}` });
  const e = await open({ host: "127.0.0.1", port: 6667, tls: false }, proxy.port, login).catch((x: unknown) => x);
  return (e as Error).message;
}

test.each([
  ["Proxy-Authenticate: NTLM\r\nProxy-Authenticate: Negotiate", "an NTLM or Negotiate login"],
  ["Proxy-Authenticate: Negotiate, NTLM", "a Negotiate or NTLM login"],
  // Header names and scheme names have no case; a scheme the proxy offers twice is named once.
  ["proxy-authenticate: NTLM\r\nPROXY-AUTHENTICATE: ntlm TlRMTVNTUAABAAAA", "an NTLM login"],
  // A comma inside quotes is not a list, and auth-params are not schemes.
  ['Proxy-Authenticate: Digest realm="a, b", nonce="x, NTLM", qop=auth, Negotiate', "a Digest or Negotiate login"],
  // "a Unix", as "a user": only NTLM is said letter by letter among the names honk knows.
  ["Proxy-Authenticate: Unix", "a Unix login"],
])("a proxy that offers no Basic login, as in %p, wants %p, with or without a login in the URL (#538)", async (headers, wants) => {
  const text = `the proxy wants ${wants}${NTLM_HELPER}`;
  expect(await loginFailure(headers, "alice:s3cret@")).toBe(text);
  expect(await loginFailure(headers)).toBe(text);
});

test.each([
  'Proxy-Authenticate: NTLM\r\nProxy-Authenticate: Basic realm="squid"',
  'Proxy-Authenticate: Negotiate, basic realm="a, NTLM"',
  // An old-style folded header: a line that starts with a space goes on (RFC 9112, section 5.2).
  'Proxy-Authenticate: NTLM,\r\n Basic realm="squid"',
])("a proxy that also offers Basic, as in %p, keeps the user name and password messages", async (headers) => {
  expect(await loginFailure(headers, "alice:nope@")).toBe("the proxy refused the user name and password");
  expect(await loginFailure(headers)).toBe("the proxy wants a user name and password: put them in the proxy URL");
});

test("the schemes a proxy names are cut at 60 characters: they come from the network", async () => {
  expect(await loginFailure(`Proxy-Authenticate: NTLM, ${"X".repeat(5000)}`)).toBe(`the proxy wants an NTLM or ${"X".repeat(49)}... login${NTLM_HELPER}`);
});

test("a user name with a colon is an error for an HTTP proxy: Basic login splits at the first colon", () => {
  expect(parseProxyUrl("http://a%3Ab:pw@proxy.example:3128")).toBe("has a user name with a colon, which an HTTP proxy can't take");
  expect(parseProxyUrl("http://alice:p%3Aw@proxy.example:3128")).toMatchObject({ username: "alice", password: "p:w" });
});

test("an HTTP proxy has none of SOCKS5's login rules: no made-up user name (#485), no 255-byte limit", () => {
  expect(socksProxy("http://127.0.0.1:3128", "libera").madeUpUser).toBeUndefined();
  const long = "p".repeat(300);
  expect(parseProxyUrl(`http://alice:${long}@127.0.0.1:3128`)).toMatchObject({ username: "alice", password: long });
});

async function startIrcd(tls = false): Promise<FakeIrcd> {
  const irc = await FakeIrcd.start({ tls });
  cleanup.push(() => irc.stop());
  return irc;
}

async function startProxy(opts: Parameters<typeof fakeHttpProxy>[0] = {}) {
  const proxy = await fakeHttpProxy(opts);
  cleanup.push(() => proxy.stop());
  return proxy;
}

/** open() through the proxy on `proxyPort`, with the URL's user and password if any. */
function open(t: Omit<Target, "proxy">, proxyPort: number, login = ""): Promise<Link> {
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  return tcpTransport.open({ ...t, proxy: socksProxy(`http://${login}127.0.0.1:${proxyPort}`, "fake") }, ac.signal);
}

/** NICK and USER, then the text up to the 001. */
async function register(link: Link, nick = "goose"): Promise<string> {
  link.write(`NICK ${nick}`);
  link.write(`USER ${nick} 0 * :${nick}`);
  return readUntil(link, " 001 ");
}

test("a plain connection goes through the HTTP proxy, which gets CONNECT with the host name", async () => {
  const irc = await startIrcd();
  const proxy = await startProxy();
  const link = await open({ host: "127.0.0.1", port: irc.port, tls: false }, proxy.port);
  expect(await register(link)).toContain(" 001 goose ");
  expect(proxy.requests).toEqual([{ line: `CONNECT 127.0.0.1:${irc.port} HTTP/1.1`, headers: [`Host: 127.0.0.1:${irc.port}`] }]);
});

test("TLS goes through the HTTP proxy, and the certificate is checked with the IRC server; a pin works too", async () => {
  const irc = await startIrcd(true);
  const proxy = await startProxy();
  const t = { host: "localhost", port: irc.port, tls: true } as const;
  const ca = readFileSync(irc.certPath!, "utf-8");
  expect(await register(await open({ ...t, ca }, proxy.port))).toContain(" 001 goose ");
  expect(isCertError(await open(t, proxy.port).catch((x: unknown) => x))).toBe(true);
  expect(await register(await open({ ...t, fingerprint: irc.certFingerprint! }, proxy.port), "gander")).toContain(" 001 gander ");
  expect(proxy.requests.map((r) => r.line)).toEqual(Array(3).fill(`CONNECT localhost:${irc.port} HTTP/1.1`));
});

test("a user and password in the URL log in to the proxy (Basic); a wrong or missing one is a clear error", async () => {
  const irc = await startIrcd();
  const proxy = await startProxy({ auth: { user: "alice", password: "s@cret" } });
  const t = { host: "127.0.0.1", port: irc.port, tls: false } as const;
  expect(await register(await open(t, proxy.port, "alice:s%40cret@"))).toContain(" 001 goose ");
  expect(proxy.requests[0]!.headers).toContain(`Proxy-Authorization: Basic ${Buffer.from("alice:s@cret").toString("base64")}`);
  const wrong = await open(t, proxy.port, "alice:nope@").catch((x: unknown) => x);
  expect((wrong as Error).message).toBe("the proxy refused the user name and password");
  expect(errorCode(wrong)).toBe(PROXY_ERROR);
  const none = await open(t, proxy.port).catch((x: unknown) => x);
  expect((none as Error).message).toBe("the proxy wants a user name and password: put them in the proxy URL");
  // No made-up user name (#485): that is for Tor's circuits.
  expect(proxy.requests.at(-1)!.headers).toEqual([`Host: 127.0.0.1:${irc.port}`]);
});

test.each([
  ["HTTP/1.1 403 Forbidden", "the proxy's rules do not allow this connection (HTTP 403). Many HTTP proxies, such as Squid, allow CONNECT only to port 443"],
  ["HTTP/1.0 405 Method Not Allowed", "the proxy does not support CONNECT (HTTP 405)"],
  ["HTTP/1.1 501 Not Implemented", "the proxy does not support CONNECT (HTTP 501)"],
  ["HTTP/1.1 502 Bad Gateway", "the proxy could not connect to the server: nothing listens on that port, the server refused it, or the proxy can't find the host (HTTP 502)"],
  ["HTTP/1.1 503 Service Unavailable", "the proxy could not connect to the server: nothing listens on that port, the server refused it, or the proxy can't find the host (HTTP 503)"],
  ["HTTP/1.1 504 Gateway Timeout", "the proxy's connection timed out (HTTP 504)"],
  // An answer honk has no words for: the proxy's own reason, as tinyproxy answers for a
  // server it can't reach, and Privoxy for a host it can't find. Cleaned as honk cleans
  // other text from the network (safeText.ts), and cut at 60 characters.
  ["HTTP/1.1 500 Unable to connect", "the proxy did not connect to the server (HTTP 500 Unable to connect)"],
  ["HTTP/1.1 404 No such domain", "the proxy did not connect to the server (HTTP 404 No such domain)"],
  ["HTTP/1.1 418 \x1b]52;c;aGk=\x07I'm a \u202eteapot", "the proxy did not connect to the server (HTTP 418 ]52;c;aGk=I'm a teapot)"],
  [`HTTP/1.1 599 ${"x".repeat(100)}`, `the proxy did not connect to the server (HTTP 599 ${"x".repeat(57)}...)`],
  ["HTTP/1.1 599", "the proxy did not connect to the server (HTTP 599)"],
  ["SSH-2.0-OpenSSH_9.6", "the proxy does not speak HTTP"],
  ["HTTP/1.1 2000 OK", "the proxy does not speak HTTP"],
])("a proxy that answers %p gives the error %p, and honk does not connect straight", async (reply, text) => {
  const irc = await startIrcd();
  const proxy = await startProxy({ reply });
  const e = await open({ host: "127.0.0.1", port: irc.port, tls: false }, proxy.port).catch((x: unknown) => x);
  expect((e as Error).message).toBe(text);
  expect(errorCode(e)).toBe(PROXY_ERROR);
  await Bun.sleep(50);
  expect(irc.clientList()).toEqual([]);
});

test("an answer cut into small pieces still connects, and the server's bytes in the same packet reach the read loop", async () => {
  const irc = await startIrcd();
  const proxy = await startProxy({ split: 3, extra: ":early.example NOTICE * :sent with the 200\r\n" });
  const link = await open({ host: "127.0.0.1", port: irc.port, tls: false }, proxy.port);
  const got = await register(link);
  expect(got).toStartWith(":early.example NOTICE * :sent with the 200\r\n");
  expect(got).toContain(" 001 goose ");
});

test("an answer with no end is cut off, not read forever", async () => {
  const proxy = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: (s) => void s.write("HTTP/1.1 200 OK\r\nX: " + "a".repeat(20_000)) } });
  cleanup.push(() => proxy.stop(true));
  const e = await open({ host: "127.0.0.1", port: 6667, tls: false }, proxy.port).catch((x: unknown) => x);
  expect((e as Error).message).toBe("the proxy's answer is too long");
  expect(errorCode(e)).toBe(PROXY_ERROR);
});

test("a host with a space or a line break never reaches the proxy: it would add lines to the request", async () => {
  const proxy = await startProxy();
  for (const host of ["irc.example.org\r\nX-Evil: 1", "irc example.org"]) {
    const e = await open({ host, port: 6667, tls: false }, proxy.port).catch((x: unknown) => x);
    expect((e as Error).message).toBe(`the host name can't go to an HTTP proxy: ${JSON.stringify(host)}`);
    expect(errorCode(e)).toBe(PROXY_ERROR);
  }
  expect(proxy.requests).toEqual([]);
});

test("a 403 for port 443 has no hint about port 443", async () => {
  const proxy = await startProxy({ reply: "HTTP/1.1 403 Forbidden" });
  const e = await open({ host: "irc.example.org", port: 443, tls: false }, proxy.port).catch((x: unknown) => x);
  expect((e as Error).message).toBe("the proxy's rules do not allow this connection (HTTP 403)");
});

test("a status line with no space after the code still connects, as before", async () => {
  const proxy = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: (s) => void s.write("HTTP/1.1 200Connection established\r\n\r\n") } });
  cleanup.push(() => proxy.stop(true));
  const link = await open({ host: "127.0.0.1", port: 6667, tls: false }, proxy.port);
  link.close();
});
