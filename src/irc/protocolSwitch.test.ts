/**
 * What honk's own protocol layer fixed when honk moved to it from irc-client-ts. Each
 * test names its issue. They run honk's real IrcManager against FakeIrcd.
 */

import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { FAST_RECONNECT, until } from "../../dev/fakeircd/testing.ts";
import type { ServerConfig, ServerState } from "../types.ts";
import { IrcManager, NO_CLIENT_CHANGES } from "./manager.ts";
import { readConfigServers } from "../config.ts";
import { STATUS_BUFFER } from "./names.ts";
import { fileStsStore, type SessionOptions } from "./protocol/index.ts";
import { tcpTransport } from "./protocol/transport.ts";
import { fakeSocks5 } from "./protocol/fakeSocks5.ts";
import { tempDir } from "../testTempDir.ts";

let irc: FakeIrcd;
let m: IrcManager;

const server = () => m.getSnapshot().servers.find((s) => s.id === "alpha")!;
const lines = (buffer: string) => server().buffers[buffer]?.messages ?? [];
/** True once honk has its own JOIN of `buffer`: its nick is in the user list. */
const joined = (buffer: string) => server().buffers[buffer]?.users.some((u) => u.nick === server().nick) === true;
const texts = (buffer: string) => lines(buffer).map((x) => x.text);
/** The texts of a buffer of the first server that `which` picks. */
const textsOf = (which: (s: ServerState) => boolean, buffer: string) =>
  m.getSnapshot().servers.find(which)?.buffers[buffer]?.messages.map((x) => x.text) ?? [];
const received = (command: string) => irc.received.filter((l) => l.command === command);

async function start(
  config: Partial<ServerConfig> = {},
  o: { irc?: (irc: FakeIrcd) => void; protocol?: Partial<SessionOptions>; tls?: boolean } = {},
): Promise<void> {
  irc = await FakeIrcd.start({ network: "alpha", tls: o.tls });
  o.irc?.(irc);
  m = new IrcManager({
    protocol: { ...o.protocol, timeouts: { ...FAST_RECONNECT.timeouts, ...o.protocol?.timeouts } },
  });
  m.addServer({
    id: "alpha",
    name: "alpha",
    host: "127.0.0.1",
    port: irc.port,
    tls: false,
    nick: "goose",
    channels: ["#honk"],
    autoConnect: false,
    ...config,
  });
  await m.connectServer("alpha");
}

/** Connected and in #honk. */
async function inHonk(config: Partial<ServerConfig> = {}, o: Parameters<typeof start>[1] = {}): Promise<void> {
  await start(config, o);
  await until(() => joined("#honk"));
  m.setActive("alpha", "#honk");
}

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
});

test("#148: a burst over 4 KB with multi-byte letters arrives without replacement characters", async () => {
  await inHonk();
  const text = "é".repeat(60);
  // One write of about 5 KB: 40 lines of 120 bytes of text each.
  irc.sendRaw(Array.from({ length: 40 }, () => `:alice!a@h PRIVMSG #honk :${text}`).join("\r\n"));
  await until(() => texts("#honk").filter((t) => t === text).length === 40);
  expect(texts("#honk").some((t) => t.includes("�"))).toBe(false);
});

test("#184: a Latin-1 line shows its letters", async () => {
  await inHonk();
  const latin1 = Buffer.concat([Buffer.from(":alice!a@h PRIVMSG #honk :caf"), Buffer.from([0xe9]), Buffer.from("\r\n")]);
  irc.sendBytes(latin1);
  irc.sendRaw(":alice!a@h PRIVMSG #honk :café in UTF-8");
  await until(() => texts("#honk").includes("café in UTF-8"));
  expect(texts("#honk")).toContain("café");
});

test("#160: TLS to a server given by IP address connects", async () => {
  await start({ tls: true }, { tls: true, protocol: {} });
  // The CA is known only once the server made its certificate: connect again with it.
  m.disconnectAll();
  m = new IrcManager({ protocol: { ca: readFileSync(irc.certPath!, "utf-8") } });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", autoConnect: false });
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
  expect(texts(STATUS_BUFFER)).toContain("Connecting to 127.0.0.1:" + irc.port + " (TLS) as goose...");
});

const rejected = () => texts(STATUS_BUFFER).find((t) => t.includes("was rejected")) ?? "";
/** A pin that matches no fakeircd certificate. */
const wrong = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";

test("#180: a self-signed server with its fingerprint in tlsFingerprint connects", async () => {
  // The certificate is new at each start, so start() can't know the pin.
  irc = await FakeIrcd.start({ network: "alpha", tls: true });
  // In lowercase without colons, as a server added without the config file may have it.
  const pin = irc.certFingerprint!.replaceAll(":", "").toLowerCase();
  m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", autoConnect: false, tlsFingerprint: pin });
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
});

test("#180: a certificate that does not match tlsFingerprint stops honk before it sends a byte", async () => {
  await start({ tls: true, tlsFingerprint: wrong }, { tls: true });
  await until(() => rejected() !== "");
  expect(rejected()).toBe(
    `The TLS certificate of 127.0.0.1:${irc.port} was rejected: it does not match "tlsFingerprint" in your config (the server sent ${irc.certFingerprint}).\n` +
      "honk stopped reconnecting. Someone may be between you and the server.\n" +
      "If the server got a new certificate, check its fingerprint on the server itself, put that in your config, and start honk again.",
  );
  expect(irc.received).toEqual([]);
});

test("#180: a self-signed certificate is rejected, with the tlsFingerprint line to add", async () => {
  await start({ tls: true }, { tls: true });
  await until(() => rejected() !== "");
  const pin = irc.certFingerprint;
  expect(rejected()).toBe(
    `The TLS certificate of 127.0.0.1:${irc.port} was rejected: it is self-signed.\n` +
      "honk stopped reconnecting.\n" +
      "Its SHA-256 fingerprint is:\n" +
      `  ${pin}\n` +
      "If this is your own server, check that it matches the one on the server, then type:\n" +
      "  /trust\n" +
      "To trust it at every start, add this to the server in your config:\n" +
      `  "tlsFingerprint": "${pin}"`,
  );
  expect(irc.received).toEqual([]);
});

test("/trust alone pins the certificate honk just rejected, and logs in", async () => {
  await start({ tls: true }, { tls: true });
  await until(() => rejected() !== "");
  expect(server().rejectedFingerprint).toBe(irc.certFingerprint!);
  m.runCommandOn("alpha", "/trust");
  await until(() => server().status === "connected");
  expect(server().config.tlsFingerprint).toBe(irc.certFingerprint!);
  expect(server().rejectedFingerprint).toBeUndefined();
});

test("a new attempt forgets the rejected certificate until it ends", async () => {
  await start({ tls: true }, { tls: true });
  await until(() => rejected() !== "");
  // What each snapshot from here on holds.
  const seen: (string | undefined)[] = [];
  m.subscribe(() => void seen.push(server().rejectedFingerprint));
  await m.connectServer("alpha");
  await until(() => seen.at(-1) !== undefined);
  // While the new attempt ran, /trust alone had nothing to pin.
  expect(seen[0]).toBeUndefined();
});

test("/reload with another port forgets the rejected certificate: it was another address's", async () => {
  irc = await FakeIrcd.start({ network: "alpha", tls: true });
  const configPath = join(tempDir("trust-reload"), "config.json");
  const file = (port: number) =>
    writeFileSync(configPath, JSON.stringify({ servers: [{ id: "alpha", name: "alpha", host: "127.0.0.1", port, tls: true, nick: "goose" }] }));
  file(irc.port);
  m = new IrcManager({ configPath, protocol: FAST_RECONNECT });
  for (const s of readConfigServers(configPath)) m.addServer(s);
  const only = () => m.getSnapshot().servers[0];
  await until(() => only()?.rejectedFingerprint !== undefined);
  // After /disconnect, /reload changes the config without a new attempt.
  m.disconnectServer(only()!.id, "bye");
  file(irc.port + 100);
  expect(m.reloadConfig(NO_CLIENT_CHANGES).lines[0]?.text).toEndWith("updated alpha.");
  await until(() => only()?.config.port === irc.port + 100);
  expect(only()?.rejectedFingerprint).toBeUndefined();
});

/** As behind "ssh -L 6697:irc.fake.test:6697": host 127.0.0.1, and the far server's trusted certificate. */
async function tunnel(config: Partial<ServerConfig>): Promise<void> {
  irc = await FakeIrcd.start({ network: "alpha", tls: true, certName: "irc.fake.test" });
  m = new IrcManager({ protocol: { ...FAST_RECONNECT, ca: readFileSync(irc.certPath!, "utf-8") } });
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", channels: ["#honk"], autoConnect: false, ...config });
  await m.connectServer("alpha");
}

test("#474: a trusted certificate for another name on 127.0.0.1 offers ssh -D and tlsServerName, and no pin", async () => {
  // As behind "ssh -L 6697:irc.fake.test:6697": the certificate is the far server's.
  await tunnel({});
  await until(() => rejected() !== "");
  // The wording is replies.test.ts's: here, that the real certificate's names reach it.
  expect(rejected()).toStartWith(`The TLS certificate of 127.0.0.1:${irc.port} was rejected: it is for irc.fake.test, not 127.0.0.1.`);
  expect(rejected()).toContain(`If this is an SSH tunnel to irc.fake.test, use this instead`);
  expect(rejected()).toEndWith(`  "tlsServerName": "irc.fake.test"`);
  expect(rejected()).not.toContain("/trust");
});

test("#489: a certificate that is not for tlsServerName stops with its name, and no pin", async () => {
  await tunnel({ tlsServerName: "wrong.test" });
  await until(() => rejected() !== "");
  expect(rejected()).toBe(
    `The TLS certificate of 127.0.0.1:${irc.port} was rejected: it is for irc.fake.test, not wrong.test (tlsServerName).\n` +
      "honk stopped reconnecting.\n" +
      'Check "tlsServerName" in your config, then start honk again.',
  );
});

test("#474: an untrusted certificate for another name on 127.0.0.1 is self-signed first: no SSH tunnel hint", async () => {
  // The tunnel line says the certificate is the real one for its names. That holds only
  // because node:tls checks the chain before the name, and reports the chain error.
  irc = await FakeIrcd.start({ network: "alpha", tls: true, certName: "irc.fake.test" });
  m = new IrcManager();
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", autoConnect: false });
  await m.connectServer("alpha");
  await until(() => rejected() !== "");
  expect(rejected()).toContain("was rejected: it is self-signed.");
  expect(rejected()).not.toContain("SSH tunnel");
});

test("#474: through a proxy, a certificate for another name on 127.0.0.1 gets no SSH tunnel hint", async () => {
  // 127.0.0.1 is then the proxy's own machine, such as a bouncer on the SSH host of ssh -D.
  irc = await FakeIrcd.start({ network: "alpha", tls: true, certName: "irc.fake.test" });
  const proxy = await fakeSocks5();
  try {
    m = new IrcManager({ settings: { proxy: `socks5h://127.0.0.1:${proxy.port}` }, protocol: { ca: readFileSync(irc.certPath!, "utf-8") } });
    m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", autoConnect: false });
    await m.connectServer("alpha");
    await until(() => rejected() !== "");
    expect(proxy.requests.length).toBe(1);
    expect(rejected()).toEndWith("it is for irc.fake.test, not 127.0.0.1.\nhonk stopped reconnecting.\nCheck the host and port, then type:\n  /connect");
  } finally {
    await proxy.stop();
  }
});

test("#489: with tlsServerName, a tunnel to 127.0.0.1 sends that name as SNI, checks the certificate against it, and joins, also after a drop", async () => {
  await tunnel({ tlsServerName: "irc.fake.test" });
  await until(() => joined("#honk"));
  expect(irc.servernames).toEqual(["irc.fake.test"]);
  irc.drop();
  await until(() => irc.servernames.length === 2 && server().status === "connected");
  expect(irc.servernames).toEqual(["irc.fake.test", "irc.fake.test"]);
});

test("#489: with tlsFingerprint too, the pin decides, and tlsServerName still goes out as SNI", async () => {
  irc = await FakeIrcd.start({ network: "alpha", tls: true, certName: "irc.fake.test" });
  m = new IrcManager();
  // The certificate is not for wrong.test and no authority signed it: only the pin lets it pass.
  m.addServer({ id: "alpha", name: "alpha", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", autoConnect: false, tlsServerName: "wrong.test", tlsFingerprint: irc.certFingerprint! });
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
  expect(irc.servernames).toEqual(["wrong.test"]);
});

test("#180: /trust with the fingerprint from the error connects", async () => {
  await start({ tls: true }, { tls: true });
  await until(() => rejected() !== "");
  m.handleInput(`/trust ${irc.certFingerprint}`);
  await until(() => server().status === "connected");
  expect(texts(STATUS_BUFFER)).toContain(
    `Trusting the certificate ${irc.certFingerprint} for 127.0.0.1 until honk quits.\nTo keep it, add this to the server in your config:\n  "tlsFingerprint": "${irc.certFingerprint}"`,
  );
});

test("#180: a pin given with -fingerprint that does not match says to fix it with /trust", async () => {
  irc = await FakeIrcd.start({ network: "alpha", tls: true });
  m = new IrcManager();
  m.handleInput(`/connect 127.0.0.1 ${irc.port} -fingerprint ${wrong}`);
  // Added by /connect, so its id is not "alpha".
  const status = () => textsOf((s) => s.config.host === "127.0.0.1", STATUS_BUFFER);
  await until(() => status().some((t) => t.includes("was rejected")));
  expect(status()).toContain(
    `Trusting the certificate ${wrong} for 127.0.0.1. honk remembers it with this server once it logs in.`,
  );
  expect(status().find((t) => t.includes("was rejected"))).toBe(
    `The TLS certificate of 127.0.0.1:${irc.port} was rejected: it does not match the fingerprint you gave honk (the server sent ${irc.certFingerprint}).\n` +
      "honk stopped reconnecting. Someone may be between you and the server.\n" +
      "If you typed it wrong, or the server got a new certificate, check its fingerprint on the server itself, then type:\n" +
      "  /trust <fingerprint>",
  );
});

test("#180: /connect -fingerprint brings back a server closed in this run, pinned", async () => {
  await start({ tls: true }, { tls: true });
  await until(() => rejected() !== "");
  m.handleInput("/close");
  m.handleInput(`/connect 127.0.0.1 ${irc.port} -fingerprint ${irc.certFingerprint}`);
  await until(() => server()?.status === "connected");
});

test("#149: the QUITs of a netsplit batch show, and leave the user list", async () => {
  await inHonk();
  await until(() => server().buffers["#honk"]!.users.some((u) => u.nick === "bob"));
  irc.sendRaw(":fake.irc BATCH +ns1 netsplit irc.a irc.b");
  irc.sendRaw("@batch=ns1 :bob!b@h QUIT :irc.a irc.b");
  irc.sendRaw(":fake.irc BATCH -ns1");
  await until(() => texts("#honk").includes("bob quit (irc.a irc.b)"));
  await until(() => !server().buffers["#honk"]!.users.some((u) => u.nick === "bob"));
});

test("#177: the QUITs of a netsplit and the JOINs of a netjoin name the two servers", async () => {
  await inHonk();
  for (const nick of ["ann", "ben", "cat", "dan"]) irc.sendRaw(`:${nick}!u@h JOIN #honk`);
  await until(() => server().buffers["#honk"]!.users.some((u) => u.nick === "dan"));
  irc.sendRaw(":fake.irc BATCH +ns1 netsplit irc.a irc.b");
  for (const nick of ["ann", "ben", "cat"]) irc.sendRaw(`@batch=ns1 :${nick}!u@h QUIT :irc.a irc.b`);
  irc.sendRaw(":fake.irc BATCH -ns1");
  irc.sendRaw(":fake.irc BATCH +nj1 netjoin irc.a irc.b");
  for (const nick of ["ann", "ben", "cat"]) irc.sendRaw(`@batch=nj1 :${nick}!u@h JOIN #honk`);
  irc.sendRaw(":fake.irc BATCH -nj1");
  irc.sendRaw(":dan!u@h QUIT :bye");
  await until(() => texts("#honk").includes("dan quit (bye)"));
  const events = lines("#honk").flatMap((x) => (x.event ? [x.event] : []));
  expect(events.slice(-7)).toEqual([
    ...["ann", "ben", "cat"].map((nick) => ({ nick, move: "quit" as const, split: "netsplit irc.a <-> irc.b" })),
    ...["ann", "ben", "cat"].map((nick) => ({ nick, move: "join" as const, split: "netjoin irc.a <-> irc.b" })),
    { nick: "dan", move: "quit" as const },
  ]);
});

test("#149: a ZNC playback batch shows its lines", async () => {
  await inHonk();
  const time = new Date(Date.now() - 60_000).toISOString();
  irc.sendRaw(":znc.in BATCH +zp znc.in/playback #honk");
  irc.sendRaw(`@batch=zp;time=${time} :dave!d@h PRIVMSG #honk :old line`);
  irc.sendRaw(":znc.in BATCH -zp");
  await until(() => texts("#honk").includes("old line"));
  expect(lines("#honk").find((x) => x.text === "old line")?.isHistory).toBe(true);
});

test("#44: a failed /history inside a labeled-response batch shows its error", async () => {
  await inHonk();
  irc.holdHistoryIn.add("#honk");
  m.handleInput("/history 10");
  const asked = await irc.waitFor((l) => l.command === "CHATHISTORY" && l.raw.includes("label="));
  const label = /label=([^; ]+)/.exec(asked.raw)![1];
  irc.sendRaw(`@label=${label} :fake.irc BATCH +x labeled-response`);
  irc.sendRaw("@batch=x :fake.irc FAIL CHATHISTORY MESSAGE_ERROR BEFORE #honk :Messages could not be retrieved");
  irc.sendRaw(":fake.irc BATCH -x");
  await until(() => texts("#honk").includes("Could not load history: Messages could not be retrieved."));
});

test("#100: a refused message marks the right line not sent, when the replies come in one read", async () => {
  await inHonk();
  irc.holdEchoes = true;
  irc.ignorePings = true;
  m.handleInput("/msg bob hi");
  m.handleInput("/msg bob there");
  const marker = await irc.waitFor((l) => l.command === "PING" && l.params[0]!.startsWith("honk-w"));
  // As a server answers in order, in one write: the echo of "hi", a refusal of
  // "there", then the PONG for the PING after both.
  irc.sendRaw(
    [
      ":goose!goose@fake.host PRIVMSG bob :hi",
      ":fake.irc 486 goose bob :You must be identified to message bob",
      `:fake.irc PONG fake.irc :${marker.params[0]}`,
    ].join("\r\n"),
  );
  await until(() => lines("bob").every((x) => x.delivery !== "pending"));
  await irc.synced();
  const mine = lines("bob").filter((x) => x.isSelf);
  const byText = Object.fromEntries(mine.map((x) => [x.text, x.delivery ?? "delivered"]));
  expect(byText).toEqual({ hi: "delivered", there: "failed" });
});

test("#179: when the server refuses one cap, honk still gets the others", async () => {
  await start({}, { irc: (i) => i.refusedCaps.add("draft/read-marker") });
  await until(() => server().status === "connected");
  const caps = irc.clientList()[0]!.caps;
  expect(caps).toContain("echo-message");
  expect(caps).toContain("server-time");
  expect(caps).not.toContain("draft/read-marker");
});

test("#151: with a password and no SASL on the server, honk stops and says why", async () => {
  await start({ password: "secret" }, { irc: (i) => i.withheldCaps.add("sasl") });
  // "error" means honk planned no retry: a planned one shows as "reconnecting", with reconnectInfo.
  await until(() => server().status === "error");
  expect(texts(STATUS_BUFFER).at(-1)).toStartWith("Login failed: this server does not offer SASL login.\nhonk stopped reconnecting.\n");
  expect(irc.received.filter((l) => l.command === "USER")).toHaveLength(1);
});

test("#159: a SASL password with letters outside Latin-1 logs in", async () => {
  await start({ password: "pässwörd密码" });
  await until(() => server().status === "connected");
  const payload = received("AUTHENTICATE").map((l) => l.params[0]).find((p) => p !== "PLAIN")!;
  expect(Buffer.from(payload, "base64").toString("utf-8")).toBe("\0goose\0pässwörd密码");
  expect(texts(STATUS_BUFFER)).toContain("Logged in to the account goose.");
});

test("#166: a nick the server calls erroneous stops honk, with the server's reason", async () => {
  await start({}, { irc: (i) => i.refusedNicks.set("goose", "432") });
  await until(() => server().status === "error");
  expect(texts(STATUS_BUFFER).at(-1)).toBe(
    "The server refused the nick goose: Erroneous nickname.\nhonk stopped reconnecting.\nTo try another nick, type:\n  /connect 127.0.0.1 <nick>",
  );
});

const lineStarting = (start: string) => texts(STATUS_BUFFER).filter((t) => t.startsWith(start));

test("the login says where, how and as whom, then which Network the host led to", async () => {
  await start();
  await until(() => joined("#honk"));
  expect(lineStarting("Connected to ")).toEqual([expect.stringMatching(/^Connected to 127\.0\.0\.1:\d+ \(no TLS\) as goose\.$/)]);
  expect(lineStarting("127.0.0.1:")).toEqual([expect.stringMatching(/^127\.0\.0\.1:\d+ is the alpha network\.$/)]);
});

test("a nick in use: the login says which nick honk took, and how to change it", async () => {
  await start({}, { irc: (i) => i.refusedNicks.set("goose", "433") });
  await until(() => lineStarting("Connected to ").length > 0);
  expect(lineStarting("Connected to ")[0]).toMatch(
    /^Connected to 127\.0\.0\.1:\d+ \(no TLS\) as goose_, because goose was not available\.\nTo choose another nick, type:\n {2}\/nick <nick>$/,
  );
});

test("#364: a nick in use: honk tries the server's altNicks, in order", async () => {
  await start({ altNicks: ["goose_", "gooseirc"] }, {
    irc: (i) => ["goose", "goose_"].forEach((n) => i.refusedNicks.set(n, "433")),
  });
  await until(() => lineStarting("Connected to ").length > 0);
  expect(lineStarting("Connected to ")[0]).toMatch(/ as gooseirc, because goose was not available\./);
});

test("#166: a fourth nick in use stops honk instead of a reconnect loop", async () => {
  await start({}, {
    irc: (i) => ["goose", "goose_", "goose__", "goose___"].forEach((n) => i.refusedNicks.set(n, "433")),
  });
  // "error" means honk planned no retry: a planned one shows as "reconnecting", with reconnectInfo.
  await until(() => server().status === "error");
  expect(texts(STATUS_BUFFER).filter((t) => t.includes("is not available, trying"))).toHaveLength(3);
  expect(texts(STATUS_BUFFER).at(-1)).toStartWith("The server refused the nick goose___");
  expect(irc.received.filter((l) => l.command === "USER")).toHaveLength(1);
});

test("#181: a 465 ban stops reconnecting, and /connect still works by hand", async () => {
  await inHonk();
  irc.sendRaw(":fake.irc 465 $NICK :You are banned from this server (K-lined)");
  await until(() => server().status === "error");
  expect(texts(STATUS_BUFFER).at(-1)).toBe(
    "You are banned from this server: You are banned from this server (K-lined).\nhonk stopped reconnecting.\nTo try again, type:\n  /connect",
  );
  m.handleInput("/connect");
  await until(() => server().status === "connected");
});

test("#162: a long /me goes out as several whole actions", async () => {
  await inHonk();
  m.handleInput(`/me ${"waves ".repeat(170)}`);
  await until(() => received("PRIVMSG").length >= 3);
  for (const l of received("PRIVMSG")) {
    expect(Buffer.byteLength(l.raw)).toBeLessThanOrEqual(510);
    expect(l.params[1]).toStartWith("\x01ACTION ");
    expect(l.params[1]).toEndWith("\x01");
  }
});

test("#163: a paste goes out at a safe pace, with one PING per burst", async () => {
  // A burst of 5, then 10 a second. The real pace, DEFAULT_RATE, is 1 a second:
  // too slow for a test, and the bucket works the same.
  const rate = { burst: 5, perSecond: 10 };
  // Without draft/multiline: with it, the paste is one batch (multilineSend.test.ts).
  await inHonk({}, {
    irc: (i) => {
      i.safeRate = false;
      i.withheldCaps.add("draft/multiline");
    },
    protocol: { rate },
  });
  const pingsBefore = received("PING").length;
  // JOIN and CHATHISTORY took tokens at login. Wait until the bucket is full again.
  await Bun.sleep(600);
  const sent = performance.now();
  m.sendLines(Array.from({ length: 8 }, (_, i) => `line ${i}`));
  await until(() => received("PRIVMSG").length === 8);
  // 5 lines go at once, and the other 3 wait for a token each, at 10 a second. A lower
  // bound: a slow machine only makes it take longer.
  expect(performance.now() - sent).toBeGreaterThanOrEqual(250);
  // Window markers, not one PING per line.
  expect(received("PING").length - pingsBefore).toBeLessThan(8);
  await until(() => lines("#honk").filter((x) => x.isSelf && x.kind === "message").every((x) => !x.delivery));
});

test("#164: many long channel names are joined in several JOIN lines", async () => {
  const channels = Array.from({ length: 45 }, (_, i) => `#typescript${String(i).padStart(2, "0")}`);
  await start({ channels });
  await until(() => channels.every((c) => server().buffers[c] !== undefined), 5_000);
  const joins = received("JOIN");
  expect(joins.length).toBeGreaterThan(1);
  for (const l of joins) expect(Buffer.byteLength(l.raw)).toBeLessThanOrEqual(510);
});

test("#188: a network name with an escaped space shows the space", async () => {
  irc = await FakeIrcd.start({ network: "Example\\x20Net" });
  m = new IrcManager();
  m.addServer({ id: "alpha", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", autoConnect: false });
  await m.connectServer("alpha");
  await until(() => server().name === "Example Net");
});

test("#51 and #52: through a bouncer, replayed channels say no 'You joined', and the config's channels are not joined", async () => {
  await start(
    { channels: ["#other"] },
    {
      irc: (i) => {
        i.bouncerNetId = "1";
        i.replayChannels = ["#honk", "#rust"];
      },
    },
  );
  await until(() => texts(STATUS_BUFFER).includes("Rejoined #honk, #rust (restored by the bouncer)."));
  expect(server().buffers["#honk"]).toBeDefined();
  expect(texts("#honk")).not.toContain("You joined #honk");
  await irc.synced();
  expect(received("JOIN")).toHaveLength(0);
  expect(server().buffers["#other"]).toBeUndefined();
});

const SASL_HINT =
  'This server supports SASL, which never sends your password to the nick NickServ. To use it, set "authMethod": "sasl" for this server in your config file (type /save first if the server is not in it yet).';

/** Connects with the NickServ method to a fakeircd whose NickServ is a network service. */
async function startNickserv(setUp: (irc: FakeIrcd) => void = () => {}): Promise<void> {
  await start(
    { authMethod: "NickServ", password: "pw" },
    {
      irc: (i) => {
        i.join("NickServ", "#services");
        i.setWhoisLines("NickServ", ["313 :is a Network Service"]);
        setUp(i);
      },
    },
  );
}

/** Waits for honk's IDENTIFY and answers it with a 900. Returns the IDENTIFY line. */
async function answerIdentify() {
  const identify = await irc.waitFor((l) => l.command === "PRIVMSG" && l.params[0] === "NickServ");
  irc.sendRaw(":fake.irc 900 $NICK goose!goose@fake.host goose :You are now logged in as goose");
  return identify;
}

/** startNickserv, then the login and the autojoin. */
async function nickservLogin(setUp?: (irc: FakeIrcd) => void): Promise<void> {
  await startNickserv(setUp);
  await answerIdentify();
  await until(() => received("JOIN").length === 1);
}

/** A fakeircd setUp that offers sasl with this value, such as "sasl=EXTERNAL". */
const saslCap = (cap: string) => (i: FakeIrcd) => {
  i.withheldCaps.add("sasl");
  i.extraCaps.push(cap);
};

const hints = () => texts(STATUS_BUFFER).filter((t) => t === SASL_HINT).length;

test("the NickServ method on a server that offers SASL: *status suggests SASL, once per run", async () => {
  await nickservLogin();
  expect(hints()).toBe(1);
  // A reconnect, as after sleep, does not say it again.
  irc.received.length = 0;
  irc.drop();
  // The Session rejoins at the MOTD, before the 900: wait for the second login itself.
  await answerIdentify();
  await until(() => texts(STATUS_BUFFER).filter((t) => t === "Logged in to the account goose.").length === 2);
  expect(hints()).toBe(1);
});

test("no SASL hint on a server that does not offer SASL", async () => {
  await nickservLogin((i) => i.withheldCaps.add("sasl"));
  expect(hints()).toBe(0);
});

test(`no SASL hint when the server's SASL has only EXTERNAL, which "sasl" can't use`, async () => {
  await nickservLogin(saslCap("sasl=EXTERNAL"));
  expect(hints()).toBe(0);
});

test(`a SASL hint when the server's list has a mechanism "sasl" uses`, async () => {
  await nickservLogin(saslCap("sasl=EXTERNAL,SCRAM-SHA-256"));
  expect(hints()).toBe(1);
});

test("a SASL hint on ergo, which offers znc.in/playback and znc.in/self-message but is no bouncer", async () => {
  await nickservLogin((i) => i.extraCaps.push("znc.in/playback", "znc.in/self-message"));
  expect(hints()).toBe(1);
});

test("no SASL hint behind a bouncer: its SASL logs you in to the bouncer, not to services", async () => {
  await nickservLogin((i) => (i.bouncerNetId = "1"));
  expect(hints()).toBe(0);
});

test("#513: a NickServ that is not a network service never gets the password, and *status says why", async () => {
  await start({ authMethod: "NickServ", password: "pw" }, { irc: (i) => i.join("NickServ", "#services") });
  await until(() => texts(STATUS_BUFFER).some((t) => t.includes("did not send your password")));
  expect(texts(STATUS_BUFFER)).toContain(
    "NickServ does not show as a network service in WHOIS, so honk did not send your password: while services are down, anyone can take the nick. If you trust it, log in with /msg NickServ IDENTIFY.",
  );
  expect(irc.received.some((l) => l.raw.includes("pw"))).toBe(false);
  // honk's own WHOIS does not show.
  expect(texts(STATUS_BUFFER).join("\n")).not.toContain("NickServ is");
  await until(() => received("JOIN").length === 1);
});

test("#152: NickServ identify goes out after 001, and autojoin waits for 900", async () => {
  await startNickserv();
  const identify = await irc.waitFor((l) => l.command === "PRIVMSG" && l.params[0] === "NickServ");
  expect(identify.params[1]).toBe("IDENTIFY goose pw");
  expect(irc.clientList()[0]!.registered).toBe(true);
  await irc.synced();
  expect(received("JOIN")).toHaveLength(0);
  irc.sendRaw(":fake.irc 900 $NICK goose!goose@fake.host goose :You are now logged in as goose");
  await until(() => received("JOIN").length === 1);
  expect(texts(STATUS_BUFFER)).toContain("Logged in to the account goose.");
  // Nothing went out before registration that the server refused.
  expect(texts(STATUS_BUFFER).some((t) => t.includes("not finished logging you in"))).toBe(false);
});

/** A server at `peer`, as its socket says, reached at fakeircd. */
const at = (peer: string): Partial<SessionOptions> => ({
  transport: { open: async (t, signal) => ({ ...(await tcpTransport.open({ ...t, host: "127.0.0.1" }, signal)), peer }) },
});
const remote = { host: "irc.example.org", password: "hunter2" } as const;

test("#153: a password without TLS to a public address with no STS stops before it is sent, and says what to set", async () => {
  await start(remote, { protocol: at("203.0.113.5") });
  await until(() => texts(STATUS_BUFFER).some((t) => t.startsWith("Not logging in to irc.example.org:")));
  expect(texts(STATUS_BUFFER).at(-1)).toContain("(203.0.113.5)");
  expect(texts(STATUS_BUFFER).at(-1)).toContain('"allowPlaintextPassword": true');
  expect(texts(STATUS_BUFFER).some((t) => t.startsWith("Sending your password"))).toBe(false);
  await Bun.sleep(100);
  // Only CAP LS, to look for STS: no password, no NICK.
  expect(irc.received.map((l) => l.command)).toEqual(["CAP"]);
});

test("#158: a first plain connection to a public address that offers STS moves to TLS, and logs in there", async () => {
  const secure = await FakeIrcd.start({ network: "alpha", tls: true });
  try {
    const ca = readFileSync(secure.certPath!, "utf-8");
    await start(remote, { protocol: { ...at("203.0.113.5"), ca }, irc: (i) => i.extraCaps.push(`sts=port=${secure.port}`) });
    await until(() => secure.received.some((l) => l.command === "AUTHENTICATE"));
    expect(texts(STATUS_BUFFER)).toEqual(
      expect.arrayContaining([
        `Connecting to irc.example.org:${irc.port} (no TLS) as goose...`,
        `The server asks for TLS, so honk connects again on port ${secure.port}.`,
        `Connecting to irc.example.org:${secure.port} (TLS) as goose...`,
      ]),
    );
    expect(texts(STATUS_BUFFER).some((t) => t.startsWith("Not logging in"))).toBe(false);
    expect(irc.received.map((l) => l.command)).toEqual(["CAP"]);
  } finally {
    await secure.stop();
  }
});

test("#153: with allowPlaintextPassword, honk warns and then logs in", async () => {
  await start({ ...remote, allowPlaintextPassword: true }, { protocol: at("203.0.113.5") });
  await until(() => joined("#honk"));
  const status = texts(STATUS_BUFFER);
  const warning = status.findIndex((t) => t.startsWith("Sending your password without TLS"));
  expect(warning).toBeGreaterThan(status.findIndex((t) => t.startsWith("Connecting to irc.example.org")));
  expect(received("AUTHENTICATE").length).toBeGreaterThan(0);
});

test("#153: a Bouncer on the home LAN, by name, gets the password with no flag and no warning", async () => {
  await start({ host: "bouncer.lan", password: "hunter2" }, { protocol: at("192.168.86.253") });
  await until(() => joined("#honk"));
  expect(texts(STATUS_BUFFER).some((t) => t.startsWith("Sending your password without TLS"))).toBe(false);
  expect(received("AUTHENTICATE").length).toBeGreaterThan(0);
});

test("#153: to a Bouncer on this machine, the password goes out with no warning", async () => {
  await inHonk({ password: "hunter2" });
  expect(texts(STATUS_BUFFER).some((t) => t.startsWith("Sending your password without TLS"))).toBe(false);
});

test("#165: a channel joined with a key is rejoined with it after a reconnect", async () => {
  await inHonk();
  irc.setKey("#secret", "pass");
  m.handleInput("/join #secret pass");
  await until(() => server().buffers["#secret"] !== undefined);
  irc.drop();
  await until(() => received("JOIN").filter((l) => l.params[0]?.includes("#secret")).length === 2);
  const rejoin = received("JOIN").filter((l) => l.params[0]?.includes("#secret")).at(-1)!;
  const names = rejoin.params[0]!.split(",");
  expect(rejoin.params[1]?.split(",")[names.indexOf("#secret")]).toBe("pass");
});

test("#172: an action without its closing \\x01 is an action, live and in History; other CTCP is not shown", async () => {
  await inHonk();
  irc.sendRaw(":bob!b@h PRIVMSG #honk :\x01ACTION waves");
  irc.sendRaw(":bob!b@h PRIVMSG #honk :\x01VERSION\x01");
  const time = new Date(Date.now() - 60_000).toISOString();
  irc.sendRaw(":fake.irc BATCH +h chathistory #honk");
  irc.sendRaw(`@batch=h;time=${time} :bob!b@h PRIVMSG #honk :\x01ACTION dances`);
  irc.sendRaw(`@batch=h;time=${time} :bob!b@h PRIVMSG #honk :\x01PING 1\x01`);
  irc.sendRaw(":fake.irc BATCH -h");
  irc.sendRaw(":bob!b@h PRIVMSG #honk :done");
  await until(() => texts("#honk").includes("done"));
  const shown = lines("#honk").filter((x) => x.from === "bob").map((x) => [x.kind, x.text]);
  expect(shown).toEqual([
    ["action", "dances"],
    ["action", "waves"],
    ["message", "done"],
  ]);
});

test("#147: History requests ask for at most the server's page cap", async () => {
  await start({}, { irc: (i) => (i.chathistoryLimit = 30) });
  await until(() => received("CHATHISTORY").some((l) => l.params[0] === "LATEST"));
  expect(received("CHATHISTORY").find((l) => l.params[0] === "LATEST")!.params[3]).toBe("30");
  await until(() => joined("#honk"));
  m.setActive("alpha", "#honk");
  m.handleInput("/history 200");
  // With no line on screen yet, /history asks for the latest.
  const asked = await irc.waitFor((l) => l.command === "CHATHISTORY" && l.raw.includes("label="));
  expect(asked.params[3]).toBe("30");
});

test("#187: the user list sorts nicks without case", async () => {
  await inHonk();
  irc.setUsers("#mixed", ["Zed", "alice", "Bob", "carol", "@Op", "@aop"]);
  m.handleInput("/join #mixed");
  // Not just "> 0": honk lists itself at its own JOIN, before the NAMES reply.
  await until(() => server().buffers["#mixed"]?.users.length === 7);
  expect(server().buffers["#mixed"]!.users.map((u) => u.prefix + u.nick)).toEqual([
    "@aop",
    "@Op",
    "alice",
    "Bob",
    "carol",
    "goose",
    "Zed",
  ]);
});

// ---- Review of the switch: sending, WHOIS, user lists, reconnect ----

/** The most bytes a TOPIC or PART reason may have, as the server relays it to others. */
const relayBudget = (command: string, channel: string) =>
  512 - Buffer.byteLength(`:goose!goose@fake.host ${command} ${channel} :`) - 2;

test("a /topic of 520 characters is cut to fit on a grapheme boundary, and says so", async () => {
  await inHonk();
  // 4 + 4 bytes a grapheme: a cut inside one would leave a broken letter.
  const topic = "👍🏽".repeat(65);
  expect(() => m.handleInput(`/topic ${topic}`)).not.toThrow();
  const sent = await irc.waitFor((l) => l.command === "TOPIC" && l.params.length === 2);
  expect(Buffer.byteLength(sent.raw)).toBeLessThanOrEqual(510);
  expect(topic.startsWith(sent.params[1]!)).toBe(true);
  expect(Buffer.byteLength(sent.params[1]!) % 8).toBe(0);
  expect(Buffer.byteLength(sent.params[1]!)).toBeGreaterThan(relayBudget("TOPIC", "#honk") - 8);
  await until(() => texts("#honk").some((t) => t.startsWith("The topic was too long")));
});

test("a /part with a 520-character reason is cut to fit, and says so in *status", async () => {
  await inHonk();
  const reason = "bye ".repeat(130);
  expect(() => m.handleInput(`/part #honk ${reason}`)).not.toThrow();
  const sent = await irc.waitFor((l) => l.command === "PART");
  expect(Buffer.byteLength(sent.raw)).toBeLessThanOrEqual(510);
  expect(reason.startsWith(sent.params[1]!)).toBe(true);
  expect(Buffer.byteLength(sent.params[1]!)).toBeGreaterThan(relayBudget("PART", "#honk") - 4);
  await until(() => texts(STATUS_BUFFER).some((t) => t.startsWith("The part reason was too long")));
});

test("/msg :bob says the target is wrong, and opens no buffer", async () => {
  await inHonk();
  expect(() => m.handleInput("/msg :bob hi")).not.toThrow();
  await until(() => texts("#honk").at(-1) === 'Can\'t send to ":bob": a nick or channel name can\'t start with ":".');
  expect(server().buffers[":bob"]).toBeUndefined();
  expect(received("PRIVMSG")).toEqual([]);
});

test("no command that can't go out throws out of handleInput", async () => {
  await inHonk();
  const long = "x".repeat(600);
  for (const line of [`/nick ${long}`, `/whois ${long}`, `/msg ${long} hi`, `/part #${long}`]) {
    expect(() => m.handleInput(line)).not.toThrow();
  }
  // Each one said why, in the buffer you are in.
  await until(() => lines("#honk").filter((x) => x.kind === "error").length === 4);
});

test("after a line that could not go out, the next line is still confirmed", async () => {
  await inHonk();
  m.handleInput(`/msg ${"x".repeat(600)} hi`);
  m.setActive("alpha", "#honk");
  m.handleInput("hello");
  await until(() => lines("#honk").some((x) => x.text === "hello" && x.isSelf));
  // No line of the failed /msg waits ahead of it in the send tracking.
  await until(() => lines("#honk").find((x) => x.text === "hello")!.delivery === undefined);
  expect(lines("#honk").some((x) => x.delivery === "pending")).toBe(false);
});

test("a WHOIS whose channels come in several 319 lines shows them all", async () => {
  await inHonk();
  irc.sendRaw(":fake.irc 311 goose dave ~dave fake.host * :Dave");
  irc.sendRaw(":fake.irc 319 goose dave :#a @#b ");
  irc.sendRaw(":fake.irc 319 goose dave :+#c #d");
  irc.sendRaw(":fake.irc 318 goose dave :End of /WHOIS list.");
  await until(() => texts("#honk").some((t) => t.startsWith("dave is in")));
  expect(texts("#honk")).toContain("dave is in #a @#b +#c #d");
});

test("the user lists of open channels empty when honk stops on a ban", async () => {
  await inHonk();
  await until(() => server().buffers["#honk"]!.users.length > 0);
  irc.sendRaw(":fake.irc 465 $NICK :You are banned from this server (K-lined)");
  await until(() => server().status === "error");
  await Bun.sleep(50);
  expect(server().buffers["#honk"]!.users).toEqual([]);
});

test("/connect with another nick quits the old connection with 'Reconnecting'", async () => {
  await inHonk();
  m.handleInput(`/connect 127.0.0.1:${irc.port} gander`);
  const quit = await irc.waitFor((l) => l.command === "QUIT");
  expect(quit.params[0]).toBe("Reconnecting");
  await until(() => server().status === "connected" && server().nick === "gander");
});

test("an STS upgrade shows no reconnect attempt", async () => {
  // The TLS port is closed: only the move to it matters here.
  await start({}, { irc: (i) => i.extraCaps.push("sts=port=1") });
  const seen: (number | undefined)[] = [];
  const off = m.subscribe(() => {
    const s = server();
    if (s.status === "reconnecting") seen.push(s.reconnectInfo?.attempt);
  });
  await until(() => texts(STATUS_BUFFER).some((t) => t.includes("connects again on port 1")));
  await until(() => texts(STATUS_BUFFER).some((t) => t.startsWith("Connecting to 127.0.0.1:1 ")));
  off();
  expect(seen).not.toContain(0);
  expect(texts(STATUS_BUFFER).some((t) => t.includes("(attempt 0)"))).toBe(false);
  // A failed try after the move names the port it tried.
  await until(() => texts(STATUS_BUFFER).some((t) => t.includes("refused the connection")));
  expect(texts(STATUS_BUFFER)).toContain("127.0.0.1:1 refused the connection. Check the host and port.");
});

test("#158: an STS policy from a TLS connection is kept, and the next honk uses TLS though the config says no TLS", async () => {
  irc = await FakeIrcd.start({ network: "alpha", tls: true });
  irc.extraCaps.push("sts=duration=600");
  const ca = readFileSync(irc.certPath!, "utf-8");
  const path = join(tempDir("sts"), "sts.json");
  const alpha = { id: "alpha", name: "alpha", host: "localhost", port: irc.port, nick: "goose", autoConnect: false };

  m = new IrcManager({ protocol: { ca }, sts: fileStsStore(path) });
  m.addServer({ ...alpha, tls: true });
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
  m.disconnectAll();

  // A new honk, as after a restart: only the file remembers the policy.
  m = new IrcManager({ protocol: { ca }, sts: fileStsStore(path) });
  m.addServer({ ...alpha, tls: false });
  await m.connectServer("alpha");
  await until(() => server().status === "connected");
  expect(texts(STATUS_BUFFER)).toContain(
    `Connecting to localhost:${irc.port} (TLS: the server asked for it on an earlier connection) as goose...`,
  );
});

test("with the NickServ method, the rejoin after a reconnect says no 'You joined', though its JOIN comes before the login", async () => {
  await nickservLogin();
  await until(() => joined("#honk"));
  const joins = received("JOIN").length;
  const identify = irc.waitFor((l) => l.command === "PRIVMSG" && l.params[0] === "NickServ", 5000);
  irc.drop();
  // The Session rejoins at the end of the MOTD; honk's ready waits for the 900.
  await until(() => received("JOIN").length > joins);
  await until(() => joined("#honk"));
  await identify;
  irc.sendRaw(":fake.irc 900 $NICK goose!goose@fake.host goose :You are now logged in as goose");
  irc.say("alice", "#honk", "fence");
  await until(() => texts("#honk").includes("fence"));
  expect(texts("#honk").filter((t) => t.startsWith("You joined"))).toEqual([]);
});
