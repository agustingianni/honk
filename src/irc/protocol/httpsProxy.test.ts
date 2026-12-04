import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import tls from "node:tls";
import { FakeIrcd } from "../../../dev/fakeircd/server.ts";
import { makeSelfSignedCert } from "../../../dev/fakeircd/testing.ts";
import { fakeHttpProxy } from "./fakeHttpProxy.ts";
import { PROXY_CERT_REJECTED } from "./certErrors.ts";
import { PROXY_CLOSED_SILENTLY, PROXY_ERROR, socksProxy } from "./socks5.ts";
import { BAD_CERTS } from "./testBadCerts.ts";
import { TEST_PROXY_CERT, TEST_PROXY_KEY, trustForTest } from "./testProxyCert.ts";
import { readUntil } from "./testing.ts";
import { tempDir } from "../../testTempDir.ts";
import { ConnectTimeoutError, errorCode, ProxyCertRejected, isCertError, mayBePlainText, tcpTransport, type Link, type Target } from "./transport.ts";

/**
 * An "https://" "proxy" (#541): TLS to the proxy, CONNECT inside it, then the IRC
 * connection, TLS or plain, through the tunnel.
 */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const cert = { cert: TEST_PROXY_CERT, key: TEST_PROXY_KEY };

/** A certificate made with openssl, for a case TEST_PROXY_CERT can't show: `names`, and `extra` such as dates in the past. */
function madeCert(names: string, extra: string[] = []): { cert: string; key: string } {
  const { certPath, keyPath } = makeSelfSignedCert(tempDir("https-proxy"), "localhost", ["-addext", `subjectAltName=${names}`, ...extra]);
  return { cert: readFileSync(certPath, "utf-8"), key: readFileSync(keyPath, "utf-8") };
}

/**
 * Puts `cert` in the OS certificate store (Keychain, /etc/ssl), as a company's IT
 * does with its CA. Bun reads that store only when asked, so this fakes the answer.
 */
function inSystemStore(cert: string): void {
  const real = tls.getCACertificates;
  const spy = spyOn(tls, "getCACertificates").mockImplementation((type) => (type === "system" ? [...real("system"), cert] : real(type)));
  cleanup.push(() => spy.mockRestore());
}

async function startProxy(opts: Parameters<typeof fakeHttpProxy>[0] = {}) {
  const proxy = await fakeHttpProxy(opts);
  cleanup.push(() => proxy.stop());
  return proxy;
}

async function startIrcd(tls = false): Promise<FakeIrcd> {
  const irc = await FakeIrcd.start({ tls });
  cleanup.push(() => irc.stop());
  return irc;
}

/** open() through the https proxy at `url`, such as "https://localhost:1234". */
function open(t: Omit<Target, "proxy">, url: string): Promise<Link> {
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  return tcpTransport.open({ ...t, proxy: socksProxy(url, "fake") }, ac.signal);
}

/** NICK and USER, then the text up to the 001. */
async function register(link: Link, nick = "goose"): Promise<string> {
  link.write(`NICK ${nick}`);
  link.write(`USER ${nick} 0 * :${nick}`);
  return readUntil(link, " 001 ");
}

test("TLS IRC goes through an https proxy the system trusts, with CONNECT inside the proxy's TLS", async () => {
  trustForTest(cert.cert);
  const irc = await startIrcd(true);
  const proxy = await startProxy({ tls: cert });
  const ca = readFileSync(irc.certPath!, "utf-8");
  const link = await open({ host: "localhost", port: irc.port, tls: true, ca }, `https://localhost:${proxy.port}`);
  expect(await register(link)).toContain(" 001 goose ");
  expect(proxy.requests.map((r) => r.line)).toEqual([`CONNECT localhost:${irc.port} HTTP/1.1`]);
});

test("a proxy certificate the system does not trust is the proxy's own error, never the IRC server's", async () => {
  const irc = await startIrcd();
  const proxy = await startProxy({ tls: cert });
  const e = await open({ host: "127.0.0.1", port: irc.port, tls: false }, `https://127.0.0.1:${proxy.port}`).catch((x: unknown) => x);
  expect((e as Error).message).toBe(`the certificate of the proxy 127.0.0.1:${proxy.port} was rejected: DEPTH_ZERO_SELF_SIGNED_CERT`);
  expect(e).toBeInstanceOf(ProxyCertRejected);
  expect(e).toMatchObject({ code: PROXY_CERT_REJECTED, host: "127.0.0.1", port: proxy.port, certCode: "DEPTH_ZERO_SELF_SIGNED_CERT" });
  expect(isCertError(e)).toBe(false);
  expect(proxy.requests).toEqual([]);
});

test("an IRC certificate nobody trusts, inside a trusted https proxy, is today's server certificate error", async () => {
  trustForTest(cert.cert);
  const irc = await startIrcd(true);
  const proxy = await startProxy({ tls: cert });
  const e = await open({ host: "localhost", port: irc.port, tls: true }, `https://localhost:${proxy.port}`).catch((x: unknown) => x);
  expect(errorCode(e)).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
  expect(isCertError(e)).toBe(true);
});

test("plain IRC goes through the https proxy, and the Basic login goes inside the proxy's TLS", async () => {
  trustForTest(cert.cert);
  const irc = await startIrcd();
  const proxy = await startProxy({ tls: cert, auth: { user: "alice", password: "s3cret" } });
  const link = await open({ host: "127.0.0.1", port: irc.port, tls: false }, `https://alice:s3cret@127.0.0.1:${proxy.port}`);
  expect(await register(link)).toContain(" 001 goose ");
  expect(proxy.requests[0]!.headers).toContain(`Proxy-Authorization: Basic ${Buffer.from("alice:s3cret").toString("base64")}`);
  const none = await open({ host: "127.0.0.1", port: irc.port, tls: false }, `https://127.0.0.1:${proxy.port}`).catch((x: unknown) => x);
  expect((none as Error).message).toBe("the proxy wants a user name and password: put them in the proxy URL");
});

test("a refusal from the https proxy has the same text as from an http one", async () => {
  trustForTest(cert.cert);
  const proxy = await startProxy({ tls: cert, reply: "HTTP/1.1 403 Forbidden" });
  const e = await open({ host: "irc.example.org", port: 6697, tls: true }, `https://localhost:${proxy.port}`).catch((x: unknown) => x);
  expect((e as Error).message).toBe(
    "the proxy's rules do not allow this connection (HTTP 403). Many HTTP proxies, such as Squid, allow CONNECT only to port 443",
  );
  expect(errorCode(e)).toBe(PROXY_ERROR);
});

test.each([false, true])("a server that hangs up before it says anything, TLS %p: the proxy may not reach it (#490)", async (secure) => {
  trustForTest(cert.cert);
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open: (s) => void (secure ? undefined : s.end()), data: (s) => void s.end() } });
  cleanup.push(() => server.stop(true));
  const proxy = await startProxy({ tls: cert });
  const link = open({ host: "127.0.0.1", port: server.port, tls: secure }, `https://localhost:${proxy.port}`);
  if (secure) {
    const e = await link.catch((x: unknown) => x);
    expect((e as Error).message).toBe(PROXY_CLOSED_SILENTLY);
    return;
  }
  // Plain text: the link opens, and Session's silentProxy reads the empty end.
  const chunks: Uint8Array[] = [];
  for await (const c of (await link).chunks()) chunks.push(c);
  expect(chunks).toEqual([]);
});

test("https:// to a proxy that speaks only plain HTTP says so, as Squid answers a TLS hello with a 400", async () => {
  const squid = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: (s) => void s.end("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n") } });
  cleanup.push(() => squid.stop(true));
  const e = await open({ host: "127.0.0.1", port: 6667, tls: false }, `https://127.0.0.1:${squid.port}`).catch((x: unknown) => x);
  expect((e as Error).message).toBe(`the proxy 127.0.0.1:${squid.port} does not speak TLS: if its URL should start with "http://", change "proxy"`);
  expect(errorCode(e)).toBe(PROXY_ERROR);
});

test("a connect timeout in the TLS handshake with the proxy is the proxy's error, so Session does not probe the IRC port", async () => {
  const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => {} } });
  cleanup.push(() => silent.stop(true));
  const ac = new AbortController();
  const t = { host: "127.0.0.1", port: 6697, tls: true, proxy: socksProxy(`https://127.0.0.1:${silent.port}`, "fake") };
  const opening = tcpTransport.open(t, ac.signal).catch((x: unknown) => x);
  await Bun.sleep(50);
  ac.abort(new ConnectTimeoutError("connect timed out after 30 s"));
  const e = await opening;
  expect((e as Error).message).toBe(`the proxy 127.0.0.1:${silent.port} took the connection but did not finish the TLS handshake`);
  expect(errorCode(e)).toBe(PROXY_ERROR);
  expect(mayBePlainText(e)).toBe(false);
});

test("a proxy whose CA is only in the OS store is trusted, as a company proxy is (#541)", async () => {
  inSystemStore(cert.cert);
  const irc = await startIrcd();
  const proxy = await startProxy({ tls: cert });
  const link = await open({ host: "127.0.0.1", port: irc.port, tls: false }, `https://localhost:${proxy.port}`);
  expect(await register(link)).toContain(" 001 goose ");
});

test("honk adds the OS store only to the proxy's check, not to the IRC server's inside it", async () => {
  trustForTest(cert.cert);
  const irc = await startIrcd(true);
  inSystemStore(readFileSync(irc.certPath!, "utf-8"));
  const proxy = await startProxy({ tls: cert });
  const e = await open({ host: "localhost", port: irc.port, tls: true }, `https://localhost:${proxy.port}`).catch((x: unknown) => x);
  expect(errorCode(e)).toBe("DEPTH_ZERO_SELF_SIGNED_CERT");
});

test("a trusted proxy certificate for another name gives the names it is for", async () => {
  const named = madeCert("DNS:localhost");
  trustForTest(named.cert);
  const proxy = await startProxy({ tls: named });
  const e = await open({ host: "127.0.0.1", port: 6667, tls: false }, `https://127.0.0.1:${proxy.port}`).catch((x: unknown) => x);
  expect(e).toMatchObject({ code: PROXY_CERT_REJECTED, certCode: "ERR_TLS_CERT_ALTNAME_INVALID", names: ["localhost"] });
});

test("an expired proxy certificate is the proxy's certificate error too", async () => {
  const expired = madeCert("DNS:localhost,IP:127.0.0.1", ["-not_before", "20200101000000Z", "-not_after", "20200102000000Z"]);
  trustForTest(expired.cert);
  const proxy = await startProxy({ tls: expired });
  const e = await open({ host: "127.0.0.1", port: 6667, tls: false }, `https://localhost:${proxy.port}`).catch((x: unknown) => x);
  expect(e).toMatchObject({ code: PROXY_CERT_REJECTED, host: "localhost", certCode: "CERT_HAS_EXPIRED" });
});

test("an OS store that can't be read leaves Bun's list and NODE_EXTRA_CA_CERTS, so the proxy still works", async () => {
  trustForTest(cert.cert);
  const real = tls.getCACertificates;
  const spy = spyOn(tls, "getCACertificates").mockImplementation((type) => {
    if (type === "system") throw new Error("the Keychain is locked");
    return real(type);
  });
  cleanup.push(() => spy.mockRestore());
  const irc = await startIrcd();
  const proxy = await startProxy({ tls: cert });
  const link = await open({ host: "127.0.0.1", port: irc.port, tls: false }, `https://localhost:${proxy.port}`);
  expect(await register(link)).toContain(" 001 goose ");
});

test("a proxy certificate a trusted authority signed but built wrong is the proxy's error too, which stops", async () => {
  const bad = BAD_CERTS.INVALID_PURPOSE;
  trustForTest(bad.ca);
  const proxy = await startProxy({ tls: bad });
  const e = await open({ host: "127.0.0.1", port: 6667, tls: false }, `https://localhost:${proxy.port}`).catch((x: unknown) => x);
  expect(e).toMatchObject({ code: PROXY_CERT_REJECTED, certCode: "INVALID_PURPOSE" });
});
