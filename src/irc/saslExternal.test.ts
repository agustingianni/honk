import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { loadConfig } from "../config.ts";
import { tempDir } from "../testTempDir.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

/** saslExternal logs in with the client certificate in "tlsCert" and "tlsKey" (#157). */

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
});

/** A self-signed client certificate for `cn`, in cert.pem and key.pem in `dir`. Needs openssl, as FakeIrcd does. */
function makeClientCert(dir: string, cn: string): void {
  execFileSync(
    "openssl",
    ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "2", "-subj", `/CN=${cn}`,
      "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")],
    { stdio: "ignore" },
  );
}

/** Loads a config file in a new folder with this one server, after `prepare` fills the folder. */
async function connect(server: Record<string, unknown>, prepare: (dir: string) => void = () => {}) {
  irc = await FakeIrcd.start({ tls: true });
  const dir = tempDir("sasl-external");
  prepare(dir);
  const path = join(dir, "config.json");
  const entry = { id: "fake", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", tlsFingerprint: irc.certFingerprint, ...server };
  writeFileSync(path, JSON.stringify({ servers: [entry] }));
  m = new IrcManager();
  m.addServer(loadConfig(["--config", path]).servers[0]!);
  return m;
}

test("saslExternal shows the certificate from tlsCert and tlsKey, and the server logs honk in with it", async () => {
  // Relative paths start at the config file's folder.
  await connect({ authMethod: "saslExternal", tlsCert: "cert.pem", tlsKey: "key.pem" }, (dir) => makeClientCert(dir, "goose-cert"));
  await until(() => irc!.clientList().some((c) => c.registered));
  expect(irc!.clientList()).toEqual([expect.objectContaining({ nick: "goose", account: "goose-cert" })]);
});

test("without a certificate, the server's SASL EXTERNAL fails, as a real server's would", async () => {
  // The config refuses saslExternal without tlsCert, so this server skips the config.
  irc = await FakeIrcd.start({ tls: true });
  m = new IrcManager();
  m.addServer({ id: "fake", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", authMethod: "saslExternal", tlsFingerprint: irc.certFingerprint! });
  const status = () => m!.getSnapshot().servers.find((s) => s.id === "fake")?.buffers[STATUS_BUFFER]?.messages.map((x) => x.text) ?? [];
  await until(() => status().some((t) => t.startsWith("Login failed")));
  expect(irc.clientList().some((c) => c.account !== null)).toBe(false);
});
