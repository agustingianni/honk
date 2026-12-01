import { expect, test } from "bun:test";
import { TLS_HANDSHAKE_TIMEOUT } from "./certErrors.ts";
import { certNames, ConnectTimeoutError, errorCode, mayBePlainText, tcpTransport } from "./transport.ts";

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
    await Promise.race([serverClosed, Bun.sleep(3000)]);
    expect(got.endsWith("QUIT :bye\r\n")).toBe(true);
  } finally {
    server.stop(true);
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
