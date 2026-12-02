// check.ts: runs honk's real config loader and IrcManager through the proxy lab (#377).
//
//   cd dev/lab/proxy && ./setup.sh && docker compose up -d --build
//   bun check.ts            # every case
//   bun check.ts tor        # only the cases whose name has "tor"
//
// Each case writes a config file, loads it with loadConfig, connects one server, and
// waits until it is connected or *status shows the line the case expects. It prints one
// line per case and the *status line that matched (else the last one), and exits 1 if
// a case failed. ergo and ergo-plain have no
// published port, so a server honk reaches at all was reached through the proxy.

import { X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../../src/config.ts";
import { IrcManager } from "../../../src/irc/manager.ts";
import { STATUS_BUFFER } from "../../../src/irc/names.ts";

const here = import.meta.dir;
const CERT = readFileSync(join(here, "generated/certs/cert.pem"), "utf-8");
const PIN = new X509Certificate(CERT).fingerprint256;

const DANTE = "127.0.0.1:17280";
const DANTE_AUTH = "127.0.0.1:17281";
const MICRO = "127.0.0.1:17282";
const MICRO_AUTH = "127.0.0.1:17283";
const TOR = "127.0.0.1:17290";
/** Nothing listens here. */
const DOWN = "127.0.0.1:17289";
/** ergo-plain's fixed address on the lab's internal network (compose.yaml). */
const ERGO_PLAIN_IP = "172.29.77.11";

function compose(...args: string[]): string {
  return execFileSync("docker", ["compose", ...args], { cwd: here, encoding: "utf-8" }).trim();
}

function onion(): string {
  return compose("exec", "-T", "tor", "cat", "/var/lib/tor/irc/hostname");
}

interface Case {
  name: string;
  /** The config file, but "nick", which each case gets. */
  config: { proxy?: string; servers: Record<string, unknown>[] };
  /** "connected", with TLS or not, or a *status line. */
  want: { tls: boolean } | RegExp;
  /** Trust the lab's certificate, as NODE_EXTRA_CA_CERTS would. */
  ca?: boolean;
  timeoutMs?: number;
  /** After it connects: something to do, then what to wait for again. */
  then?: { run: () => void; want: RegExp }[];
}

const server = (extra: Record<string, unknown>) => ({ id: "lab", nick: "proxyprobe", ...extra });

function cases(): Case[] {
  const list: Case[] = [];
  for (const [label, at] of [["dante", DANTE], ["microsocks", MICRO]] as const) {
    list.push(
      { name: `${label}: socks5h, plain`, config: { proxy: `socks5h://${at}`, servers: [server({ host: "ergo-plain", port: 6667, tls: false })] }, want: { tls: false } },
      { name: `${label}: socks5h, TLS checked with the lab CA`, ca: true, config: { proxy: `socks5h://${at}`, servers: [server({ host: "ergo", port: 6697 })] }, want: { tls: true } },
      { name: `${label}: socks5h, TLS with an untrusted certificate`, config: { proxy: `socks5h://${at}`, servers: [server({ host: "ergo", port: 6697 })] }, want: /certificate/i },
      { name: `${label}: socks5h, TLS with a pin`, config: { proxy: `socks5h://${at}`, servers: [server({ host: "ergo", port: 6697, tlsFingerprint: PIN })] }, want: { tls: true } },
      { name: `${label}: socks5h, STS moves plain text to TLS`, ca: true, config: { proxy: `socks5h://${at}`, servers: [server({ host: "ergo", port: 6667, tls: false })] }, want: { tls: true } },
      { name: `${label}: socks5 with a name only the proxy knows`, config: { proxy: `socks5://${at}`, servers: [server({ host: "ergo-plain", port: 6667, tls: false })] }, want: /Could not find the host ergo-plain/ },
      { name: `${label}: socks5 with an address`, config: { proxy: `socks5://${at}`, servers: [server({ host: ERGO_PLAIN_IP, port: 6667, tls: false })] }, want: { tls: false } },
      { name: `${label}: a closed port behind the proxy`, config: { proxy: `socks5h://${at}`, servers: [server({ host: "ergo", port: 6668, tls: false })] }, want: /the proxy/ },
      { name: `${label}: a host the proxy can't find`, config: { proxy: `socks5h://${at}`, servers: [server({ host: "no-such-host.invalid", port: 6667, tls: false })] }, want: /the proxy/ },
    );
  }
  for (const [label, at] of [["dante-auth", DANTE_AUTH], ["microsocks-auth", MICRO_AUTH]] as const) {
    const plain = [server({ host: "ergo-plain", port: 6667, tls: false })];
    list.push(
      { name: `${label}: the right password`, config: { proxy: `socks5h://alice:s3cret@${at}`, servers: plain }, want: { tls: false } },
      { name: `${label}: a wrong password`, config: { proxy: `socks5h://alice:nope@${at}`, servers: plain }, want: /refused the user name and password/ },
      { name: `${label}: no password`, config: { proxy: `socks5h://${at}`, servers: plain }, want: /wants a user name and password|refused every login method/ },
    );
  }
  list.push(
    { name: "a proxy that is down", config: { proxy: `socks5h://${DOWN}`, servers: [server({ host: "ergo-plain", port: 6667, tls: false })] }, want: /can't reach the proxy 127\.0\.0\.1:17289/ },
    { name: "a server's own proxy wins over the top-level one", config: { proxy: `socks5h://${DOWN}`, servers: [server({ host: "ergo-plain", port: 6667, tls: false, proxy: `socks5h://${MICRO}` })] }, want: { tls: false } },
    { name: "no proxy: ergo is not reachable straight", config: { servers: [server({ host: "ergo-plain", port: 6667, tls: false })] }, want: /Could not find the host ergo-plain/ },
    {
      name: "microsocks stops and starts in the middle of a session",
      config: { proxy: `socks5h://${MICRO}`, servers: [server({ host: "ergo-plain", port: 6667, tls: false })] },
      want: { tls: false },
      timeoutMs: 60_000,
      then: [
        { run: () => compose("stop", "microsocks"), want: /can't reach the proxy|closed the connection/ },
        { run: () => compose("start", "microsocks"), want: /Welcome|Connected/i },
      ],
    },
  );
  const host = onion();
  list.push(
    { name: "tor: socks5h to the lab's onion, plain", config: { proxy: `socks5h://${TOR}`, servers: [server({ host, port: 6667, tls: false })] }, want: { tls: false }, timeoutMs: 120_000 },
    { name: "tor: socks5h to the lab's onion, TLS with a pin", config: { proxy: `socks5h://${TOR}`, servers: [server({ host, port: 6697, tlsFingerprint: PIN })] }, want: { tls: true }, timeoutMs: 120_000 },
    { name: "tor: socks5 can't look up an onion", config: { proxy: `socks5://${TOR}`, servers: [server({ host, port: 6667, tls: false })] }, want: /Could not find the host/ },
  );
  return list;
}

async function run(c: Case): Promise<{ ok: boolean; last: string }> {
  const dir = mkdtempSync(join(tmpdir(), "honk-proxy-lab-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(c.config));
  const loaded = loadConfig(["--config", path]);
  const m = new IrcManager({ ...(loaded.proxy ? { proxy: loaded.proxy } : {}), ...(c.ca ? { protocol: { ca: CERT } } : {}) });
  m.addServer(loaded.servers[0]!);
  const lines = () => m.getSnapshot().servers[0]?.buffers[STATUS_BUFFER]?.messages.map((x) => x.text) ?? [];
  const reached = (want: Case["want"], from: number) => {
    const s = m.getSnapshot().servers[0];
    if (want instanceof RegExp) return lines().slice(from).some((l) => want.test(l));
    return s?.status === "connected" && s.tls === want.tls;
  };
  const wait = async (want: Case["want"], from = 0) => {
    const end = Date.now() + (c.timeoutMs ?? 15_000);
    while (Date.now() < end) {
      if (reached(want, from)) return true;
      await Bun.sleep(100);
    }
    return false;
  };
  try {
    let ok = await wait(c.want);
    for (const step of c.then ?? []) {
      if (!ok) break;
      const from = lines().length;
      step.run();
      ok = await wait(step.want, from);
    }
    // The line that matched, or the last one: "Reconnecting in 2s" says little.
    const want = c.then?.at(-1)?.want ?? c.want;
    const shown = want instanceof RegExp ? lines().findLast((l) => want.test(l)) : undefined;
    return { ok, last: shown ?? lines().at(-1) ?? "(nothing in *status)" };
  } finally {
    m.disconnectAll();
  }
}

const filter = process.argv[2];
let failed = 0;
for (const c of cases().filter((c) => !filter || c.name.includes(filter))) {
  const { ok, last } = await run(c);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}\n      ${last}`);
}
process.exit(failed ? 1 : 0);
