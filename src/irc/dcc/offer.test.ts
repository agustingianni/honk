import { describe, expect, test } from "bun:test";
import { formatSize, offerAddress, offerText, parseAddress, parseDccOffer, rejectText, MAX_OFFER_NAME } from "./offer.ts";

describe("parseDccOffer", () => {
  test("reads a SEND with an IPv4 number, a port and a size", () => {
    expect(parseDccOffer("SEND notes.txt 3232235777 5000 1200")).toEqual({
      ok: true,
      offer: { type: "SEND", file: "notes.txt", address: "192.168.1.1", port: 5000, size: 1200 },
    });
  });

  test("reads a quoted file name with spaces, an IPv6 address and a passive token", () => {
    expect(parseDccOffer('send "my notes.txt" 2001:DB8::5 0 1200 42')).toEqual({
      ok: true,
      offer: { type: "SEND", file: "my notes.txt", address: "2001:db8::5", port: 0, size: 1200, token: "42" },
    });
  });

  test("reads a CHAT, whose argument is unused", () => {
    expect(parseDccOffer("CHAT chat 3232235777 5001")).toEqual({
      ok: true,
      offer: { type: "CHAT", address: "192.168.1.1", port: 5001 },
    });
  });

  test("refuses broken quotes, as in WeeChat CVE-2017-8073 and WSA-2026-5", () => {
    expect(parseDccOffer('SEND "notes.txt 3232235777 5000 1200')).toMatchObject({ ok: false, reason: "its file name has no closing quote" });
    expect(parseDccOffer('SEND "a"b 3232235777 5000 1200')).toMatchObject({ ok: false });
    expect(parseDccOffer('SEND "" 3232235777 5000 1200')).toMatchObject({ ok: false, reason: "it has no file name" });
    expect(parseDccOffer('SEND " 1 2')).toMatchObject({ ok: false });
  });

  test("refuses a host name, so no offer makes honk look up a name in DNS", () => {
    expect(parseDccOffer("SEND notes.txt evil.example 5000 1200")).toMatchObject({ ok: false, reason: "its address is not an IP address" });
    expect(parseDccOffer("SEND notes.txt fe80::1%eth0 5000 1200")).toMatchObject({ ok: false });
  });

  test("refuses numbers out of range, never wrapping them around", () => {
    expect(parseDccOffer("SEND a 4294967296 5000 1")).toMatchObject({ ok: false, reason: "its address is not an IP address" });
    expect(parseDccOffer("SEND a 3232235777 65536 1")).toMatchObject({ ok: false, reason: "its port is not a number from 0 to 65535" });
    expect(parseDccOffer("SEND a 3232235777 -1 1")).toMatchObject({ ok: false });
    expect(parseDccOffer("SEND a 3232235777 5000 -5")).toMatchObject({ ok: false, reason: "its size is not a whole number of bytes" });
    expect(parseDccOffer("SEND a 3232235777 5000 99999999999999999999")).toMatchObject({ ok: false });
    expect(parseDccOffer("SEND a 3232235777 5000 1e9")).toMatchObject({ ok: false });
    expect(parseDccOffer("SEND a 3232235777 5000 1 2 3")).toMatchObject({ ok: false });
  });

  test("refuses a file name longer than the limit, as mIRC's DCC SEND overflow was", () => {
    expect(parseDccOffer(`SEND ${"a".repeat(MAX_OFFER_NAME + 1)} 3232235777 5000 1`)).toMatchObject({ ok: false });
    expect(parseDccOffer(`SEND ${"a".repeat(MAX_OFFER_NAME)} 3232235777 5000 1`)).toMatchObject({ ok: true });
  });

  test("says which type it does not support", () => {
    expect(parseDccOffer("RESUME notes.txt 5000 100")).toMatchObject({ ok: false, type: "RESUME" });
    expect(parseDccOffer("SSEND notes.txt 1 5000 100")).toMatchObject({ ok: false, type: "SSEND" });
    expect(parseDccOffer("")).toMatchObject({ ok: false, type: "" });
  });
});

describe("addresses and the offer text", () => {
  test("parseAddress and offerAddress are inverses for IPv4", () => {
    expect(parseAddress("2130706433")).toBe("127.0.0.1");
    expect(parseAddress("0")).toBe("0.0.0.0");
    expect(parseAddress("10.0.0.1")).toBe("10.0.0.1");
    expect(offerAddress("127.0.0.1")).toBe("2130706433");
    expect(offerAddress("255.255.255.255")).toBe("4294967295");
    expect(offerAddress("::1")).toBe("::1");
  });

  test("rejectText gives the name without quotes, as irssi and mIRC send it", () => {
    expect(rejectText("my notes.txt")).toBe("DCC REJECT SEND my notes.txt");
  });

  test("offerText quotes a name with a space, and parses back to the same offer", () => {
    const offer = { type: "SEND", file: "my notes.txt", address: "192.168.1.1", port: 5000, size: 1200 } as const;
    expect(offerText(offer)).toBe('DCC SEND "my notes.txt" 3232235777 5000 1200');
    expect(parseDccOffer(offerText(offer).slice(4))).toEqual({ ok: true, offer });
    expect(offerText({ type: "CHAT", address: "::1", port: 6000 })).toBe("DCC CHAT chat ::1 6000");
  });

  test("formatSize", () => {
    expect(formatSize(1)).toBe("1 byte");
    expect(formatSize(999)).toBe("999 bytes");
    expect(formatSize(1200)).toBe("1.2 KB");
    expect(formatSize(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
