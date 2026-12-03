import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { readConfigServers } from "../config.ts";
import { tempDir } from "../testTempDir.ts";
import type { ServerConfig } from "../types.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { fakeSocks5 } from "./protocol/fakeSocks5.ts";

/** The "proxy" config key (#377): which proxy each server's connection goes through. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

async function setup(proxies: Parameters<typeof fakeSocks5>[0][]) {
  const irc = await FakeIrcd.start({});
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

const status = (m: IrcManager) => m.getSnapshot().servers.find((s) => s.id === "fake")?.buffers[STATUS_BUFFER]?.messages.map((x) => x.text) ?? [];

test("the top-level proxy carries a server without its own, also one added with /connect", async () => {
  const { irc, proxies, server, url } = await setup([{}]);
  const m = manager({ proxy: url(0) });
  m.addServer(server(), [], {}, "new");
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies[0]!.requests).toEqual([{ kind: "ip", host: "127.0.0.1", port: irc.port }]);
});

test("a server's own proxy wins over the top-level one", async () => {
  const { irc, proxies, server, url } = await setup([{}, {}]);
  const m = manager({ proxy: url(0) });
  m.addServer(server({ proxy: url(1) }));
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxies.map((p) => p.requests.length)).toEqual([0, 1]);
});

test("a proxy that refuses shows a clear error, and honk never connects straight to the server", async () => {
  const { irc, server, url } = await setup([{ reply: 5 }]);
  const m = manager({ proxy: url(0) });
  m.addServer(server());
  await until(() => status(m).some((t) => t.includes("the proxy refused the connection")));
  expect(irc.clientList()).toEqual([]);
});

test("a proxy that says connected and then closes, as shadowsocks does for a closed port, is named in the error", async () => {
  // Answers the greeting, says "connected" to any CONNECT, and closes before a byte from the server.
  const optimistic = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data: (s, d) => {
        if (d.length === 3) s.write(new Uint8Array([5, 0]));
        else s.end(new Uint8Array([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      },
    },
  });
  cleanup.push(() => optimistic.stop(true));
  const m = manager({ proxy: `socks5h://127.0.0.1:${optimistic.port}` });
  m.addServer({ id: "fake", host: "irc.example.org", port: 6668, tls: false, nick: "goose" });
  await until(() => status(m).some((t) => t.includes("the proxy closed the connection before the server said anything")));
  expect(status(m)).toContain(
    "Connection problem with irc.example.org:6668: the proxy closed the connection before the server said anything: it may not reach the server, so check the host and port.",
  );
});

test("through the same proxy, a TLS server names the proxy too, and gets no plain-text probe (#490)", async () => {
  // Says "connected" to any CONNECT and closes, so the TLS handshake after it fails.
  let connects = 0;
  const optimistic = Bun.listen<{ got: number }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open: (s) => void (s.data = { got: 0 }),
      // By the byte count, as a chunk may hold part of a request: 3 bytes of greeting
      // (version 5, one method, no login), then the CONNECT.
      data: (s, d) => {
        const before = s.data.got;
        s.data.got += d.length;
        if (before < 3 && s.data.got >= 3) s.write(new Uint8Array([5, 0]));
        if (before <= 3 && s.data.got > 3) {
          connects++;
          s.end(new Uint8Array([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
        }
      },
    },
  });
  cleanup.push(() => optimistic.stop(true));
  const m = manager({ proxy: `socks5h://127.0.0.1:${optimistic.port}` });
  m.addServer({ id: "fake", host: "irc.example.org", port: 6698, tls: true, nick: "goose" });
  await until(() => status(m).some((t) => t.startsWith("Connection problem") || t.includes("closed the connection")));
  expect(status(m)).toContain(
    "Connection problem with irc.example.org:6698: the proxy closed the connection before the server said anything: it may not reach the server, so check the host and port.",
  );
  // One attempt, one CONNECT: no probe in plain text through the same proxy.
  expect(connects).toBe(1);
});

test("a TLS server behind a working proxy connects", async () => {
  const irc = await FakeIrcd.start({ tls: true });
  cleanup.push(() => irc.stop());
  const proxy = await fakeSocks5({});
  cleanup.push(() => proxy.stop());
  const m = manager({ proxy: `socks5h://127.0.0.1:${proxy.port}` });
  m.addServer({ id: "fake", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", tlsFingerprint: irc.certFingerprint! });
  await until(() => irc.clientList().some((c) => c.registered));
  expect(proxy.requests).toHaveLength(1);
});

test("/reload with a new top-level proxy connects again through it, also a server added with /connect", async () => {
  const { irc, proxies, server, url } = await setup([{}, {}]);
  const configPath = join(tempDir("proxy-reload"), "config.json");
  const file = (proxy: string) => writeFileSync(configPath, JSON.stringify({ proxy, servers: [{ ...server(), id: "file" }] }));
  file(url(0));
  const m = manager({ configPath, proxy: url(0) });
  for (const s of readConfigServers(configPath)) m.addServer(s);
  m.addServer(server({ id: "added", port: irc.port }), [], {}, "new");
  await until(() => irc.clientList().filter((c) => c.registered).length === 2);
  expect(proxies.map((p) => p.requests.length)).toEqual([2, 0]);

  file(url(1));
  expect(m.reloadConfig()[0]?.text).toContain("reconnected");
  await until(() => proxies[1]!.requests.length === 2);
  // Nothing changed for the file's server but the top-level proxy, and nothing at all for "added".
  expect(m.reloadConfig()[0]?.text).toContain("are the same as before");
});

test("through a proxy, honk can't tell where the server is: a password without TLS waits, also for 127.0.0.1", async () => {
  const { irc, server, url } = await setup([{}]);
  const m = manager({ proxy: url(0) });
  m.addServer(server({ password: "hunter2", authMethod: "sasl" }));
  await until(() => status(m).some((t) => t.startsWith("Not logging in to 127.0.0.1")));
  expect(irc.received.some((l) => l.raw.includes("AUTHENTICATE") || l.raw.includes("hunter2"))).toBe(false);
});

test("/reload after /trust: a new channel alone needs no new connection", async () => {
  const irc = await FakeIrcd.start({ tls: true });
  cleanup.push(() => irc.stop());
  const configPath = join(tempDir("proxy-trust"), "config.json");
  const entry = (channels: string[]) => ({ id: "file", host: "localhost", port: irc.port, tls: true, nick: "goose", channels });
  writeFileSync(configPath, JSON.stringify({ servers: [entry([])] }));
  const m = manager({ configPath, protocol: { ca: readFileSync(irc.certPath!, "utf-8") } });
  for (const s of readConfigServers(configPath)) m.addServer(s);
  await until(() => irc.clientList().some((c) => c.registered));
  expect(m.trust("file", irc.certFingerprint!).kind).toBe("set");
  writeFileSync(configPath, JSON.stringify({ servers: [entry(["#honk"])] }));
  // "file" until the server names its network "FakeNet": either is fine, a reconnect is not.
  expect(m.reloadConfig()[0]?.text).toMatch(/: updated (file|FakeNet)\.$/);
});

test("/reload with a new top-level proxy leaves a disconnected server alone", async () => {
  const { irc, server, url } = await setup([{}, {}]);
  const configPath = join(tempDir("proxy-off"), "config.json");
  const file = (proxy: string) => writeFileSync(configPath, JSON.stringify({ proxy, servers: [{ ...server(), id: "file" }] }));
  file(url(0));
  const m = manager({ configPath, proxy: url(0) });
  for (const s of readConfigServers(configPath)) m.addServer(s);
  await until(() => irc.clientList().some((c) => c.registered));
  m.disconnectServer("file");
  file(url(1));
  expect(m.reloadConfig()[0]?.text).toContain("are the same as before");
});
