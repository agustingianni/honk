import { describe, expect, test } from "bun:test";
import { decodeLine, LineFramer } from "./framer.ts";

const enc = new TextEncoder();

/** Pushes the chunks and returns the lines, with "<too-long n>" for a dropped one. */
function run(chunks: (string | Uint8Array)[], max?: number): string[] {
  const f = new LineFramer(max);
  const out: string[] = [];
  for (const c of chunks) {
    for (const e of f.push(typeof c === "string" ? enc.encode(c) : c)) {
      out.push(e.kind === "line" ? decodeLine(e.bytes).text : `<too-long ${e.bytes}>`);
    }
  }
  return out;
}

describe("LineFramer", () => {
  test("a UTF-8 character cut between two reads arrives whole (#148)", () => {
    const b = enc.encode("PRIVMSG #a :café\r\n");
    expect(run([b.subarray(0, 15), b.subarray(15)])).toEqual(["PRIVMSG #a :café"]);
  });
  test("LF alone ends a line", () => expect(run(["PING a\nPING b\n"])).toEqual(["PING a", "PING b"]));
  test("CR alone does not", () => expect(run(["PING a\rPING b\r\n"])).toEqual(["PING a\rPING b"]));
  test("\\r\\r\\n ends a line", () => expect(run(["PING a\r\r\n"])).toEqual(["PING a"]));
  test("empty lines are skipped", () => expect(run(["\r\n\nPING a\r\n\r\n"])).toEqual(["PING a"]));
  test("one byte per read", () => {
    const b = enc.encode("@time=x :n!u@h PRIVMSG #a :😀 ok\r\n");
    expect(run([...b].map((x) => new Uint8Array([x])))).toEqual(["@time=x :n!u@h PRIVMSG #a :😀 ok"]);
  });
  test("a line that is too long is dropped once, and the next line is kept", () => {
    const chunks = ["PING a\r\n", "x".repeat(30), "x".repeat(30), "x".repeat(30) + "\r\nPING b\r\n"];
    expect(run(chunks, 64)).toEqual(["PING a", "<too-long 91>", "PING b"]);
  });
  test("a line that is too long, in one chunk", () => {
    expect(run(["y".repeat(100) + "\r\nPING c\r\n"], 64)).toEqual(["<too-long 101>", "PING c"]);
  });
  test("a line of exactly the limit is kept", () => expect(run(["z".repeat(61) + "\r\n"], 64)).toEqual(["z".repeat(61)]));
  test("a line that has not ended stays buffered", () => {
    const f = new LineFramer();
    expect([...f.push(enc.encode("PING a\r\nPIN"))].length).toBe(1);
    expect(f.buffered).toBe(3);
  });
});

describe("decodeLine (#184)", () => {
  test("Latin-1 falls back to windows-1252", () => {
    expect(decodeLine(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x20, 0x80]))).toEqual({
      text: "café €",
      encoding: "windows-1252",
    });
  });
  test("valid UTF-8 stays UTF-8", () => {
    expect(decodeLine(enc.encode("日本"))).toEqual({ text: "日本", encoding: "utf-8" });
  });
  test("a BOM at the start of a line stays", () => {
    expect(decodeLine(enc.encode("﻿hi")).text).toBe("﻿hi");
  });
});
