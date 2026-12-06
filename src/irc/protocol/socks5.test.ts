import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FakeIrcd } from "../../../dev/fakeircd/server.ts";
import { fakeSocks5 } from "./fakeSocks5.ts";
import { ipv6Bytes, isOnion, parseProxyUrl, PROXY_ERROR, socksProxy } from "./socks5.ts";
import { readUntil } from "./testing.ts";
import { errorCode, isCertError, tcpTransport, type Link } from "./transport.ts";

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function startIrcd(tls = false): Promise<FakeIrcd> {
  const irc = await FakeIrcd.start({ tls });
  cleanup.push(() => irc.stop());
  return irc;
}

async function startProxy(opts: Parameters<typeof fakeSocks5>[0] = {}) {
  const proxy = await fakeSocks5(opts);
  cleanup.push(() => proxy.stop());
  return proxy;
}

test("a plain connection goes through the SOCKS5 proxy to the IRC server", async () => {
  const irc = await startIrcd();
  const proxy = await startProxy();
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  const link = await tcpTransport.open(
    { host: "127.0.0.1", port: irc.port, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "proxy" } },
    ac.signal,
  );
  link.write("NICK goose");
  link.write("USER goose 0 * :goose");
  expect(await readUntil(link, " 001 ")).toContain(" 001 goose ");
  expect(proxy.requests).toEqual([{ kind: "ip", host: "127.0.0.1", port: irc.port }]);
});

test("socks5h: TLS goes through the proxy, which gets the host name, and the certificate is checked with the IRC server", async () => {
  const irc = await startIrcd(true);
  const proxy = await startProxy();
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  const link = await tcpTransport.open(
    {
      host: "localhost",
      port: irc.port,
      tls: true,
      ca: readFileSync(irc.certPath!, "utf-8"),
      proxy: { host: "127.0.0.1", port: proxy.port, resolve: "proxy" },
    },
    ac.signal,
  );
  link.write("NICK goose");
  link.write("USER goose 0 * :goose");
  expect(await readUntil(link, " 001 ")).toContain(" 001 goose ");
  expect(proxy.requests).toEqual([{ kind: "name", host: "localhost", port: irc.port }]);
});

test("through the proxy, a certificate nobody trusts is still a certificate error, and a pin still works", async () => {
  const irc = await startIrcd(true);
  const proxy = await startProxy();
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  const via = { host: "127.0.0.1", port: proxy.port, resolve: "proxy" } as const;
  const e = await tcpTransport.open({ host: "localhost", port: irc.port, tls: true, proxy: via }, ac.signal).catch((x: unknown) => x);
  expect(isCertError(e)).toBe(true);
  // The fingerprint for the error text is read through the proxy too.
  expect(await tcpTransport.fingerprint!({ host: "localhost", port: irc.port, tls: true, proxy: via }, ac.signal)).toBe(irc.certFingerprint!);
  const link = await tcpTransport.open({ host: "localhost", port: irc.port, tls: true, fingerprint: irc.certFingerprint!, proxy: via }, ac.signal);
  link.write("NICK goose");
  link.write("USER goose 0 * :goose");
  expect(await readUntil(link, " 001 ")).toContain(" 001 goose ");
  expect(proxy.requests.map((r) => r.host)).toEqual(["localhost", "localhost", "localhost"]);
});

test("socks5: honk looks the host name up itself, and the proxy gets the address", async () => {
  // "localhost" may be ::1, where FakeIrcd does not listen: the proxy only says what it got.
  const proxy = await startProxy({ reply: 5 });
  const ac = new AbortController();
  await tcpTransport
    .open({ host: "localhost", port: 6667, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "local" } }, ac.signal)
    .catch(() => {});
  expect(proxy.requests).toEqual([{ kind: "ip", host: expect.stringMatching(/^(127\.0\.0\.1|0:0:0:0:0:0:0:1)$/), port: 6667 }]);
});

test("a proxy that refuses gives a clear error, and honk does not connect straight to the server", async () => {
  const irc = await startIrcd();
  const proxy = await startProxy({ reply: 5 });
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  const e = await tcpTransport
    .open({ host: "127.0.0.1", port: irc.port, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "proxy" } }, ac.signal)
    .catch((x: unknown) => x);
  expect((e as Error).message).toStartWith("the proxy refused the connection");
  expect(errorCode(e)).toBe(PROXY_ERROR);
  await Bun.sleep(50);
  expect(irc.clientList()).toEqual([]);
});

test("a user and password in the proxy URL log in to the proxy (RFC 1929); a wrong one is a clear error", async () => {
  const irc = await startIrcd();
  const proxy = await startProxy({ auth: { user: "alice", password: "s3cret" } });
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  const via = { host: "127.0.0.1", port: proxy.port, resolve: "proxy", username: "alice" } as const;
  const wrong = await tcpTransport.open({ host: "127.0.0.1", port: irc.port, tls: false, proxy: { ...via, password: "nope" } }, ac.signal).catch((x: unknown) => x);
  expect((wrong as Error).message).toBe("the proxy refused the user name and password");
  const none = await tcpTransport.open({ host: "127.0.0.1", port: irc.port, tls: false, proxy: { ...via, username: undefined } }, ac.signal).catch((x: unknown) => x);
  expect((none as Error).message).toBe("the proxy wants a user name and password: put them in the proxy URL");
  await tcpTransport.open({ host: "127.0.0.1", port: irc.port, tls: false, proxy: { ...via, password: "s3cret" } }, ac.signal);
  expect(proxy.requests).toEqual([{ kind: "ip", host: "127.0.0.1", port: irc.port, auth: { user: "alice", password: "s3cret" } }]);
});

test("a proxy where nothing listens is named in the error, and the hint says to start it", async () => {
  const irc = await startIrcd();
  // A port that was free a moment ago: nothing listens there.
  const gone = await startProxy();
  gone.stop();
  const ac = new AbortController();
  const e = await tcpTransport
    .open({ host: "127.0.0.1", port: irc.port, tls: false, proxy: { host: "127.0.0.1", port: gone.port, resolve: "proxy" } }, ac.signal)
    .catch((x: unknown) => x);
  expect((e as Error).message).toBe(`nothing listens on the proxy 127.0.0.1:${gone.port}. Check that Tor, ssh -D or your other proxy is running`);
  // Not the socket's own code: the text for ECONNREFUSED would name the IRC server.
  expect(errorCode(e)).toBe(PROXY_ERROR);
  expect(irc.clientList()).toEqual([]);
});

test("ipv6Bytes writes all 16 bytes of an IPv6 address", () => {
  expect(ipv6Bytes("::1").toString("hex")).toBe("00000000000000000000000000000001");
  expect(ipv6Bytes("2001:db8::8:1").toString("hex")).toBe("20010db8000000000000000000080001");
  expect(ipv6Bytes("::ffff:1.2.3.4").toString("hex")).toBe("00000000000000000000ffff01020304");
  expect(ipv6Bytes("fe80::1%en0").toString("hex")).toBe("fe800000000000000000000000000001");
});

test("parseProxyUrl reads socks5 and socks5h URLs, with a user and password", () => {
  expect(parseProxyUrl("socks5://127.0.0.1:9050")).toEqual({ host: "127.0.0.1", port: 9050, resolve: "local" });
  expect(parseProxyUrl("socks5h://127.0.0.1:9050")).toEqual({ host: "127.0.0.1", port: 9050, resolve: "proxy" });
  expect(parseProxyUrl("SOCKS5H://Proxy.Example")).toEqual({ host: "proxy.example", port: 1080, resolve: "proxy" });
  expect(parseProxyUrl("socks5h://[::1]:9050/")).toEqual({ host: "::1", port: 9050, resolve: "proxy" });
  expect(parseProxyUrl("socks5h://alice:s%40cret@proxy.example:1080")).toEqual({
    host: "proxy.example",
    port: 1080,
    resolve: "proxy",
    username: "alice",
    password: "s@cret",
  });
  expect(parseProxyUrl("socks5://alice@proxy.example")).toEqual({ host: "proxy.example", port: 1080, resolve: "local", username: "alice", password: "" });
});

test("parseProxyUrl reads https:// URLs: TLS to the proxy, port 443 when the URL names none (#541)", () => {
  expect(parseProxyUrl("https://proxy.example")).toEqual({ protocol: "http", tls: true, host: "proxy.example", port: 443, resolve: "proxy" });
  expect(parseProxyUrl("https://proxy.example:443")).toEqual({ protocol: "http", tls: true, host: "proxy.example", port: 443, resolve: "proxy" });
  expect(parseProxyUrl("HTTPS://alice:s3cret@Proxy.Example:8443")).toEqual({
    protocol: "http",
    tls: true,
    host: "proxy.example",
    port: 8443,
    resolve: "proxy",
    username: "alice",
    password: "s3cret",
  });
});

test("parseProxyUrl says what is wrong with a URL it can't use", () => {
  expect(parseProxyUrl("127.0.0.1:9050")).toBe("is not a URL");
  expect(parseProxyUrl("ftp://127.0.0.1:8080")).toBe('must start with "socks5://", "socks5h://", "http://" or "https://"');
  expect(parseProxyUrl("socks5://127.0.0.1:9050/tor")).toBe("must have no path, query or fragment");
  expect(parseProxyUrl("socks5://127.0.0.1:0")).toBe("must have a port from 1 to 65535");
  expect(parseProxyUrl(`socks5://${"a".repeat(256)}@h`)).toBe("has a user name or password longer than 255 bytes");
  expect(parseProxyUrl("socks5://:pw@h")).toBe("has a password but no user name");
  expect(parseProxyUrl("socks5://a%zz@h")).toBe("has a user name or password with a wrong %-escape");
});

test("a proxy that hangs up in the middle of its answer is named in the error", async () => {
  const proxy = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: (s) => void s.end() } });
  cleanup.push(() => proxy.stop(true));
  const e = await tcpTransport
    .open({ host: "127.0.0.1", port: 6667, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "proxy" } }, new AbortController().signal)
    .catch((x: unknown) => x);
  expect((e as Error).message).toBe(`the proxy 127.0.0.1:${proxy.port} closed the connection`);
  expect(errorCode(e)).toBe(PROXY_ERROR);
});

test("socks5: a host name honk can't find keeps its code, so the text names the IRC host", async () => {
  const proxy = await startProxy();
  const e = await tcpTransport
    .open({ host: "no-such-host.invalid", port: 6667, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "local" } }, new AbortController().signal)
    .catch((x: unknown) => x);
  expect(errorCode(e)).toBe("ENOTFOUND");
  expect(proxy.requests).toEqual([]);
});

test("socks5: an onion is never looked up by honk, and the error says to use socks5h", async () => {
  const proxy = await startProxy();
  const e = await tcpTransport
    .open({ host: "abcdef.onion", port: 6667, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "local" } }, new AbortController().signal)
    .catch((x: unknown) => x);
  expect((e as Error).message).toBe('only the proxy can look up the onion abcdef.onion, so "proxy" must start with "socks5h://", not "socks5://"');
  expect(errorCode(e)).toBe(PROXY_ERROR);
  expect(proxy.requests).toEqual([]);
});

test("isOnion tells an onion host from other names", () => {
  expect(["abc.onion", "irc.abc.onion", "ABC.ONION", "abc.onion."].map(isOnion)).toEqual([true, true, true, true]);
  expect(["onion", "abc.onion.example", "notonion", "127.0.0.1"].map(isOnion)).toEqual([false, false, false, false]);
});

/**
 * A proxy that answers the greeting with "no login", then any CONNECT with `reply`,
 * all in one write, and then nothing more.
 */
function scriptedProxy(reply: Buffer) {
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data: (s, d) => {
        if (d.length === 3) s.write(new Uint8Array([5, 0]));
        else s.write(new Uint8Array(reply));
      },
    },
  });
  cleanup.push(() => server.stop(true));
  return { host: "127.0.0.1", port: server.port, resolve: "proxy" } as const;
}

/**
 * A proxy that sends `bytes` as soon as honk connects, in two writes split at `at`, a
 * moment apart: the greeting's answer, the CONNECT reply and the IRC bytes, cut anywhere.
 */
function splitProxy(bytes: Buffer, at: number) {
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (s) => {
        s.write(new Uint8Array(bytes.subarray(0, at)));
        setTimeout(() => s.write(new Uint8Array(bytes.subarray(at))), 5);
      },
      data: () => {},
    },
  });
  cleanup.push(() => server.stop(true));
  return { host: "127.0.0.1", port: server.port, resolve: "proxy" } as const;
}

test("a proxy's answer cut at any byte still connects, and hands every byte after it to the read loop", async () => {
  const tail = ":irc.test NOTICE * :hi\r\n";
  // The answer to the greeting, then a CONNECT reply with a host name as its address.
  const bytes = Buffer.concat([Buffer.from([5, 0, 5, 0, 0, 3, 4]), Buffer.from("host"), Buffer.from([0, 80]), Buffer.from(tail)]);
  for (let at = 0; at <= bytes.length; at++) {
    const ac = new AbortController();
    cleanup.push(() => ac.abort());
    const link = await tcpTransport.open({ host: "irc.test", port: 6667, tls: false, proxy: splitProxy(bytes, at) }, ac.signal);
    expect(await readUntil(link, "hi\r\n")).toBe(tail);
  }
});

test("bytes from the IRC server in the same packet as the proxy's reply reach the read loop", async () => {
  const success = Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]);
  const via = scriptedProxy(Buffer.concat([success, Buffer.from(":irc.test NOTICE * :*** Looking up your hostname\r\n")]));
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  const link = await tcpTransport.open({ host: "irc.test", port: 6667, tls: false, proxy: via }, ac.signal);
  // Session attaches its reader a little later, after other awaits.
  await Bun.sleep(50);
  expect(await readUntil(link, "hostname")).toBe(":irc.test NOTICE * :*** Looking up your hostname\r\n");
});

test("Tor's onion codes (ExtendedErrors) get words; a code nobody defined shows its number", async () => {
  const refused = async (code: number) => {
    const via = scriptedProxy(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
    return ((await tcpTransport.open({ host: "abc.onion", port: 6667, tls: false, proxy: via }, new AbortController().signal).catch((x: unknown) => x)) as Error).message;
  };
  expect(await refused(0xf0)).toBe("Tor can't find the onion: it is offline, or the address is wrong");
  expect(await refused(0xf6)).toBe("the onion address is invalid: check it, letter by letter");
  expect(await refused(0xf8)).toBe("the proxy refused the connection (code 248)");
});

test("a reply with an address type honk does not know is a proxy error", async () => {
  const via = scriptedProxy(Buffer.from([5, 0, 0, 9, 1, 2, 3, 4, 5, 6, 7, 8, 9]));
  const e = await tcpTransport.open({ host: "irc.test", port: 6667, tls: false, proxy: via }, new AbortController().signal).catch((x: unknown) => x);
  expect((e as Error).message).toBe("the proxy answered with an unknown address type 9");
  expect(errorCode(e)).toBe(PROXY_ERROR);
});

test("socks5: a stop during the host lookup ends the attempt, and the proxy gets nothing", async () => {
  const proxy = await startProxy();
  const ac = new AbortController();
  const opening = tcpTransport
    .open({ host: "localhost", port: 6667, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "local" } }, ac.signal)
    .catch((x: unknown) => x);
  ac.abort(new Error("stopped by user"));
  const e = await Promise.race([opening, Bun.sleep(5000).then(() => "still open")]);
  expect((e as Error).message).toBe("stopped by user");
  await Bun.sleep(50);
  expect(proxy.requests).toEqual([]);
});

test("TLS through a proxy: a reset of the connection to the proxy ends the link, with no uncaught error", async () => {
  const irc = await startIrcd(true);
  const proxy = await startProxy();
  const ac = new AbortController();
  cleanup.push(() => ac.abort());
  const via = { host: "127.0.0.1", port: proxy.port, resolve: "proxy" } as const;
  const link = await tcpTransport.open({ host: "localhost", port: irc.port, tls: true, fingerprint: irc.certFingerprint!, proxy: via }, ac.signal);
  const reading = (async () => {
    try {
      for await (const _ of link.chunks());
      return "ended";
    } catch {
      return "error";
    }
  })();
  proxy.reset();
  expect(await Promise.race([reading, Bun.sleep(5000).then(() => "still open")])).not.toBe("still open");
});

test("a general failure says the proxy gave no reason (microsocks sends it for a host it can't find)", async () => {
  const proxy = await startProxy({ reply: 1 });
  const e = await tcpTransport
    .open({ host: "no-such-host.invalid", port: 6667, tls: false, proxy: { host: "127.0.0.1", port: proxy.port, resolve: "proxy" } }, new AbortController().signal)
    .catch((x: unknown) => x);
  expect((e as Error).message).toBe("the proxy could not connect to the server, and gave no reason (SOCKS error 1)");
});

test("socksProxy makes up a user name for each server, but never over one in the URL (#485)", () => {
  expect(socksProxy("socks5h://127.0.0.1:9050", "libera").madeUpUser).toBe("honk-libera");
  const own = socksProxy("socks5h://alice:pw@127.0.0.1:9050", "libera");
  expect([own.username, own.password, own.madeUpUser]).toEqual(["alice", "pw", undefined]);
  // RFC 1929 has one byte for the name's length: 250 letters and "honk-" are 255 bytes.
  expect(socksProxy("socks5h://127.0.0.1:9050", "a".repeat(250)).madeUpUser).toHaveLength(255);
  expect(socksProxy("socks5h://127.0.0.1:9050", "a".repeat(251)).madeUpUser).toBeUndefined();
});
