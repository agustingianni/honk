// check.ts: runs honk's real config loader and IrcManager through the proxy lab (#377).
//
//   cd dev/lab/proxy && ./setup.sh && docker compose up -d --build
//   bun check.ts            # every case
//   bun check.ts tor        # only the cases whose name has "tor"
//
// Each case writes a config file, loads it with loadConfig, connects one server, and
// waits until it is connected or *status shows the line the case expects. Some cases
// then do more: a flood of lines, a paste, a DCC offer. It prints one line per case,
// with the *status line that matched (else the last one), and exits 1 if a case
// failed. ergo, ergo-plain and soju have no published port, so a server honk reaches
// at all was reached through the proxy.
//
// From a Linux container on the lab's "out" network (see README.md), set
// PROXY_LAB_NET=1 and ONION=<the onion's host name>: the proxies are then reached by
// their service names, and the cases that need the host (ssh -D, the IPv6 loopback,
// docker compose stop) are left out.

import { X509Certificate } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../../src/config.ts";
import { IrcManager } from "../../../src/irc/manager.ts";
import { STATUS_BUFFER } from "../../../src/irc/names.ts";
import { until } from "../../fakeircd/testing.ts";
import { socksProxy } from "../../../src/irc/protocol/socks5.ts";
import { tcpTransport, type Link } from "../../../src/irc/protocol/transport.ts";
import { findBuffer } from "../../../src/irc/buffers.ts";

const here = import.meta.dir;
const CERT = readFileSync(join(here, "generated/certs/cert.pem"), "utf-8");
const PIN = new X509Certificate(CERT).fingerprint256;
const IN_DOCKER = process.env.PROXY_LAB_NET === "1";

/** A proxy's host:port: published on the host, or its service name inside Docker. */
const at = (host: string, service: string) => (IN_DOCKER ? service : host);
const DANTE = at("127.0.0.1:17280", "dante:1080");
const DANTE_AUTH = at("127.0.0.1:17281", "dante-auth:1080");
const MICRO = at("127.0.0.1:17282", "microsocks:1080");
const MICRO_AUTH = at("127.0.0.1:17283", "microsocks-auth:1080");
const SILENT = at("127.0.0.1:17286", "silent:1080");
const SHADOWSOCKS = at("127.0.0.1:17300", "ss-local:1080");
const XRAY = at("127.0.0.1:17301", "xray:1080");
const GOST = at("127.0.0.1:17302", "gost:1080");
/** gost's HTTP CONNECT listener (#516). */
const GOST_HTTP = at("127.0.0.1:17304", "gost:8080");
const GOST_HTTP_AUTH = at("127.0.0.1:17305", "gost:8081");
/** Common HTTP proxies (#516). "-443" and the stock Squid and Apache allow CONNECT only to 443 (and 563). */
const SQUID = at("127.0.0.1:17310", "squid:3128");
const SQUID_OPEN = at("127.0.0.1:17311", "squid-open:3128");
const SQUID_AUTH = at("127.0.0.1:17312", "squid-auth:3128");
const SQUID_V6 = "[::1]:17322";
const TINYPROXY = at("127.0.0.1:17313", "tinyproxy:8888");
const TINYPROXY_443 = at("127.0.0.1:17314", "tinyproxy-443:8888");
const TINYPROXY_AUTH = at("127.0.0.1:17315", "tinyproxy-auth:8888");
const PRIVOXY = at("127.0.0.1:17316", "privoxy:8118");
const PRIVOXY_TOR = at("127.0.0.1:17317", "privoxy-tor:8118");
const THREEPROXY_HTTP = at("127.0.0.1:17318", "3proxy:8080");
const APACHE = at("127.0.0.1:17319", "apache:8080");
const APACHE_OPEN = at("127.0.0.1:17320", "apache-open:8080");
const MITMPROXY = at("127.0.0.1:17321", "mitmproxy:8080");
/** Squid that wants NTLM or Negotiate, with and without Basic too, and cntlm in front of it (#538). */
const SQUID_NTLM = at("127.0.0.1:17323", "squid-ntlm:3128");
const SQUID_NTLM_BASIC = at("127.0.0.1:17324", "squid-ntlm-basic:3128");
const CNTLM = at("127.0.0.1:17325", "cntlm:3128");
const THREEPROXY = at("127.0.0.1:17303", "3proxy:1080");
const TOR = at("127.0.0.1:17290", "tor:9050");
/** ssh -D on the host, started by main(). */
const SSH = "127.0.0.1:17285";
const DANTE_V6 = "[::1]:17287";
/** Nothing listens here. */
const DOWN = "127.0.0.1:17289";
/** ergo-plain's fixed addresses on the lab's internal network (compose.yaml). */
const ERGO_PLAIN_IP = "172.29.77.11";
const ERGO_PLAIN_IP6 = "fd00:77::11";

function compose(...args: string[]): string {
  return execFileSync("docker", ["compose", ...args], { cwd: here, encoding: "utf-8" }).trim();
}

function onion(): string {
  return process.env.ONION ?? compose("exec", "-T", "tor", "cat", "/var/lib/tor/irc/hostname");
}

/** What a case's `extra` step gets: the manager, and the lines of a buffer. */
interface Ctx {
  m: IrcManager;
  lines: (buffer?: string) => string[];
}

interface Case {
  name: string;
  /** The config file, but "nick", which each case gets. */
  config: Record<string, unknown> & { servers: Record<string, unknown>[] };
  /** "connected", with TLS or not, or a *status line. */
  want: { tls: boolean } | RegExp;
  /** Trust the lab's certificate, as NODE_EXTRA_CA_CERTS would. */
  ca?: boolean;
  timeoutMs?: number;
  /** After it connects: something to do, then what to wait for again. */
  then?: { run: () => void; want: RegExp }[];
  /** After it connects: a longer check. Returns "" when it passed, else what went wrong. */
  extra?: (ctx: Ctx) => Promise<string>;
  /** The top-level proxy for the manager, in place of the config's: one loadConfig would refuse. */
  proxy?: string;
  /** Needs the host: left out with PROXY_LAB_NET=1. */
  hostOnly?: boolean;
}

const server = (extra: Record<string, unknown>) => ({ id: "lab", nick: "proxyprobe", ...extra });
const plainErgo = (extra: Record<string, unknown> = {}) => server({ host: "ergo-plain", port: 6667, tls: false, ...extra });

function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  return until(check, ms).then(() => true, () => false);
}

/** A second IRC client, through `proxy`, with its own read loop: the other side of a test. */
async function rawClient(nick: string, proxy: string, channel: string) {
  const ac = new AbortController();
  const link: Link = await tcpTransport.open({ host: "ergo-plain", port: 6667, tls: false, proxy: socksProxy(proxy, nick) }, ac.signal);
  const got: string[] = [];
  void (async () => {
    let rest = "";
    try {
      for await (const chunk of link.chunks()) {
        rest += Buffer.from(chunk).toString();
        const parts = rest.split("\r\n");
        rest = parts.pop()!;
        for (const l of parts) {
          if (l.startsWith("PING ")) link.write("PONG " + l.slice(5));
          got.push(l);
        }
      }
    } catch {}
  })();
  link.write(`NICK ${nick}`);
  link.write(`USER ${nick} 0 * :${nick}`);
  if (!(await waitFor(() => got.some((l) => / 001 /.test(l)), 10_000))) throw new Error(`${nick} got no welcome`);
  link.write(`JOIN ${channel}`);
  if (!(await waitFor(() => got.some((l) => / 366 /.test(l)), 10_000))) throw new Error(`${nick} could not join ${channel}`);
  return { link, got, close: () => ac.abort() };
}

/** 2000 lines in from another client, then 60 lines out as a paste. */
async function traffic({ m, lines }: Ctx): Promise<string> {
  const bob = await rawClient("bob", `socks5h://${MICRO}`, "#flood");
  try {
    if (!(await waitFor(() => lines("#flood").some((l) => /bob/.test(l)), 10_000))) return "honk did not see bob join";
    for (let i = 1; i <= 2000; i++) bob.link.write(`PRIVMSG #flood :flood ${i}`);
    if (!(await waitFor(() => lines("#flood").at(-1) === "flood 2000", 60_000))) return `the last line is ${JSON.stringify(lines("#flood").at(-1))}`;
    const flood = lines("#flood").filter((l) => l.startsWith("flood "));
    // The Buffer keeps its last 500 lines (MAX_MESSAGES): 1501..2000, in order.
    const want = Array.from({ length: 500 }, (_, i) => `flood ${1501 + i}`);
    if (JSON.stringify(flood) !== JSON.stringify(want)) return `the buffer holds ${flood.length} flood lines, from ${flood[0]} to ${flood.at(-1)}, not 1501..2000 in order`;
    m.setActive("lab", "#flood");
    for (let i = 1; i <= 60; i++) m.handleInput(`paste ${i}`);
    const pasted = () => bob.got.filter((l) => / PRIVMSG #flood :paste \d+$/.test(l)).map((l) => l.replace(/^.*:paste /, ""));
    if (!(await waitFor(() => pasted().length === 60, 60_000))) return `bob got ${pasted().length} of 60 pasted lines`;
    if (pasted().join(",") !== Array.from({ length: 60 }, (_, i) => i + 1).join(",")) return "bob got the pasted lines out of order";
    return "";
  } finally {
    bob.close();
  }
}

/**
 * The circuit of each open stream from Tor to the onion's port 6667, by Tor's control port
 * (torrc: ControlPort inside the container, with the cookie).
 */
function torCircuits(): string[] {
  const script =
    'printf "AUTHENTICATE %s\\r\\nGETINFO stream-status\\r\\nQUIT\\r\\n" "$(hexdump -ve \'1/1 "%.2x"\' /var/lib/tor/control_auth_cookie)" | nc 127.0.0.1 9051';
  // A stream line: "<StreamID> SUCCEEDED <CircuitID> <target>". With one stream, Tor puts
  // it on the reply's own line: "250-stream-status=12 SUCCEEDED 5 x.onion:6667".
  const reply = compose("exec", "-T", "tor", "sh", "-c", script);
  return [...reply.matchAll(/^(?:250-stream-status=)?\d+ SUCCEEDED (\d+) \S+\.onion:6667\r?$/gm)].map((x) => x[1]!);
}

/** A second server, "lab2", to the same onion: how many circuits the two use. `want` is 1 or 2. */
function circuitsFor(want: number) {
  return async ({ m }: Ctx): Promise<string> => {
    const first = m.getSnapshot().servers[0]!.config;
    m.addServer({ ...first, id: "lab2" });
    const lab2 = () => m.getSnapshot().servers.find((s) => s.id === "lab2");
    if (!(await waitFor(() => lab2()?.status === "connected", 120_000))) return "lab2 did not connect";
    const circuits = torCircuits();
    if (circuits.length !== 2) return `Tor has ${circuits.length} streams to the onion, not 2`;
    const distinct = new Set(circuits).size;
    return distinct === want ? "" : `the two servers use ${distinct} circuits (${circuits.join(", ")}), not ${want}`;
  };
}

/**
 * A DCC SEND offer through a proxy: the address in it must not be the one honk uses to
 * reach the proxy. With no "publicAddress", honk can't know its address, so it offers
 * a passive send (address 0, port 0, a token).
 */
async function dccOffer({ m }: Ctx): Promise<string> {
  const bob = await rawClient("bob", `socks5h://${MICRO}`, "#dcc");
  try {
    const file = join(mkdtempSync(join(tmpdir(), "honk-proxy-dcc-")), "hello.txt");
    writeFileSync(file, "hello through the proxy\n");
    m.setActive("lab", STATUS_BUFFER);
    m.handleInput(`/dcc send bob ${file}`);
    const offer = () => bob.got.find((l) => l.includes("\x01DCC SEND "));
    if (!(await waitFor(() => offer() !== undefined, 10_000))) return "bob got no DCC offer";
    const [, , address, port] = /DCC SEND (\S+) (\S+) (\S+)/.exec(offer()!) ?? [];
    if (address !== "0" || port !== "0") return `the offer names address ${address} port ${port}: ${JSON.stringify(offer())}`;
    return "";
  } finally {
    bob.close();
  }
}

function cases(): Case[] {
  const list: Case[] = [];
  // The scheme that sends the proxy the host name. An HTTP proxy always gets the name, so
  // it has no "socks5://" cases: its "address" cases send an address in the CONNECT (#516).
  const proxies = [
    ["dante", DANTE, "socks5h"],
    ["microsocks", MICRO, "socks5h"],
    ["ssh -D", SSH, "socks5h"],
    ["shadowsocks", SHADOWSOCKS, "socks5h"],
    ["xray", XRAY, "socks5h"],
    ["gost", GOST, "socks5h"],
    ["3proxy", THREEPROXY, "socks5h"],
    ["gost http", GOST_HTTP, "http"],
    ["squid", SQUID_OPEN, "http"],
    ["tinyproxy", TINYPROXY, "http"],
    ["privoxy", PRIVOXY, "http"],
    ["3proxy http", THREEPROXY_HTTP, "http"],
    ["apache", APACHE_OPEN, "http"],
  ] as const;
  for (const [label, proxy, scheme] of proxies) {
    const hostOnly = proxy === SSH;
    const named = `${scheme}://${proxy}`;
    const local = scheme === "http" ? "http" : "socks5";
    list.push(
      { name: `${label}: ${scheme}, plain`, hostOnly, config: { proxy: named, servers: [plainErgo()] }, want: { tls: false } },
      { name: `${label}: ${scheme}, TLS checked with the lab CA`, hostOnly, ca: true, config: { proxy: named, servers: [server({ host: "ergo", port: 6697 })] }, want: { tls: true } },
      { name: `${label}: ${scheme}, TLS with an untrusted certificate`, hostOnly, config: { proxy: named, servers: [server({ host: "ergo", port: 6697 })] }, want: /certificate/i },
      { name: `${label}: ${scheme}, TLS with a pin`, hostOnly, config: { proxy: named, servers: [server({ host: "ergo", port: 6697, tlsFingerprint: PIN })] }, want: { tls: true } },
      { name: `${label}: ${scheme}, STS moves plain text to TLS`, hostOnly, ca: true, config: { proxy: named, servers: [server({ host: "ergo", port: 6667, tls: false })] }, want: { tls: true } },
      ...(scheme === "http"
        ? []
        : [{ name: `${label}: socks5 with a name only the proxy knows`, hostOnly, config: { proxy: `socks5://${proxy}`, servers: [plainErgo()] }, want: /Could not find the host ergo-plain/ }]),
      { name: `${label}: ${local} with an address`, hostOnly, config: { proxy: `${local}://${proxy}`, servers: [plainErgo({ host: ERGO_PLAIN_IP })] }, want: { tls: false } },
      { name: `${label}: ${local} with an IPv6 address`, hostOnly, config: { proxy: `${local}://${proxy}`, servers: [plainErgo({ host: ERGO_PLAIN_IP6 })] }, want: { tls: false } },
      { name: `${label}: a closed port behind the proxy`, hostOnly, config: { proxy: named, servers: [server({ host: "ergo", port: 6668, tls: false })] }, want: /the proxy|closed the connection/ },
      // shadowsocks, xray and 3proxy say "connected", then close: the TLS handshake fails,
      // and the line must name the proxy, not ergo (#490).
      { name: `${label}: TLS to a closed port behind the proxy`, hostOnly, config: { proxy: named, servers: [server({ host: "ergo", port: 6699, tlsFingerprint: PIN })] }, want: /the proxy/ },
      { name: `${label}: a host the proxy can't find`, hostOnly, config: { proxy: named, servers: [plainErgo({ host: "no-such-host.invalid" })] }, want: /the proxy|closed the connection/ },
    );
  }
  const withLogin = [
    ["dante-auth", DANTE_AUTH, "socks5h"],
    ["microsocks-auth", MICRO_AUTH, "socks5h"],
    ["gost http-auth", GOST_HTTP_AUTH, "http"],
    ["squid-auth", SQUID_AUTH, "http"],
    ["tinyproxy-auth", TINYPROXY_AUTH, "http"],
  ] as const;
  for (const [label, proxy, scheme] of withLogin) {
    list.push(
      { name: `${label}: the right password`, config: { proxy: `${scheme}://alice:s3cret@${proxy}`, servers: [plainErgo()] }, want: { tls: false } },
      { name: `${label}: a wrong password`, config: { proxy: `${scheme}://alice:nope@${proxy}`, servers: [plainErgo()] }, want: /refused the user name and password/ },
      { name: `${label}: no password`, config: { proxy: `${scheme}://${proxy}`, servers: [plainErgo()] }, want: /wants a user name and password|refused every login method/ },
    );
    // Without a user name in the URL, honk offers "honk-lab" (#485): this proxy refuses it,
    // and the next attempt offers no login, which it refuses too. Not for HTTP.
    if (scheme === "http") continue;
    list.push({
      name: `${label}: the made-up user name is refused, then no login`,
      config: { proxy: `socks5h://${proxy}`, servers: [plainErgo()] },
      want: /refused honk's own user name honk-lab/,
      then: [{ run: () => {}, want: /wants a user name and password/ }],
    });
  }
  // HTTP proxies as installed: most allow CONNECT only to port 443 (#516).
  for (const [label, proxy] of [["squid", SQUID], ["tinyproxy-443", TINYPROXY_443], ["apache", APACHE]] as const) {
    list.push({ name: `${label} as installed: CONNECT to 6697 is refused`, config: { proxy: `http://${proxy}`, servers: [server({ host: "ergo", port: 6697 })] }, want: /HTTP 403\)\. Many HTTP proxies, such as Squid, allow CONNECT only to port 443/ });
  }
  // A proxy that wants NTLM or Negotiate (#538): no user name and password can help, so
  // honk says so and names a helper; cntlm, the helper, gets through. With Basic also
  // offered, the password messages stay.
  const ntlm = /the proxy wants a Negotiate or NTLM login, which honk can't do: run a local helper such as cntlm or px/;
  list.push(
    { name: "squid-ntlm: no login in the URL", config: { proxy: `http://${SQUID_NTLM}`, servers: [plainErgo()] }, want: ntlm },
    { name: "squid-ntlm: a login in the URL", config: { proxy: `http://alice:s3cret@${SQUID_NTLM}`, servers: [plainErgo()] }, want: ntlm },
    { name: "squid-ntlm-basic: the right password", config: { proxy: `http://alice:s3cret@${SQUID_NTLM_BASIC}`, servers: [plainErgo()] }, want: { tls: false } },
    { name: "squid-ntlm-basic: a wrong password", config: { proxy: `http://alice:nope@${SQUID_NTLM_BASIC}`, servers: [plainErgo()] }, want: /refused the user name and password/ },
    { name: "squid-ntlm-basic: no password", config: { proxy: `http://${SQUID_NTLM_BASIC}`, servers: [plainErgo()] }, want: /wants a user name and password/ },
    { name: "cntlm in front of squid-ntlm", config: { proxy: `http://${CNTLM}`, servers: [plainErgo()] }, want: { tls: false } },
  );
  // The same for SOCKS5 and HTTP: a proxy on [::1], one that is down, and a server's own
  // proxy over the top-level one. The proxy that never answers is SOCKS5 only: it tests
  // the connect timeout, which is the same for both, and takes a minute.
  for (const [prefix, scheme, v6, own] of [["", "socks5h", DANTE_V6, MICRO], ["http: ", "http", SQUID_V6, SQUID_OPEN]] as const) {
    list.push(
      { name: `${prefix}a proxy on the IPv6 loopback`, hostOnly: true, config: { proxy: `${scheme}://${v6}`, servers: [plainErgo()] }, want: { tls: false } },
      { name: `${prefix}a proxy that is down`, hostOnly: true, config: { proxy: `${scheme}://${DOWN}`, servers: [plainErgo()] }, want: /nothing listens on the proxy 127\.0\.0\.1:17289/ },
      { name: `${prefix}a server's own proxy wins over the top-level one`, config: { proxy: `socks5h://${DOWN}`, servers: [plainErgo({ proxy: `${scheme}://${own}` })] }, want: { tls: false } },
    );
  }
  list.push(
    // A proxy that reads TLS, as some companies run: honk must refuse its certificate.
    { name: "mitmproxy: TLS through a proxy that reads it is a certificate error", ca: true, config: { proxy: `http://${MITMPROXY}`, servers: [server({ host: "ergo", port: 6697 })] }, want: /certificate/i },
    { name: "mitmproxy: a pin through a proxy that reads TLS does not match", config: { proxy: `http://${MITMPROXY}`, servers: [server({ host: "ergo", port: 6697, tlsFingerprint: PIN })] }, want: /fingerprint|certificate/i },
    // No plain-text case: mitmproxy reads a tunnel as HTTP or TLS, so IRC in plain text stalls in it.
  );
  // soju sends no 900 after SASL: "Connected ... as goose" means the login worked, since a
  // failed SASL stops honk.
  const soju = { host: "soju", username: "goose/ergo", password: "labpass", authMethod: "sasl" };
  list.push(
    { name: "a proxy that takes the connection and says nothing", config: { proxy: `socks5h://${SILENT}`, servers: [plainErgo()] }, want: /timed out after 60s/i, timeoutMs: 90_000 },
    { name: "no proxy: ergo is not reachable straight", hostOnly: true, config: { servers: [plainErgo()] }, want: /Could not find the host ergo-plain/ },
    { name: "soju: TLS and SASL through the proxy", ca: true, config: { proxy: `socks5h://${DANTE}`, servers: [server({ ...soju, port: 6697 })] }, want: /Connected to soju:\d+ .*as goose\./ },
    { name: "soju: TLS and SASL through gost http", ca: true, config: { proxy: `http://${GOST_HTTP}`, servers: [server({ ...soju, port: 6697 })] }, want: /Connected to soju:\d+ .*as goose\./ },
    { name: "soju: a wrong password stops honk", ca: true, config: { proxy: `socks5h://${DANTE}`, servers: [server({ ...soju, password: "wrong", port: 6697 })] }, want: /Login failed/ },
    { name: "soju: a password without TLS waits, also for a private address", config: { proxy: `socks5h://${DANTE}`, servers: [server({ ...soju, port: 6667, tls: false })] }, want: /Not logging in to soju:6667/ },
    { name: "soju: a password without TLS goes with allowPlaintextPassword", config: { proxy: `socks5h://${DANTE}`, servers: [server({ ...soju, port: 6667, tls: false, allowPlaintextPassword: true })] }, want: /Connected to soju:\d+ .*as goose\./ },
    { name: "traffic: 2000 lines in, a paste of 60 out", config: { proxy: `socks5h://${DANTE}`, servers: [plainErgo({ channels: { "#flood": {} } })] }, want: { tls: false }, extra: traffic, timeoutMs: 20_000 },
    { name: "dcc: an offer through a proxy names no address", config: { proxy: `socks5h://${DANTE}`, dcc: { enabled: true }, servers: [plainErgo({ channels: { "#dcc": {} } })] }, want: { tls: false }, extra: dccOffer },
    {
      name: "microsocks stops and starts in the middle of a session",
      hostOnly: true,
      config: { proxy: `socks5h://${MICRO}`, servers: [plainErgo()] },
      want: { tls: false },
      timeoutMs: 60_000,
      then: [
        { run: () => compose("stop", "microsocks"), want: /nothing listens on the proxy|closed the connection/ },
        { run: () => compose("start", "microsocks"), want: /Welcome|Connected/i },
      ],
    },
  );
  const host = onion();
  const tor = { timeoutMs: 120_000 };
  list.push(
    { name: "tor: socks5h to the lab's onion, plain", ...tor, config: { proxy: `socks5h://${TOR}`, servers: [server({ host, port: 6667, tls: false })] }, want: { tls: false } },
    { name: "tor: socks5h to the lab's onion, TLS with a pin", ...tor, config: { proxy: `socks5h://${TOR}`, servers: [server({ host, port: 6697, tlsFingerprint: PIN })] }, want: { tls: true } },
    // #485: without a user name in the URL, honk sends "honk-lab" and "honk-lab2", so Tor
    // puts the two servers on two circuits; one user name in the URL puts them on one.
    { name: "tor: two servers get two circuits", ...tor, hostOnly: true, config: { proxy: `socks5h://${TOR}`, servers: [server({ host, port: 6667, tls: false })] }, want: { tls: false }, extra: circuitsFor(2) },
    { name: "tor: a user name in the URL shares one circuit", ...tor, hostOnly: true, config: { proxy: `socks5h://honk:shared@${TOR}`, servers: [server({ host, port: 6667, tls: false })] }, want: { tls: false }, extra: circuitsFor(1) },
    { name: "tor: a user and password (Tor's stream isolation)", ...tor, config: { proxy: `socks5h://honk:circuit-a@${TOR}`, servers: [server({ host, port: 6667, tls: false })] }, want: { tls: false } },
    // Privoxy in front of Tor, as many set it up: the onion through an HTTP proxy (#516).
    { name: "tor: privoxy to the lab's onion, plain", ...tor, config: { proxy: `http://${PRIVOXY_TOR}`, servers: [server({ host, port: 6667, tls: false })] }, want: { tls: false } },
    { name: "tor: privoxy to the lab's onion, TLS with a pin", ...tor, config: { proxy: `http://${PRIVOXY_TOR}`, servers: [server({ host, port: 6697, tlsFingerprint: PIN })] }, want: { tls: true } },
    // loadConfig refuses this config, so the manager gets the proxy past it, as for a server added later.
    { name: "tor: socks5 never looks up an onion", config: { servers: [server({ host, port: 6667, tls: false })] }, proxy: `socks5://${TOR}`, want: /only the proxy can look up the onion/ },
  );
  return IN_DOCKER ? list.filter((c) => !c.hostOnly) : list;
}

async function run(c: Case): Promise<{ ok: boolean; last: string }> {
  const dir = mkdtempSync(join(tmpdir(), "honk-proxy-lab-"));
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify(c.config));
  const loaded = loadConfig(["--config", path]);
  const m = new IrcManager({
    settings: { proxy: c.proxy ?? loaded.proxy },
    ...(loaded.dcc ? { dcc: loaded.dcc } : {}),
    ...(c.ca ? { protocol: { ca: CERT } } : {}),
  });
  m.addServer(loaded.servers[0]!);
  const lines = (buffer: string = STATUS_BUFFER) => findBuffer(m.getSnapshot().servers[0], buffer)?.messages.map((x) => x.text) ?? [];
  const reached = (want: Case["want"], from: number) => {
    const s = m.getSnapshot().servers[0];
    if (want instanceof RegExp) return lines().slice(from).some((l) => want.test(l));
    return s?.status === "connected" && s.tls === want.tls;
  };
  try {
    let ok = await waitFor(() => reached(c.want, 0), c.timeoutMs ?? 15_000);
    for (const step of c.then ?? []) {
      if (!ok) break;
      const from = lines().length;
      step.run();
      ok = await waitFor(() => reached(step.want, from), c.timeoutMs ?? 15_000);
    }
    if (ok && c.extra) {
      const problem = await c.extra({ m, lines }).catch((e: unknown) => String(e));
      if (problem) return { ok: false, last: problem };
    }
    // The line that matched, or the last one: "Reconnecting in 2s" says little.
    const want = c.then?.at(-1)?.want ?? c.want;
    const shown = want instanceof RegExp ? lines().findLast((l) => want.test(l)) : undefined;
    return { ok, last: shown ?? lines().at(-1) ?? "(nothing in *status)" };
  } finally {
    m.disconnectAll();
  }
}

/** ssh -D on the host, to sshd in the lab: OpenSSH's own SOCKS5 proxy. */
function startSsh(): ChildProcess {
  return spawn("ssh", [
    "-N", "-D", SSH, "-p", "17222", "-i", join(here, "generated/ssh/key"),
    "-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null", "-o", "ExitOnForwardFailure=yes", "-o", "LogLevel=ERROR",
    "lab@127.0.0.1",
  ], { stdio: "inherit" });
}

const filter = process.argv[2];
const chosen = cases().filter((c) => !filter || c.name.includes(filter));
const ssh = !IN_DOCKER && chosen.some((c) => c.name.startsWith("ssh -D")) ? startSsh() : undefined;
if (ssh) await Bun.sleep(1500);
let failed = 0;
try {
  for (const c of chosen) {
    const { ok, last } = await run(c);
    if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}\n      ${last}`);
  }
} finally {
  ssh?.kill();
}
process.exit(failed ? 1 : 0);
