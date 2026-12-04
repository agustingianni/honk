import { afterEach, expect, test } from "bun:test";
import tls from "node:tls";
import { BAD_CERTS } from "./testBadCerts.ts";
import { errorCode, isCertError, tcpTransport } from "./transport.ts";

/**
 * A certificate that a trusted authority signed but that is still wrong: honk stops
 * reconnecting, since a retry would get the same, and says what is wrong.
 */

let cleanup: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

/** The error of a TLS open() to a server that sends `bad`'s certificate, with its CA trusted. */
async function rejection(bad: (typeof BAD_CERTS)[keyof typeof BAD_CERTS]): Promise<unknown> {
  const server = tls.createServer({ cert: bad.cert, key: bad.key }, (s) => s.end()).on("tlsClientError", () => {});
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(() => server.close());
  const port = (server.address() as { port: number }).port;
  return tcpTransport.open({ host: "127.0.0.1", port, tls: true, servername: "localhost", ca: bad.ca }, new AbortController().signal).then(
    (link) => (link.close(), new Error("connected")),
    (e: unknown) => e,
  );
}

test.each(["INVALID_PURPOSE", "PATH_LENGTH_EXCEEDED", "CERT_SIGNATURE_FAILURE"] as const)("a %s certificate is a certificate error, which stops the reconnects", async (code) => {
  const e = await rejection(BAD_CERTS[code]);
  expect(errorCode(e)).toBe(code);
  expect(isCertError(e)).toBe(true);
});
