import { describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileStsStore } from "./sts.ts";

const NOW = 1_000_000;
const policy = (port = 6697) => ({ port, duration: 600, expiresAt: NOW + 600_000 });
const dir = () => mkdtempSync(join(tmpdir(), "honk-sts-"));

describe("fileStsStore", () => {
  test("a policy is read back by a new store, as after a restart", () => {
    const path = join(dir(), "sts.json");
    fileStsStore(path).set("irc.libera.chat", policy());
    expect(fileStsStore(path).get("IRC.Libera.Chat", NOW)).toEqual(policy());
  });

  test("a duration of 0 removes the policy from the file", () => {
    const path = join(dir(), "sts.json");
    const store = fileStsStore(path);
    store.set("irc.libera.chat", policy());
    store.set("irc.libera.chat", { port: 6697, duration: 0, expiresAt: NOW });
    expect(fileStsStore(path).get("irc.libera.chat", NOW)).toBeUndefined();
  });

  test("the folder is made when it is not there yet", () => {
    const path = join(dir(), "honk", "sts.json");
    fileStsStore(path).set("irc.libera.chat", policy());
    expect(fileStsStore(path).get("irc.libera.chat", NOW)).toEqual(policy());
  });

  test("a file honk can't write keeps the policy for this run, and does not throw", () => {
    const folder = dir();
    chmodSync(folder, 0o500);
    try {
      const store = fileStsStore(join(folder, "sts.json"));
      expect(() => store.set("irc.libera.chat", policy())).not.toThrow();
      expect(store.get("irc.libera.chat", NOW)).toEqual(policy());
    } finally {
      chmodSync(folder, 0o700);
    }
  });

  test("two honks on one file keep each other's policies", () => {
    const path = join(dir(), "sts.json");
    const first = fileStsStore(path);
    const second = fileStsStore(path);
    first.set("irc.libera.chat", policy(6697));
    second.set("irc.oftc.net", policy(6698));
    const after = fileStsStore(path);
    expect(after.get("irc.libera.chat", NOW)?.port).toBe(6697);
    expect(after.get("irc.oftc.net", NOW)?.port).toBe(6698);
  });

  test("a removal by one honk is not undone by the other", () => {
    const path = join(dir(), "sts.json");
    const first = fileStsStore(path);
    first.set("irc.libera.chat", policy());
    const second = fileStsStore(path);
    first.set("irc.libera.chat", undefined);
    second.set("irc.oftc.net", policy(6698));
    expect(Object.keys(JSON.parse(readFileSync(path, "utf8")))).toEqual(["irc.oftc.net"]);
  });
});
