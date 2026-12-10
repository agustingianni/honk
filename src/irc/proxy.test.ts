import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import { readConfigServers } from "../config.ts";
import { tempDir } from "../testTempDir.ts";
import type { ServerConfig } from "../types.ts";
import { IrcManager, NO_CLIENT_CHANGES } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { fakeHttpProxy } from "./protocol/fakeHttpProxy.ts";
import { fakeSocks5 } from "./protocol/fakeSocks5.ts";
import { PROXY_CLOSED_SILENTLY } from "./protocol/socks5.ts";
import { channelsEntry } from "../configServers.ts";
import { findBuffer } from "./buffers.ts";

/** The "proxy" config key (#377): which proxy each server's connection goes through. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup(proxies: Parameters<typeof fakeSocks5>[0][], ircd: Parameters<typeof FakeIrcd.start>[0] = {}) {
  const irc = await FakeIrcd.start(ircd);
  cleanup.push(() => irc.stop());
  const started = await Promise.all(proxies.map((p) => fakeSocks5(p)));
  for (const p of started) cleanup.push(() => p.stop());
  const server = (extra: Partial<ServerConfig> = {}): ServerConfig => ({ id: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", ...extra });
  return { irc, proxies: started, server, url: (i: number) => `socks5h://127.0.0.1:${started[i]!.port}` };
}

function manager(options: ConstructorParameters<typeof IrcManager>[0]): IrcManager {
  const m = new IrcManager(options);
  cleanup.push(() => m.disconnectAll());
  return m;
}

const status = (m: IrcManager) => findBuffer(m.getSnapshot().servers.find((s) => s.id === "fake"), STATUS_BUFFER)?.messages.map((x) => x.text) ?? [];

test("the top-level proxy carries a server without its own, also one added with /connect", async () => {
  const { irc, proxies, server, url } = await setup([{}]);
  const m = manager({ settings: { proxy: url(0) } });
  m.addServer(server(), [], {}, "new");
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies[0]!.requests).toEqual([{ kind: "ip", host: "127.0.0.1", port: irc.port }]);
});

test("a server's own proxy wins over the top-level one", async () => {
  const { irc, proxies, server, url } = await setup([{}, {}]);
  const m = manager({ settings: { proxy: url(0) } });
  m.addServer(server({ proxy: url(1) }));
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies.map((p) => p.requests.length)).toEqual([0, 1]);
});

test("a proxy that refuses shows a clear error, and honk never connects straight to the server", async () => {
  const { irc, server, url } = await setup([{ reply: 5 }]);
  const m = manager({ settings: { proxy: url(0) } });
  m.addServer(server());
  await until(() => status(m).some((t) => t.includes("the proxy refused the connection")));
  expect(irc.clientList()).toEqual([]);
});

test("an http:// proxy carries the connection; one that refuses shows why in *status (#516)", async () => {
  const irc = await FakeIrcd.start();
  cleanup.push(() => irc.stop());
  const open = await fakeHttpProxy();
  const squid = await fakeHttpProxy({ reply: "HTTP/1.1 403 Forbidden" });
  cleanup.push(() => open.stop(), () => squid.stop());
  const m = manager({ settings: { proxy: `http://127.0.0.1:${open.port}` } });
  m.addServer({ id: "fake", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose" });
  await until(() => irc.clientList().some((c) => c.registered));
  expect(open.requests.map((r) => r.line)).toEqual([`CONNECT 127.0.0.1:${irc.port} HTTP/1.1`]);

  const refused = manager({ settings: { proxy: `http://127.0.0.1:${squid.port}` } });
  refused.addServer({ id: "fake", host: "irc.example.org", port: 6697, tls: true, nick: "gander" });
  await until(() => status(refused).some((t) => t.startsWith("Connection problem")));
  expect(status(refused)).toContain(
    "Connection problem with irc.example.org:6697: the proxy's rules do not allow this connection (HTTP 403). Many HTTP proxies, such as Squid, allow CONNECT only to port 443.",
  );
  expect(squid.requests.map((r) => r.line)).toEqual(["CONNECT irc.example.org:6697 HTTP/1.1"]);
});

/**
 * A proxy that says "connected" to any CONNECT, and closes before a byte from the server,
 * as shadowsocks, xray and 3proxy do for a closed port. The HTTP one answers the first
 * bytes with a 200 (#516). The SOCKS5 one goes by the bytes so far, as a chunk may hold
 * part of a request: the greeting (version 5, the number of methods, the methods), then
 * the CONNECT.
 */
function optimisticProxy(kind: "socks5h" | "http") {
  if (kind === "http") {
    const proxy = { url: "", connects: 0 };
    const listener = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data: (s) => void (proxy.connects++, s.end("HTTP/1.1 200 Connection established\r\n\r\n")) },
    });
    cleanup.push(() => listener.stop(true));
    proxy.url = `http://127.0.0.1:${listener.port}`;
    return proxy;
  }
  const proxy = { url: "", connects: 0 };
  const listener = Bun.listen<{ got: Buffer }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (s) => void (s.data = { got: Buffer.alloc(0) }),
      data: (s, d) => {
        const before = s.data.got.length;
        s.data.got = Buffer.concat([s.data.got, d]);
        const got = s.data.got.length;
        // The greeting: version, the number of methods, then the methods.
        const hello = got >= 2 ? 2 + s.data.got[1]! : Infinity;
        if (before < hello && got >= hello) s.write(new Uint8Array([5, 0]));
        if (before <= hello && got > hello) {
          proxy.connects++;
          s.end(new Uint8Array([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        }
      },
    },
  });
  cleanup.push(() => listener.stop(true));
  proxy.url = `socks5h://127.0.0.1:${listener.port}`;
  return proxy;
}

test.each([
  { tls: false, port: 6668, kind: "socks5h" },
  { tls: true, port: 6698, kind: "socks5h" },
  { tls: false, port: 6668, kind: "http" },
  { tls: true, port: 6698, kind: "http" },
] as const)("a $kind proxy that says connected and then closes is named in the error, with no plain-text probe (tls: $tls, #490)", async ({ tls, port, kind }) => {
  const proxy = optimisticProxy(kind);
  const m = manager({ settings: { proxy: proxy.url } });
  m.addServer({ id: "fake", host: "irc.example.org", port, tls, nick: "goose" });
  await until(() => status(m).some((t) => t.startsWith("Connection problem") || t.includes("closed the connection")));
  expect(status(m)).toContain(`Connection problem with irc.example.org:${port}: ${PROXY_CLOSED_SILENTLY}.`);
  // One attempt, one CONNECT: no probe in plain text through the same proxy.
  expect(proxy.connects).toBe(1);
});

test("a TLS server behind a working proxy connects", async () => {
  const { irc, proxies, server, url } = await setup([{}], { tls: true });
  const m = manager({ settings: { proxy: url(0) } });
  m.addServer(server({ tls: true, tlsFingerprint: irc.certFingerprint! }));
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies[0]!.requests).toHaveLength(1);
});

test("/reload with a new top-level proxy connects again through it, also a server added with /connect", async () => {
  const { irc, proxies, server, url } = await setup([{}, {}]);
  const configPath = join(tempDir("proxy-reload"), "config.json");
  const file = (proxy: string) => writeFileSync(configPath, JSON.stringify({ proxy, servers: [{ ...server(), id: "file" }] }));
  file(url(0));
  const m = manager({ configPath, settings: { proxy: url(0) } });
  for (const s of readConfigServers(configPath)) m.addServer(s);
  m.addServer(server({ id: "added", port: irc.port }), [], {}, "new");
  await until(() => irc.clientList().filter((c) => c.registered).length === 2);
  expect(proxies.map((p) => p.requests.length)).toEqual([2, 0]);

  file(url(1));
  expect(m.reloadConfig(NO_CLIENT_CHANGES).lines[0]?.text).toContain("reconnected");
  await until(() => proxies[1]!.requests.length === 2);
  // Nothing changed for the file's server but the top-level proxy, and nothing at all for "added".
  expect(m.reloadConfig(NO_CLIENT_CHANGES).lines[0]?.text).toContain("Nothing changed in");
});

test("through a proxy, honk can't tell where the server is: a password without TLS waits, also for 127.0.0.1", async () => {
  const { irc, server, url } = await setup([{}]);
  const m = manager({ settings: { proxy: url(0) } });
  m.addServer(server({ password: "hunter2", authMethod: "sasl" }));
  await until(() => status(m).some((t) => t.startsWith("Not logging in to 127.0.0.1")));
  expect(irc.received.some((l) => l.raw.includes("AUTHENTICATE") || l.raw.includes("hunter2"))).toBe(false);
  // Both on loopback, as with ssh -D to a bouncer: the message says why the key is safe there (#475).
  expect(status(m).find((t) => t.startsWith("Not logging in"))).toContain("such as ssh -D, 127.0.0.1 is the far machine's own loopback");
});

test("through a proxy on this machine, allowPlaintextPassword still logs in to a loopback host: only the message changed (#475)", async () => {
  const { irc, server, url } = await setup([{}]);
  const m = manager({ settings: { proxy: url(0) } });
  m.addServer(server({ serverPassword: "hunter2", allowPlaintextPassword: true }));
  await until(() => irc.received.some((l) => l.raw === "PASS hunter2"));
  expect(status(m).some((t) => t.startsWith("Not logging in"))).toBe(false);
});

test("/reload after /trust: a new channel alone needs no new connection", async () => {
  const irc = await FakeIrcd.start({ tls: true });
  cleanup.push(() => irc.stop());
  const configPath = join(tempDir("proxy-trust"), "config.json");
  const entry = (channels: string[]) => ({ id: "file", host: "localhost", port: irc.port, tls: true, nick: "goose", channels: channelsEntry(channels) });
  writeFileSync(configPath, JSON.stringify({ servers: [entry([])] }));
  const m = manager({ configPath, protocol: { ca: readFileSync(irc.certPath!, "utf-8") } });
  for (const s of readConfigServers(configPath)) m.addServer(s);
  await until(() => irc.clientList().some((c) => c.registered));
  expect(m.trust("file", irc.certFingerprint!).kind).toBe("set");
  writeFileSync(configPath, JSON.stringify({ servers: [entry(["#honk"])] }));
  // "file" until the server names its network "FakeNet": either is fine, a reconnect is not.
  expect(m.reloadConfig(NO_CLIENT_CHANGES).lines[0]?.text).toMatch(/: updated (file|FakeNet)\.$/);
});

test("/reload with a new top-level proxy leaves a disconnected server alone", async () => {
  const { irc, server, url } = await setup([{}, {}]);
  const configPath = join(tempDir("proxy-off"), "config.json");
  const file = (proxy: string) => writeFileSync(configPath, JSON.stringify({ proxy, servers: [{ ...server(), id: "file" }] }));
  file(url(0));
  const m = manager({ configPath, settings: { proxy: url(0) } });
  for (const s of readConfigServers(configPath)) m.addServer(s);
  await until(() => irc.clientList().some((c) => c.registered));
  m.disconnectServer("file");
  file(url(1));
  // Only the setting changes: the server stays disconnected, with no "reconnected".
  expect(m.reloadConfig(NO_CLIENT_CHANGES).lines[0]?.text).toBe(`Reloaded ${configPath}: changed "proxy".`);
});

test("without a user name in the proxy URL, each server sends its own, so Tor gives each its own circuit (#485)", async () => {
  const { irc, proxies, server, url } = await setup([{ auth: "any" }]);
  const m = manager({ settings: { proxy: url(0) } });
  m.addServer(server({ id: "libera" }));
  m.addServer(server({ id: "oftc" }));
  await until(() => irc.clientList().filter((c) => c.registered).length === 2);
  expect(proxies[0]!.requests.map((r) => r.auth?.user).sort()).toEqual(["honk-libera", "honk-oftc"]);
});

test("a proxy that refuses the made-up user name gets no login on the next attempt (#485)", async () => {
  const { irc, proxies, server, url } = await setup([{ auth: { user: "alice", password: "pw", orNone: true } }]);
  const m = manager({ settings: { proxy: url(0) }, protocol: FAST_RECONNECT });
  m.addServer(server());
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies[0]!.greetings).toEqual([[0, 2], [0]]);
  expect(status(m).some((t) => t.includes("the proxy refused honk's own user name honk-fake"))).toBe(true);
});

test("a proxy that closes the connection on the made-up user name, with no status, also gets no login next (#485)", async () => {
  const { irc, proxies, server, url } = await setup([{ auth: { user: "alice", password: "pw", orNone: true }, loginReply: "close" }]);
  const m = manager({ settings: { proxy: url(0) }, protocol: FAST_RECONNECT });
  m.addServer(server());
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies[0]!.greetings).toEqual([[0, 2], [0]]);
});

test("a connect timeout while the proxy reads the made-up user name keeps the name for the next attempt (#485)", async () => {
  const { proxies, server, url } = await setup([{ auth: "any", loginReply: "none" }]);
  const m = manager({ settings: { proxy: url(0) }, protocol: { timeouts: { ...FAST_RECONNECT.timeouts, connect: 100 } } });
  m.addServer(server());
  await until(() => proxies[0]!.greetings.length >= 2);
  expect(proxies[0]!.greetings.slice(0, 2)).toEqual([[0, 2], [0, 2]]);
});

test("a user name in the proxy URL is used as written (#485)", async () => {
  const { irc, proxies, server, url } = await setup([{ auth: "any" }]);
  const m = manager({ settings: { proxy: url(0).replace("//", "//alice:pw@") } });
  m.addServer(server());
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies[0]!.requests.map((r) => r.auth)).toEqual([{ user: "alice", password: "pw" }]);
});

test("an image preview goes through the server's proxy on a Tor circuit of its own, and is off for an onion server (#512)", () => {
  // Nothing listens on these ports: the servers never connect anywhere.
  const top = "socks5h://127.0.0.1:1";
  const m = manager({ settings: { proxy: top } });
  const server = (id: string, host: string, extra: Partial<ServerConfig> = {}): ServerConfig => ({ id, host, port: 6667, tls: false, nick: "goose", ...extra });
  m.addServer(server("own", "irc.test", { proxy: "socks5://127.0.0.1:2" }));
  m.addServer(server("top", "irc.test"));
  m.addServer(server("login", "irc.test", { proxy: "socks5h://alice:pw@127.0.0.1:3" }));
  m.addServer(server("tor", "abcdefgh.onion"));

  expect(m.previewRoute("own")).toEqual({ kind: "on", proxy: { host: "127.0.0.1", port: 2, resolve: "local", madeUpUser: "honk-own-images" } });
  expect(m.previewRoute("top")).toEqual({ kind: "on", proxy: { host: "127.0.0.1", port: 1, resolve: "proxy", madeUpUser: "honk-top-images" } });
  // A user name in the URL is the user's choice, kept as it is.
  expect(m.previewRoute("login")).toEqual({ kind: "on", proxy: { host: "127.0.0.1", port: 3, resolve: "proxy", username: "alice", password: "pw" } });
  expect(m.previewRoute("tor")).toEqual({
    kind: "off",
    why: "Image previews are off on this server because it is a .onion address. A preview would download the image from a normal website, and that website would see when you opened it.",
  });
  // No server, such as /preview on the welcome screen: the top-level proxy.
  expect(m.previewRoute(undefined)).toEqual({ kind: "on", proxy: { host: "127.0.0.1", port: 1, resolve: "proxy", madeUpUser: "honk-images" } });
  expect(manager({}).previewRoute(undefined)).toEqual({ kind: "on" });
});

test('a server\'s own "images": {"preview": "off"} turns previews off there only, and "click" never turns on an onion (#545)', () => {
  const m = manager({});
  const server = (id: string, host: string, extra: Partial<ServerConfig> = {}): ServerConfig => ({ id, host, port: 6667, tls: false, nick: "goose", ...extra });
  m.addServer(server("hidden", "bnc.home.example", { images: { preview: "off" } }));
  m.addServer(server("libera", "irc.libera.chat", { images: { preview: "click" } }));
  m.addServer(server("tor", "abcdefgh.onion", { images: { preview: "click" } }));

  expect(m.previewRoute("hidden")).toEqual({
    kind: "off",
    why: 'Image previews are off on this server because its config says "images": {"preview": "off"}.',
  });
  expect(m.previewRoute("libera")).toEqual({ kind: "on" });
  expect(m.previewRoute("tor")).toMatchObject({ kind: "off", why: expect.stringContaining(".onion") });
});
