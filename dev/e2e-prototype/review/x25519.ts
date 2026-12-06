// @ts-nocheck -- PROTOTYPE review proof, copied as it ran
import { deriveKeys, newKeyPair, parseWire, maxPlainBytes } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";
const hex = (h: string) => new Uint8Array(Buffer.from(h, "hex"));
const le = (n: bigint) => { const b = new Uint8Array(32); for (let i = 0; i < 32; i++) { b[i] = Number(n & 0xffn); n >>= 8n; } return b; };
const p = 2n ** 255n - 19n;
// Small-order points (RFC 7748 / libsodium blocklist) and non-canonical forms.
const small: [string, Uint8Array][] = [
  ["0", le(0n)], ["1", le(1n)],
  ["order8 a", hex("e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800")],
  ["order8 b", hex("5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157")],
  ["p-1", le(p - 1n)], ["p", le(p)], ["p+1", le(p + 1n)],
  ["p+order8a", le(p + 0x00b8495f16056286fdb1329ceb8d09da6ac49ff1fae35616aeb8413b7c7aebe0n)],
  ["2^255-1", le(2n ** 255n - 1n)], ["2^256-1 (high bit)", le(2n ** 256n - 1n)],
];
const me = await newKeyPair();
for (const [name, pt] of small) {
  try {
    await deriveKeys("AAAAAAAAAAAA", me.priv, me.pub, pt, pt);
    console.log(`${name}: ACCEPTED`);
  } catch (e) { console.log(`${name}: rejected (${(e as Error).message})`); }
}
// High bit: same secret, different encoding, different code.
const peer = await newKeyPair();
const flipped = new Uint8Array(peer.pub); flipped[31]! |= 0x80;
const k1 = await deriveKeys("AAAAAAAAAAAA", me.priv, me.pub, peer.pub, peer.pub);
try {
  const k2 = await deriveKeys("AAAAAAAAAAAA", me.priv, me.pub, flipped, flipped);
  console.log("high-bit-set peer key accepted; code", k1.code, "vs", k2.code);
} catch (e) { console.log("high-bit rejected", (e as Error).message); }
// Parser edge cases.
const cases = ["+honk-e2e 1 key AAAAAAAAAAAA " + "A".repeat(43), "+honk-e2e 1 key AAAAAAAAAAAA " + "A".repeat(42) + "B",
  "+honk-e2e 1 m AAAAAAAAAAAA " + "A".repeat(700), "+honk-e2e 1 m AAAAAAAAAAAA " + "A".repeat(701), "+honk-e2e 1 end AAAAAAAAAAAA\r",
  "+honk-e2e 1 end AAAAAAAAAAAA\n"];
for (const c of cases) console.log(JSON.stringify(c.slice(0, 40) + (c.length > 40 ? `...(${c.length})` : "")), "->", parseWire(c)?.op ?? "undefined");
console.log("maxPlainBytes(400)=", maxPlainBytes(400), " (1000)=", maxPlainBytes(1000), "b64 of max+25 at 1000:", Math.ceil((maxPlainBytes(1000) + 25) * 4 / 3));
