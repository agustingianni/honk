import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { DccFileReceiver } from "../../../dev/fakeircd/dccPeer.ts";
import { until } from "../../../dev/fakeircd/testing.ts";
import { tempDir } from "../../testTempDir.ts";
import { FileSend, listenOnPort, offerName, openToSend, sendRoute } from "./send.ts";
import { DEFAULT_TIMEOUTS, type TransferEnd } from "./transfer.ts";

describe("offerName", () => {
  test("is the base name, cleaned, with no quotes", () => {
    expect(offerName("/home/goose/my notes.txt")).toBe("my notes.txt");
    expect(offerName("/tmp/a\u202Etxt.exe")).toBe("atxt.exe");
    expect(offerName('/tmp/say "hi".txt')).toBe("say hi.txt");
    expect(offerName("/tmp/line\r\nbreak\x01DCC.txt")).toBe("linebreakDCC.txt");
  });
});

describe("openToSend", () => {
  test("opens a regular file and gives its size and name", () => {
    const dir = tempDir("send");
    writeFileSync(join(dir, "notes.txt"), "hello");
    const file = openToSend(join(dir, "notes.txt"));
    expect(file).toMatchObject({ size: 5, name: "notes.txt" });
  });

  test("refuses a folder, a missing file, an unreadable file and a device", () => {
    const dir = tempDir("send");
    mkdirSync(join(dir, "folder"));
    writeFileSync(join(dir, "secret"), "x");
    chmodSync(join(dir, "secret"), 0o000);
    expect(() => openToSend(join(dir, "folder"))).toThrow("it is a folder");
    expect(() => openToSend(join(dir, "missing"))).toThrow("there is no such file");
    if (process.getuid?.() !== 0) expect(() => openToSend(join(dir, "secret"))).toThrow("honk may not read it");
    expect(() => openToSend("/dev/null")).toThrow("it is not a regular file");
  });

  test("follows a symlink, and offers the name you typed", () => {
    const dir = tempDir("send");
    writeFileSync(join(dir, "report-2026.pdf"), "pdf");
    symlinkSync(join(dir, "report-2026.pdf"), join(dir, "latest.pdf"));
    symlinkSync(join(dir, "folder-gone"), join(dir, "dangling"));
    expect(openToSend(join(dir, "latest.pdf"))).toMatchObject({ size: 3, name: "latest.pdf" });
    expect(() => openToSend(join(dir, "dangling"))).toThrow("there is no such file");
  });
});

describe("sendRoute", () => {
  test("publicAddress is offered as it is, and honk listens on the server connection's address", () => {
    expect(sendRoute({ publicAddress: "203.0.113.5", passive: "auto" }, "192.168.1.5")).toEqual({
      passive: false,
      address: "203.0.113.5",
      bind: "192.168.1.5",
    });
    // IPv6 next to IPv4: on every IPv6 address.
    expect(sendRoute({ publicAddress: "2001:db8::5", passive: "auto" }, "192.168.1.5")).toMatchObject({ bind: "::" });
    // A bouncer or tunnel on this computer: the router can't forward to 127.0.0.1.
    expect(sendRoute({ publicAddress: "203.0.113.5", passive: "auto" }, "127.0.0.1")).toMatchObject({ bind: "0.0.0.0" });
  });

  test("a public address of the connection is active, a private one passive", () => {
    expect(sendRoute({ passive: "auto" }, "8.8.4.4")).toEqual({ passive: false, address: "8.8.4.4", bind: "8.8.4.4" });
    expect(sendRoute({ passive: "auto" }, "::ffff:8.8.4.4")).toMatchObject({ passive: false, address: "8.8.4.4" });
    expect(sendRoute({ passive: "auto" }, "192.168.1.5")).toEqual({
      passive: true,
      address: "192.168.1.5",
      why: "your address 192.168.1.5 is private",
    });
    expect(sendRoute({ passive: "auto" }, "100.64.1.2")).toMatchObject({ passive: true });
    expect(sendRoute({ passive: "auto" }, "2a02:1:2:3::99")).toMatchObject({
      passive: true,
      why: "your address 2a02:1:2:3::99 is IPv6, which many clients and routers do not take for DCC",
    });
    expect(sendRoute({ passive: "auto" }, undefined)).toMatchObject({ passive: true, why: "honk does not know your IP address" });
  });

  test('"never" and "always" decide alone', () => {
    expect(sendRoute({ passive: "never" }, "192.168.1.5")).toMatchObject({ passive: false, address: "192.168.1.5" });
    expect(sendRoute({ passive: "never" }, undefined)).toEqual({
      error: 'honk does not know your IP address.\nAdd your public IP address to "dcc" in your config:\n  "publicAddress": "<your IP address>"',
    });
    expect(sendRoute({ publicAddress: "203.0.113.5", passive: "always" }, "8.8.4.4")).toMatchObject({
      passive: true,
      address: "203.0.113.5",
    });
  });
});

describe("listenOnPort", () => {
  test("takes the next port when one is in use, and says when none is free", async () => {
    const a = await listenOnPort("127.0.0.1", [0, 0]);
    const port = a.port;
    await expect(listenOnPort("127.0.0.1", [port, port])).rejects.toThrow(`no port from ${port} to ${port} is free`);
    a.server.close();
  });
});

/** A file of `size` bytes in a temp folder, open to send. */
function file(size: number) {
  const dir = tempDir("send");
  const data = new Uint8Array(size).map((_, i) => (i * 13) % 256);
  writeFileSync(join(dir, "data.bin"), data);
  return { data, file: openToSend(join(dir, "data.bin")) };
}

describe("FileSend", () => {
  test("sends the whole file to the first connection, and refuses a second", async () => {
    const { data, file: f } = file(200_000);
    const ends: TransferEnd[] = [];
    const send = new FileSend({ file: f, passive: false, done: (e) => void ends.push(e) });
    const { server, port } = await listenOnPort("127.0.0.1", [0, 0]);
    send.listen(server);
    const first = DccFileReceiver.connect("127.0.0.1", port);
    expect(new Uint8Array(await first.finished)).toEqual(data);
    await until(() => ends.length === 1);
    expect(ends).toEqual([{ ok: true }]);
    expect(send.bytes).toBe(200_000);
    // The port is closed now.
    const second = DccFileReceiver.connect("127.0.0.1", port);
    expect((await second.finished).length).toBe(0);
  });

  test("a receiver that stops early is a failure", async () => {
    const { file: f } = file(500_000);
    const ends: TransferEnd[] = [];
    const send = new FileSend({ file: f, passive: false, done: (e) => void ends.push(e) });
    const { server, port } = await listenOnPort("127.0.0.1", [0, 0]);
    send.listen(server);
    DccFileReceiver.connect("127.0.0.1", port, { closeAfter: 1000 });
    await until(() => ends.length === 1);
    expect(ends[0]).toMatchObject({ ok: false, reason: expect.stringContaining("the other side closed the connection after") });
  });

  test("a receiver that sends no acks and closes at the end is told apart from one that stops early", async () => {
    const { file: f } = file(50_000);
    const ends: TransferEnd[] = [];
    const send = new FileSend({ file: f, passive: false, done: (e) => void ends.push(e) });
    const { server, port } = await listenOnPort("127.0.0.1", [0, 0]);
    send.listen(server);
    DccFileReceiver.connect("127.0.0.1", port, { silent: true, closeAfter: 50_000 });
    await until(() => ends.length === 1);
    expect(ends).toEqual([
      { ok: false, reason: "the other side closed the connection after honk sent all 50000 bytes, but it confirmed only 0" },
    ]);
  });

  test("nobody connecting ends it after the wait, and closes the port", async () => {
    const { file: f } = file(10);
    const ends: TransferEnd[] = [];
    const send = new FileSend({ file: f, passive: false, timeouts: { ...DEFAULT_TIMEOUTS, offerMs: 100 }, done: (e) => void ends.push(e) });
    const { server, port } = await listenOnPort("127.0.0.1", [0, 0]);
    send.listen(server);
    await until(() => ends.length === 1);
    expect(ends).toEqual([{ ok: false, reason: "nobody connected in 0 seconds" }]);
    const late = DccFileReceiver.connect("127.0.0.1", port);
    expect((await late.finished).length).toBe(0);
  });

  test("passive: connects to the receiver and sends the file", async () => {
    const { data, file: f } = file(70_000);
    const ends: TransferEnd[] = [];
    const receiver = await DccFileReceiver.listen();
    const send = new FileSend({ file: f, passive: true, done: (e) => void ends.push(e) });
    send.connect("127.0.0.1", receiver.port);
    expect(new Uint8Array(await receiver.finished)).toEqual(data);
    await until(() => ends.length === 1);
    expect(ends).toEqual([{ ok: true }]);
    receiver.stop();
  });

  test("an empty file is sent as soon as the receiver connects", async () => {
    const { file: f } = file(0);
    const ends: TransferEnd[] = [];
    const send = new FileSend({ file: f, passive: false, done: (e) => void ends.push(e) });
    const { server, port } = await listenOnPort("127.0.0.1", [0, 0]);
    send.listen(server);
    DccFileReceiver.connect("127.0.0.1", port);
    await until(() => ends.length === 1);
    expect(ends).toEqual([{ ok: true }]);
  });
});
