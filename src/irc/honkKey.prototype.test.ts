// PROTOTYPE tests for honkKey.prototype.ts and the weak Ed25519 key check.
import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { weakEd25519 } from "./githubVerify.prototype.ts";
import { loadHonkKey } from "./honkKey.prototype.ts";

const dir = () => mkdtempSync(join(tmpdir(), "honkkey-"));

test("the first load makes the key in a new folder, the next load reads the same key", async () => {
  const path = join(dir(), "state", "identity.key");
  const a = await loadHonkKey(path);
  const b = await loadHonkKey(path);
  expect(Buffer.from(b.pub).toString("hex")).toBe(Buffer.from(a.pub).toString("hex"));
});

test("a damaged key file throws and is left as it was", async () => {
  const path = join(dir(), "identity.key");
  writeFileSync(path, "{not json");
  await expect(loadHonkKey(path)).rejects.toThrow("is not a honk key");
  expect(readFileSync(path, "utf8")).toBe("{not json");
});

test("a key file honk cannot read throws instead of making a new key", async () => {
  const path = join(dir(), "identity.key");
  await loadHonkKey(path);
  const before = readFileSync(path, "utf8");
  chmodSync(path, 0o000);
  try {
    await expect(loadHonkKey(path)).rejects.toThrow("could not be read");
  } finally {
    chmodSync(path, 0o600);
  }
  expect(readFileSync(path, "utf8")).toBe(before);
});

test("two loads at the same moment end with one key", async () => {
  const path = join(dir(), "identity.key");
  const [a, b] = await Promise.all([loadHonkKey(path), loadHonkKey(path)]);
  expect(Buffer.from(a.pub).toString("hex")).toBe(Buffer.from(b.pub).toString("hex"));
});

test("small-order and non-canonical Ed25519 keys are weak, a real key is not", () => {
  const p = 2n ** 255n - 19n;
  const y8 = 0x7a03ac9277fdc74ec6cc392cfa53202a0f67100d760b3cba4fd84d3d706a17c7n;
  const enc = (y: bigint, sign = 0) => {
    const b = new Uint8Array(32);
    for (let i = 0; i < 32; i++) b[i] = Number((y >> BigInt(8 * i)) & 255n);
    b[31]! |= sign << 7;
    return b;
  };
  for (const y of [1n, p - 1n, 0n, y8, p - y8, p, p + 1n]) {
    expect(weakEd25519(enc(y))).toBe(true);
    expect(weakEd25519(enc(y, 1))).toBe(true);
  }
  // The public key of RFC 8032 test 1.
  expect(weakEd25519(Buffer.from("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a", "hex"))).toBe(false);
});
