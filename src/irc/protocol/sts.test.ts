import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileStsStore, memoryStsStore, stsHost } from "./sts.ts";

const NOW = 1_000_000;
const policy = (port = 6697) => ({ port, duration: 600, expiresAt: NOW + 600_000 });
const dir = () => mkdtempSync(join(tmpdir(), "honk-sts-"));
/** The permission bits of a file or folder, in octal, such as "600". */
const modeOf = (path: string) => (statSync(path).mode & 0o777).toString(8);

describe("fileStsStore", () => {
  test("the folder it makes for sts.json is private (0700)", () => {
    const root = dir();
    try {
      const folder = join(root, "honk");
      fileStsStore(join(folder, "sts.json")).set("irc.libera.chat", policy());
      expect(modeOf(folder)).toBe("700");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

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

  test("a file honk can't read is kept as sts.json.broken, not written over", () => {
    const path = join(dir(), "sts.json");
    writeFileSync(path, '{"irc.libera.chat": {"port": 6697, "dur');
    fileStsStore(path).set("irc.oftc.net", policy(6698));
    expect(readFileSync(path + ".broken", "utf8")).toBe('{"irc.libera.chat": {"port": 6697, "dur');
    expect(modeOf(path + ".broken")).toBe("600");
    expect(fileStsStore(path).get("irc.oftc.net", NOW)?.port).toBe(6698);
  });

  test("a host removed from the file by hand is gone at the next get, without a restart", () => {
    const path = join(dir(), "sts.json");
    const store = fileStsStore(path);
    store.set("irc.libera.chat", policy());
    writeFileSync(path, "{}");
    expect(store.get("irc.libera.chat", NOW)).toBeUndefined();
  });

  test("deleting the whole file by hand ends every policy at the next get", () => {
    const path = join(dir(), "sts.json");
    const store = fileStsStore(path);
    store.set("irc.libera.chat", policy());
    rmSync(path);
    expect(store.get("irc.libera.chat", NOW)).toBeUndefined();
  });

  test("a broken file is copied aside, never moved: another honk's good file can't be lost", () => {
    const path = join(dir(), "sts.json");
    writeFileSync(path, "not json 1");
    fileStsStore(path).get("irc.libera.chat", NOW);
    writeFileSync(path, "not json 2");
    fileStsStore(path).get("irc.libera.chat", NOW);
    const broken = readdirSync(dirname(path)).filter((f) => f.startsWith("sts.json.broken"));
    expect(broken.map((f) => readFileSync(join(dirname(path), f), "utf8")).sort()).toEqual(["not json 1", "not json 2"]);
    // The same broken file read again makes no second copy.
    fileStsStore(path).get("irc.libera.chat", NOW);
    expect(readdirSync(dirname(path)).filter((f) => f.startsWith("sts.json.broken")).length).toBe(2);
  });

  test("a file honk can read but not write keeps a new policy in memory, also for the next get", () => {
    const folder = dir();
    const path = join(folder, "sts.json");
    writeFileSync(path, JSON.stringify({ "irc.oftc.net": policy(6698) }));
    chmodSync(folder, 0o500);
    try {
      const store = fileStsStore(path);
      store.set("irc.libera.chat", policy());
      expect(store.get("irc.libera.chat", NOW)).toEqual(policy());
      expect(store.get("irc.oftc.net", NOW)?.port).toBe(6698);
    } finally {
      chmodSync(folder, 0o700);
    }
  });

  test("a file honk can't read is never written over, and a new policy lives in memory", () => {
    const path = join(dir(), "sts.json");
    const before = JSON.stringify({ "irc.libera.chat": policy() });
    writeFileSync(path, before);
    chmodSync(path, 0o000);
    try {
      const store = fileStsStore(path);
      store.set("irc.oftc.net", policy(6698));
      expect(store.get("irc.oftc.net", NOW)?.port).toBe(6698);
    } finally {
      chmodSync(path, 0o600);
    }
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("two honk processes writing at the same time lose none of each other's policies", async () => {
    const path = join(dir(), "sts.json");
    const fixture = join(import.meta.dir, "stsRace.fixture.ts");
    const run = (who: string) => Bun.spawn([process.execPath, fixture, path, who]).exited;
    await Promise.all([run("a"), run("b")]);
    expect(Object.keys(JSON.parse(readFileSync(path, "utf8"))).length).toBe(400);
  });

  test("no file yet leaves no .broken file", () => {
    const path = join(dir(), "sts.json");
    fileStsStore(path).set("irc.oftc.net", policy(6698));
    expect(existsSync(path + ".broken")).toBe(false);
  });
});

describe("the host of a policy", () => {
  // Firefox (CVE-2015-0832) and curl (CVE-2022-30115) skipped HSTS for "host." this way.
  test("a trailing dot, case and an international name in either form find the same policy", () => {
    const store = memoryStsStore();
    store.set("irc.libera.chat", policy());
    expect(store.get("irc.libera.chat.", NOW)).toEqual(policy());
    expect(store.get("IRC.Libera.Chat.", NOW)).toEqual(policy());
    store.set("irc.bücher.de", policy(6698));
    expect(store.get("irc.xn--bcher-kva.de", NOW)?.port).toBe(6698);
    expect(store.get("IRC.BÜCHER.DE.", NOW)?.port).toBe(6698);
    // Two trailing dots, or an ideographic full stop, are the same host too.
    expect(store.get("irc.libera.chat..", NOW)).toEqual(policy());
    expect(store.get("irc.libera.chat\u3002", NOW)).toEqual(policy());
  });

  test("an IP address, in any form, gets no policy", () => {
    const store = memoryStsStore();
    const ips = ["203.0.113.5", "2001:db8::1", "[2001:db8::1]", "203.0.113.5.", "127.1", "0x7f000001", ""];
    for (const ip of ips) store.set(ip, policy());
    for (const ip of ips) expect([ip, store.get(ip, NOW)]).toEqual([ip, undefined]);
  });
});

test("stsHost is the name the file keeps a policy under", () => {
  expect(stsHost("IRC.Example.Org.")).toBe("irc.example.org");
  expect(stsHost("203.0.113.5")).toBeUndefined();
});
