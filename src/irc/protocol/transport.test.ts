import { expect, test } from "bun:test";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { TLS_HANDSHAKE_TIMEOUT } from "./certErrors.ts";
import { certNames, ConnectTimeoutError, errorCode, mayBePlainText, tcpTransport } from "./transport.ts";
import { fakeHttpProxy } from "./fakeHttpProxy.ts";
import { fakeSocks5 } from "./fakeSocks5.ts";
import { PROXY_CLOSED_SILENTLY, PROXY_ERROR, socksProxy } from "./socks5.ts";

/**
 * Opens TLS to a port that takes the connection and never sends a byte, as a plain-text
 * ircd that waits for NICK, then aborts with `reason`: once the server got the TLS
 * hello (so TCP is up), or at once. Gives the error open() rejected with.
 */
async function abortedTls(reason: Error, when: "after hello" | "at once"): Promise<unknown> {
  let gotHello!: () => void;
  const hello = new Promise<void>((r) => (gotHello = r));
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => gotHello() } });
  try {
    const ac = new AbortController();
    const opening = tcpTransport.open({ host: "127.0.0.1", port: server.port, tls: true }, ac.signal).catch((e: unknown) => e);
    if (when === "after hello") await hello;
    ac.abort(reason);
    return await opening;
  } finally {
    server.stop(true);
  }
}

const timeout = () => new ConnectTimeoutError("connect timed out after 30 s");

test("a timeout after the server took the connection, before the TLS handshake ended, has its own code (#321)", async () => {
  const e = await abortedTls(timeout(), "after hello");
  expect(errorCode(e)).toBe(TLS_HANDSHAKE_TIMEOUT);
  expect(mayBePlainText(e)).toBe(true);
});

test("a stop during the TLS handshake is no timeout: no code (#321)", async () => {
  const e = await abortedTls(new Error("stopped by user"), "after hello");
  expect(errorCode(e)).toBeUndefined();
  expect(mayBePlainText(e)).toBe(false);
});

test("a timeout before the TCP connection is up keeps its own error, with no code (#321)", async () => {
  const e = await abortedTls(timeout(), "at once");
  expect(errorCode(e)).toBeUndefined();
  expect(mayBePlainText(e)).toBe(false);
});

test("an abort after a write still delivers the line: the QUIT behind a backlog reaches the server", async () => {
  let got = "";
  let closed!: () => void;
  const serverClosed = new Promise<void>((r) => (closed = r));
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data: (_s, d) => void (got += Buffer.from(d).toString()),
      close: () => closed(),
      error: () => closed(),
    },
  });
  try {
    const ac = new AbortController();
    const link = await tcpTransport.open({ host: "127.0.0.1", port: server.port, tls: false }, ac.signal);
    // A paste still in the socket's buffer, then what stop() does: QUIT, abort, close.
    for (let i = 0; i < 2000; i++) link.write("PRIVMSG #c :" + "x".repeat(400));
    link.write("QUIT :bye");
    ac.abort(new Error("stopped by user"));
    link.close();
    await Promise.race([serverClosed, Bun.sleep(15_000)]);
    expect(got.endsWith("QUIT :bye\r\n")).toBe(true);
  } finally {
    server.stop(true);
  }
});

test("a server that stops reading ends the link once 1 MB waits unsent, instead of holding more and more (#653)", async () => {
  // The server takes the connection and never reads, as one that floods PINGs and
  // never reads honk's PONGs.
  let peer: Socket | undefined;
  const server = createServer({ pauseOnConnect: true }, (s) => {
    peer = s;
    s.on("error", () => {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const link = await tcpTransport.open({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, tls: false }, new AbortController().signal);
    // 10 MB of PONGs: more than the kernel's buffers and the limit together.
    const pong = "PONG :" + "x".repeat(500);
    for (let i = 0; i < 20_000; i++) link.write(pong);
    // A bounded wait, so a link that never ends fails the test and still runs `finally`.
    const ended = (async () => {
      for await (const _ of link.chunks());
    })();
    await expect(Promise.race([ended, Bun.sleep(3000)])).rejects.toThrow("the server stopped reading what honk sends");
  } finally {
    peer?.destroy();
    server.close();
  }
});

test("certNames reads the names a rejected certificate is for", () => {
  // The shape Bun gives for ERR_TLS_CERT_ALTNAME_INVALID: the certificate on the error.
  const e = Object.assign(new Error("Hostname/IP does not match certificate's altnames"), {
    code: "ERR_TLS_CERT_ALTNAME_INVALID",
    cert: { subjectaltname: "DNS:ircs.overthewire.org, DNS:*.ircs.overthewire.org, IP Address:192.0.2.5, email:x@y" },
  });
  expect(certNames(e)).toEqual(["ircs.overthewire.org", "*.ircs.overthewire.org", "192.0.2.5"]);
  expect(certNames(new Error("no cert"))).toEqual([]);
  // Bun quotes odd names as JSON: a comma is decoded, a control character is left out.
  const odd = { cert: { subjectaltname: 'DNS:"a\\u002c DNS:evil.test", DNS:"b\\u001b[31mred", DNS:ok.test' } };
  expect(certNames(odd)).toEqual(["a, DNS:evil.test", "ok.test"]);
  // No subjectAltName: the subject CN, which node:tls checks then.
  expect(certNames({ cert: { subject: { CN: "only.cn.test" } } })).toEqual(["only.cn.test"]);
  expect(certNames(undefined)).toEqual([]);
});

/**
 * What a server does with the TLS hello: hang up, answer in plain text as an ircd does,
 * or send the start of a TLS record and then reset.
 */
type Answer = "hang up" | "plain text" | "tls bytes, then reset";

/** The error of a TLS open() to a server that does `answer`, straight or through a SOCKS5 or HTTP proxy (#516). */
async function tlsError(answer: Answer, via: "straight" | "proxy" | "http proxy"): Promise<unknown> {
  const server = createServer((s) => {
    s.on("error", () => {});
    s.once("data", () => {
      if (answer === "hang up") s.end();
      else if (answer === "plain text") s.write(":irc.example.org NOTICE * :*** Looking up your hostname\r\n");
      else s.write(Buffer.from([0x16, 3, 3, 0, 40]), () => setTimeout(() => s.resetAndDestroy(), 20));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const [scheme, proxy] = via === "proxy" ? ["socks5", await fakeSocks5()] : via === "http proxy" ? ["http", await fakeHttpProxy()] : [];
  try {
    const port = (server.address() as AddressInfo).port;
    const t = { host: "127.0.0.1", port, tls: true, ...(proxy ? { proxy: socksProxy(`${scheme}://127.0.0.1:${proxy.port}`, "fake") } : {}) };
    return await tcpTransport.open(t, new AbortController().signal).then(
      (link) => (link.close(), new Error("connected")),
      (e: unknown) => e,
    );
  } finally {
    server.close();
    await proxy?.stop();
  }
}

test.each([
  // Session probes the port in plain text, and may say "no TLS".
  { answer: "hang up", via: "straight", code: "ECONNRESET", plain: true },
  // The server's bytes came through, so the proxy did connect (#490).
  { answer: "plain text", via: "proxy", code: "ERR_SSL_WRONG_VERSION_NUMBER", plain: true },
  { answer: "tls bytes, then reset", via: "proxy", code: "ECONNRESET", plain: true },
  // Nothing from the server: the proxy may not reach it, and a probe would go the same way (#490).
  { answer: "hang up", via: "proxy", code: PROXY_ERROR, plain: false },
  // The same through an HTTP proxy (#516).
  { answer: "plain text", via: "http proxy", code: "ERR_SSL_WRONG_VERSION_NUMBER", plain: true },
  { answer: "tls bytes, then reset", via: "http proxy", code: "ECONNRESET", plain: true },
  { answer: "hang up", via: "http proxy", code: PROXY_ERROR, plain: false },
] as const)("a TLS server that does '$answer', $via: $code", async ({ answer, via, code, plain }) => {
  const e = await tlsError(answer, via);
  expect(errorCode(e)).toBe(code);
  expect(mayBePlainText(e)).toBe(plain);
  if (code === PROXY_ERROR) expect((e as Error).message).toBe(PROXY_CLOSED_SILENTLY);
});
