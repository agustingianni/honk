import { afterEach, expect, test } from "bun:test";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import type { CertError } from "./protocol/certErrors.ts";
import { describeEnd } from "./replies.ts";
import { fakeHttpProxy } from "./protocol/fakeHttpProxy.ts";
import { TEST_PROXY_CERT, TEST_PROXY_KEY } from "./protocol/testProxyCert.ts";
import { findBuffer } from "./buffers.ts";

/** An "https://" "proxy" (#541) whose certificate the system does not trust: honk stops, and says why. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

test.each([false, true])("an untrusted proxy certificate stops the reconnects, with its own text and no /trust (IRC TLS %p)", async (tls) => {
  const proxy = await fakeHttpProxy({ tls: { cert: TEST_PROXY_CERT, key: TEST_PROXY_KEY } });
  cleanup.push(() => proxy.stop());
  const irc = await FakeIrcd.start({ tls });
  cleanup.push(() => irc.stop());
  const m = new IrcManager({ protocol: FAST_RECONNECT, settings: { proxy: `https://localhost:${proxy.port}` } });
  cleanup.push(() => m.disconnectAll());
  m.addServer({ id: "fake", host: "127.0.0.1", port: irc.port, tls, nick: "goose" });
  const status = () => findBuffer(m.getSnapshot().servers.find((s) => s.id === "fake"), STATUS_BUFFER)?.messages.map((x) => x.text) ?? [];
  const rejected = () => status().find((t) => t.includes("was rejected")) ?? "";
  await until(() => rejected() !== "");
  expect(rejected()).toBe(
    `Connection problem with 127.0.0.1:${irc.port}: the certificate of the proxy localhost:${proxy.port} was rejected: DEPTH_ZERO_SELF_SIGNED_CERT. ` +
      "honk trusts only proxy certificates your system trusts: add the proxy's CA to the system, or set NODE_EXTRA_CA_CERTS.\n" +
      "honk stopped reconnecting.\n" +
      "After you add the CA, start honk again.\n" +
      "If the network was in the way for a while, such as a hotel's login page, type:\n" +
      "  /connect",
  );
  // "error" means honk planned no retry: a planned one shows as "reconnecting", with reconnectInfo.
  await until(() => m.getSnapshot().servers.find((s) => s.id === "fake")?.status === "error");
  expect(proxy.connections()).toBe(1);
  expect(irc.clientList()).toEqual([]);
});

test("the stop message's advice follows the certificate problem: a CA, the name in the URL, or the proxy's own", () => {
  const at = { host: "irc.example.org", port: 6697 };
  const end = (certCode: CertError, names?: string[]) =>
    describeEnd({ why: "x", code: "ERR_TLS_PROXY_CERT_REJECTED", fatal: { code: "proxy-cert", host: "10.0.0.2", port: 443, certCode, ...(names ? { names } : {}) } }, at);
  expect(end("ERR_TLS_CERT_ALTNAME_INVALID", ["proxy.example", "x".repeat(500)])).toBe(
    `Connection problem with irc.example.org:6697: the certificate of the proxy 10.0.0.2:443 was rejected: it is for proxy.example or ${"x".repeat(100)}..., not 10.0.0.2.\n` +
      "honk stopped reconnecting.\n" +
      'Write the name it is for in "proxy" in your config, then start honk again.',
  );
  expect(end("CERT_HAS_EXPIRED")).toBe(
    "Connection problem with irc.example.org:6697: the certificate of the proxy 10.0.0.2:443 was rejected: it has expired.\n" +
      "honk stopped reconnecting.\n" +
      "Whoever runs the proxy must give it a valid certificate. To try again, type:\n  /connect",
  );
});
