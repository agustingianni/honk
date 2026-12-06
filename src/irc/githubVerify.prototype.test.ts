// PROTOTYPE tests for "Verify with GitHub": two honks, real ssh-keygen signatures, and a
// fake GitHub on localhost (no traffic to github.com).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchGithubKeys, memoryTrust, signedMessage, sshSign, type TrustStore, verifySshsig } from "./githubVerify.prototype.ts";
import { SecureDms, type SecureHost } from "./secureDm.prototype.ts";

let dir = "";
let server: ReturnType<typeof Bun.serve>;
/** The fake GitHub: name -> its key lists. `down` makes every request fail. */
const github: Record<string, { signing: string[]; login: string[] }> = {};
let down = false;

function newKey(name: string, type: "ed25519" | "rsa" = "ed25519"): { path: string; pub: string } {
  const path = join(dir, name);
  execFileSync("ssh-keygen", ["-q", "-t", type, ...(type === "rsa" ? ["-b", "3072"] : []), "-N", "", "-C", "", "-f", path]);
  return { path, pub: readFileSync(`${path}.pub`, "utf8").trim() };
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "honk-gh-"));
  server = Bun.serve({
    port: 0,
    fetch(req) {
      if (down) return new Response("no", { status: 503 });
      const url = new URL(req.url);
      const api = /^\/api\/users\/([^/]+)\/ssh_signing_keys$/.exec(url.pathname);
      const web = /^\/web\/([^/]+)\.keys$/.exec(url.pathname);
      const user = github[(api?.[1] ?? web?.[1] ?? "").toLowerCase()];
      if (!user) return new Response("not found", { status: 404 });
      if (api) return Response.json(user.signing.map((key, id) => ({ id, key, title: "k" })));
      return new Response(user.login.join("\n") + "\n");
    },
  });
});
afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

const urls = () => ({ api: `http://localhost:${server.port}/api`, web: `http://localhost:${server.port}/web` });

interface Opts {
  github?: string;
  key?: string;
  trust?: TrustStore;
}

function honk(me: string, relay: (from: string, to: string, text: string) => void, o: Opts) {
  const notes: string[] = [];
  const chat: string[] = [];
  const wire: string[] = [];
  const host: SecureHost = {
    sendRaw: (_s, peer, text) => {
      wire.push(text);
      relay(me, peer, text);
      return true;
    },
    room: () => 400,
    showChat: (_s, _p, _k, text, self) => chat.push(`${self ? "me" : "them"}: ${text}`),
    note: (_s, _p, text) => notes.push(text),
    fold: (_s, n) => n.toLowerCase(),
    ...(o.github
      ? { github: { name: o.github, sign: (m: Uint8Array<ArrayBuffer>) => sshSign(o.key!, m), keys: (n: string) => fetchGithubKeys(n, urls()), trust: o.trust ?? memoryTrust() } }
      : {}),
  };
  return { dms: new SecureDms(host), notes, chat, wire, trust: o.trust };
}
type Honk = ReturnType<typeof honk>;

function pair(a: Opts, b: Opts, names = { a: "alice", b: "bob" }) {
  const peers: Record<string, Honk> = {};
  const relay = (from: string, to: string, text: string) => queueMicrotask(() => peers[to]?.dms.incoming("srv", from, text, false));
  peers[names.a] = honk(names.a, relay, a);
  peers[names.b] = honk(names.b, relay, b);
  return { alice: peers[names.a]!, bob: peers[names.b]!, names };
}

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const lastNote = (h: Honk, re: RegExp) => h.notes.some((n) => re.test(n));

async function handshake(p: ReturnType<typeof pair>) {
  p.alice.dms.command("srv", p.names.b, "");
  await until(() => p.bob.dms.state("srv", p.names.a) === "offered");
  p.bob.dms.command("srv", p.names.a, "");
  const past = (s: string | undefined) => s === "verify" || s === "secure";
  await until(() => past(p.alice.dms.state("srv", p.names.b)) && past(p.bob.dms.state("srv", p.names.a)));
}

const aliceKey = () => (github["alice-gh"] ??= { signing: [], login: [] });
const bobKey = () => (github["bob-gh"] ??= { signing: [], login: [] });

test("first chat asks /trust once; the next chat is verified with no code", async () => {
  const ka = newKey("a1");
  const kb = newKey("b1");
  aliceKey().signing = [ka.pub];
  bobKey().signing = [kb.pub];
  const ta = memoryTrust();
  const tb = memoryTrust();
  const p = pair({ github: "alice-gh", key: ka.path, trust: ta }, { github: "bob-gh", key: kb.path, trust: tb });
  await handshake(p);
  await until(() => lastNote(p.alice, /proved to be GitHub user bob-gh \(signing key, ssh-ed25519\)\. Is that the bob you know\? Type \/trust/));
  await until(() => lastNote(p.bob, /proved to be GitHub user alice-gh/));
  p.alice.dms.command("srv", "bob", "trust");
  p.bob.dms.command("srv", "alice", "trust");
  expect(p.alice.dms.state("srv", "bob")).toBe("secure");
  expect(p.bob.dms.state("srv", "alice")).toBe("secure");
  expect(ta.read().names["github:bob-gh"]!.keys).toEqual([kb.pub]);
  expect(ta.read().seen["srv bob"]).toBe("github:bob-gh");
  p.alice.dms.send("srv", "bob", "message", "hello bob");
  await until(() => p.bob.chat.includes("them: hello bob"));
  // The server never sees a GitHub name: it goes encrypted.
  for (const line of [...p.alice.wire, ...p.bob.wire]) expect(line).not.toMatch(/github|alice-gh|bob-gh/);

  // A second chat between the same two: verified by GitHub at once.
  const p2 = pair({ github: "alice-gh", key: ka.path, trust: ta }, { github: "bob-gh", key: kb.path, trust: tb });
  await handshake(p2);
  await until(() => p2.alice.dms.state("srv", "bob") === "secure" && p2.bob.dms.state("srv", "alice") === "secure");
  expect(lastNote(p2.alice, /bob proved to be GitHub user bob-gh .*whom you trusted before\. No code needed\./)).toBe(true);
  p2.alice.dms.command("srv", "bob", "");
  expect(p2.alice.notes.at(-1)).toMatch(/Verified: GitHub user bob-gh \(signing key, ssh-ed25519\)\./);
});

test("only one side set up: both are told to compare the code", async () => {
  const ka = newKey("a2");
  aliceKey().signing = [ka.pub];
  const p = pair({ github: "alice-gh", key: ka.path }, {});
  await handshake(p);
  await until(() => lastNote(p.alice, /bob has not set up "Verify with GitHub", so compare the code/));
  await new Promise((r) => setTimeout(r, 100));
  expect(p.alice.dms.state("srv", "bob")).toBe("verify");
  expect(p.bob.dms.state("srv", "alice")).toBe("verify");
});

test("GitHub down: compare the code", async () => {
  const ka = newKey("a3");
  const kb = newKey("b3");
  aliceKey().signing = [ka.pub];
  bobKey().signing = [kb.pub];
  down = true;
  try {
    const p = pair({ github: "alice-gh", key: ka.path }, { github: "bob-gh", key: kb.path });
    await handshake(p);
    await until(() => lastNote(p.alice, /GitHub did not answer \(GitHub answered 503\), so compare the code instead/));
    expect(p.alice.dms.state("srv", "bob")).toBe("verify");
  } finally {
    down = false;
  }
});

test("someone who claims bob-gh but signs with another key is caught", async () => {
  const ka = newKey("a4");
  const kb = newKey("b4");
  const mallory = newKey("m4");
  aliceKey().signing = [ka.pub];
  bobKey().signing = [kb.pub];
  const p = pair({ github: "alice-gh", key: ka.path }, { github: "bob-gh", key: mallory.path });
  await handshake(p);
  await until(() => lastNote(p.alice, /bob signed with a key that GitHub does not list for bob-gh\. Someone may be in the middle/));
  expect(p.alice.dms.state("srv", "bob")).toBe("verify");
});

test("a new key is fine while the trusted one is still on GitHub; once it is gone, use the code", async () => {
  const ka = newKey("a5");
  const kb1 = newKey("b5a");
  const kb2 = newKey("b5b");
  aliceKey().signing = [ka.pub];
  const ta = memoryTrust();
  ta.write({ names: { "github:bob-gh": { keys: [kb1.pub] } }, seen: { "srv bob": "github:bob-gh" } });

  bobKey().signing = [kb1.pub, kb2.pub];
  const p = pair({ github: "alice-gh", key: ka.path, trust: ta }, { github: "bob-gh", key: kb2.path });
  await handshake(p);
  await until(() => p.alice.dms.state("srv", "bob") === "secure");
  expect(lastNote(p.alice, /bob-gh signed with a new key\. The key you trusted is still on GitHub/)).toBe(true);
  expect(ta.read().names["github:bob-gh"]!.keys).toEqual([kb1.pub, kb2.pub]);

  // Bob's laptop with kb1 and kb2 is stolen; he removes both and adds kb3.
  const kb3 = newKey("b5c");
  bobKey().signing = [kb3.pub];
  const p2 = pair({ github: "alice-gh", key: ka.path, trust: ta }, { github: "bob-gh", key: kb3.path });
  await handshake(p2);
  await until(() => lastNote(p2.alice, /bob-gh's key changed, and the key you trusted is no longer on GitHub/));
  expect(p2.alice.dms.state("srv", "bob")).toBe("verify");
});

test("a nick that was bob-gh and now proves another name gets a loud warning", async () => {
  const ka = newKey("a6");
  const km = newKey("m6");
  aliceKey().signing = [ka.pub];
  github["m4llory"] = { signing: [km.pub], login: [] };
  const ta = memoryTrust();
  ta.write({ names: { "github:bob-gh": { keys: [] } }, seen: { "srv bob": "github:bob-gh" } });
  const p = pair({ github: "alice-gh", key: ka.path, trust: ta }, { github: "m4llory", key: km.path });
  await handshake(p);
  await until(() => lastNote(p.alice, /Careful: bob was GitHub user bob-gh before, and now proves to be GitHub user m4llory/));
  expect(p.alice.dms.state("srv", "bob")).toBe("verify");
});

test("the code still works while /trust waits, and leaves the name untrusted", async () => {
  const ka = newKey("a7");
  const kb = newKey("b7");
  aliceKey().signing = [ka.pub];
  bobKey().signing = [kb.pub];
  const ta = memoryTrust();
  const p = pair({ github: "alice-gh", key: ka.path, trust: ta }, { github: "bob-gh", key: kb.path });
  await handshake(p);
  await until(() => lastNote(p.alice, /Type \/trust/));
  const code = p.alice.notes.map((n) => /: (\d{3} \d{3})\. Then type/.exec(n)?.[1]).find(Boolean)!;
  p.alice.dms.command("srv", "bob", code.replace(" ", ""));
  expect(p.alice.dms.state("srv", "bob")).toBe("secure");
  expect(ta.read().names).toEqual({});
  p.alice.dms.command("srv", "bob", "trust");
  expect(p.alice.notes.at(-1)).toBe("There is no GitHub name to trust now.");
});

test("an RSA login key: the long signature is split across lines and still verifies", async () => {
  const ka = newKey("a8");
  const kb = newKey("b8", "rsa");
  aliceKey().signing = [ka.pub];
  bobKey().signing = [];
  bobKey().login = [kb.pub];
  const p = pair({ github: "alice-gh", key: ka.path }, { github: "bob-gh", key: kb.path });
  await handshake(p);
  await until(() => lastNote(p.alice, /proved to be GitHub user bob-gh \(login key, ssh-rsa\)/));
  // name line, 4 or more signature pieces, each within one IRC line
  expect(p.bob.wire.length).toBeGreaterThanOrEqual(2 + 4);
  for (const l of p.bob.wire) expect(l.length).toBeLessThanOrEqual(400);
});

test("a signature is bound to the role and both names", async () => {
  const k = newKey("a9");
  const t = crypto.getRandomValues(new Uint8Array(32));
  const sig = await sshSign(k.path, signedMessage(t, "a", "alice-gh", "bob-gh"));
  expect(await verifySshsig(sig, signedMessage(t, "a", "alice-gh", "bob-gh"))).toBeDefined();
  expect(await verifySshsig(sig, signedMessage(t, "b", "alice-gh", "bob-gh"))).toBeUndefined();
  expect(await verifySshsig(sig, signedMessage(t, "a", "alice-gh", "carol-gh"))).toBeUndefined();
  expect(await verifySshsig(sig, signedMessage(new Uint8Array(32), "a", "alice-gh", "bob-gh"))).toBeUndefined();
});

