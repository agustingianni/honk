/**
 * honk behind "ssh -L 6697:irc.libera.chat:6697": the host is 127.0.0.1, but the
 * certificate is the real server's (#474). FakeIrcd stands in for the far end.
 */

import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { FakeIrcd } from "../../dev/fakeircd/server.ts";
import { until } from "../../dev/fakeircd/testing.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";

let irc: FakeIrcd | undefined;
let m: IrcManager | undefined;

afterEach(async () => {
  m?.disconnectAll();
  await irc?.stop();
});

const texts = () => m!.getSnapshot().servers[0]?.buffers[STATUS_BUFFER]?.messages.map((x) => x.text) ?? [];

test("a certificate for another name on 127.0.0.1 says how to trust it through an SSH tunnel", async () => {
  irc = await FakeIrcd.start({ tls: true, certName: "irc.fake.test" });
  // The certificate is trusted, so only its name is wrong.
  m = new IrcManager({ protocol: { ca: readFileSync(irc.certPath!, "utf-8") } });
  m.addServer({ id: "fake", name: "fake", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", autoConnect: false });
  await m.connectServer("fake");
  await until(() => texts().some((t) => t.includes("was rejected")));
  expect(texts().find((t) => t.includes("was rejected"))).toBe(
    `The TLS certificate of 127.0.0.1:${irc.port} was rejected: it is for irc.fake.test, not 127.0.0.1. honk stopped reconnecting. ` +
      'Check the host and port, then type /connect. If this is an SSH tunnel, trust this certificate with /trust or "tlsFingerprint".',
  );
});

test("/trust with the fingerprint of that certificate connects", async () => {
  irc = await FakeIrcd.start({ tls: true, certName: "irc.fake.test" });
  m = new IrcManager({ protocol: { ca: readFileSync(irc.certPath!, "utf-8") } });
  m.addServer({ id: "fake", name: "fake", host: "127.0.0.1", port: irc.port, tls: true, nick: "goose", autoConnect: false });
  await m.connectServer("fake");
  await until(() => texts().some((t) => t.includes("was rejected")));
  m.handleInput(`/trust ${irc.certFingerprint}`);
  await until(() => m!.getSnapshot().servers[0]?.status === "connected");
});
