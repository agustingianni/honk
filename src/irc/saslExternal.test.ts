import { afterEach, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { makeSelfSignedCert, until } from "../../dev/fakeircd/testing.ts";
import { loadConfig } from "../config.ts";
import { tempDir } from "../testTempDir.ts";
import type { ServerConfig } from "../types.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";

/** saslExternal logs in with the client certificate in "tlsCert" and "tlsKey" (#157). */

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
});

/** Starts a TLS FakeIrcd and connects to it with `server` (host, port and pin filled in). */
async function connect(server: Partial<ServerConfig>): Promise<void> {
  irc = await FakeIrcd.start({ tls: true });
  m = new IrcManager();
  m.addServer({ id: "fake", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", tlsFingerprint: irc.certFingerprint!, ...server });
}

test("saslExternal shows the certificate from tlsCert and tlsKey, and the server logs honk in with it", async () => {
  const dir = tempDir("sasl-external");
  makeSelfSignedCert(dir, "goose-cert");
  // Relative paths start at the config file's folder.
  const path = join(dir, "config.json");
  writeFileSync(path, JSON.stringify({ servers: [{ host: "h", authMethod: "saslExternal", tlsCert: "cert.pem", tlsKey: "key.pem" }] }));
  const { authMethod, clientCert } = loadConfig(["--config", path]).servers[0]!;
  await connect({ authMethod, clientCert });
  await until(() => irc!.clientList().some((c) => c.registered));
  expect(irc!.clientList()).toEqual([expect.objectContaining({ nick: "goose", account: "goose-cert" })]);
});

test("without a certificate, the server's SASL EXTERNAL fails, as a real server's would", async () => {
  // The config refuses saslExternal without tlsCert, so this skips the config.
  await connect({ authMethod: "saslExternal" });
  const status = () => findBuffer(m!.getSnapshot().servers.find((s) => s.id === "fake"), STATUS_BUFFER)?.messages.map((x) => x.text) ?? [];
  await until(() => status().some((t) => t.startsWith("Login failed")));
  expect(irc!.clientList().some((c) => c.account !== null)).toBe(false);
});
