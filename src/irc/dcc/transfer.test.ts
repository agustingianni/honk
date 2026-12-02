import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { DccFileSender } from "../../../dev/fakeircd/dccPeer.ts";
import { tempDir } from "../../testTempDir.ts";
import { downloadFolder, openDownload } from "./fileName.ts";
import { ackBytes, DEFAULT_TIMEOUTS, FileReceive, type TransferEnd } from "./transfer.ts";

/** Receives from `sender` into a new file; resolves with how it ended and the path of its .part. */
function receive(sender: DccFileSender, size: number, timeouts = { ...DEFAULT_TIMEOUTS, connectMs: 2000, idleMs: 2000 }) {
  const { fd, part: path, discard } = openDownload(downloadFolder(tempDir("dcc")), "notes.txt", async () => undefined);
  return new Promise<{ end: TransferEnd; path: string }>((resolve) => {
    new FileReceive({ address: "127.0.0.1", port: sender.port, size, fd, discard, timeouts, done: (end) => resolve({ end, path }) });
  });
}

describe("FileReceive", () => {
  test("acks are the byte count in 32 bits, network byte order", () => {
    expect([...ackBytes(1200)]).toEqual([0, 0, 4, 0xb0]);
    expect([...ackBytes(2 ** 32 + 5)]).toEqual([0, 0, 0, 5]);
  });

  test("receives a whole file and acks it", async () => {
    const data = new Uint8Array(200_000).map((_, i) => i % 251);
    const sender = await DccFileSender.start(data);
    const { end, path } = await receive(sender, data.length);
    expect(end).toEqual({ ok: true });
    expect(new Uint8Array(readFileSync(path))).toEqual(data);
    await sender.finished;
    expect(sender.acks.at(-1)).toBe(data.length);
    sender.stop();
  });

  test("an oversized transfer stops at the offered size: the extra bytes are never written", async () => {
    const sender = await DccFileSender.start(Buffer.from("hello"), { extra: new Uint8Array(100_000).fill(65) });
    const { end, path } = await receive(sender, 5);
    expect(end).toEqual({ ok: true });
    expect(readFileSync(path, "utf8")).toBe("hello");
    sender.stop();
  });

  test("a transfer that ends early fails, and the incomplete file is deleted", async () => {
    const sender = await DccFileSender.start(Buffer.from("hello world"), { stopAfter: 5 });
    const { end, path } = await receive(sender, 11);
    expect(end).toEqual({ ok: false, reason: "the sender closed the connection after 5 of 11 bytes" });
    expect(existsSync(path)).toBe(false);
    sender.stop();
  });

  test("an idle transfer times out, and the file is deleted", async () => {
    const sender = await DccFileSender.start(Buffer.from("hello"), { silent: true });
    const { end, path } = await receive(sender, 5, { ...DEFAULT_TIMEOUTS, connectMs: 2000, idleMs: 200 });
    expect(end.ok).toBe(false);
    expect(end.ok === false && end.reason).toMatch(/^nothing came for/);
    expect(existsSync(path)).toBe(false);
    sender.stop();
  });

  test("a port with nobody listening fails", async () => {
    const sender = await DccFileSender.start(Buffer.from("x"));
    sender.stop();
    await Bun.sleep(20);
    const { end } = await receive(sender, 1);
    expect(end).toEqual({ ok: false, reason: "ECONNREFUSED" });
  });
});
