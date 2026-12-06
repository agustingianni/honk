// PROTOTYPE tests for honk keys and "Verify with GitHub": two honks, real ssh-keygen
// signatures, and a fake GitHub on localhost (no traffic to github.com).
import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { githubListsKey, githubUserById, memoryTrust, packVouch, sshSign, type TrustStore, verifySshsig, vouchMessage } from "./githubVerify.prototype.ts";
import { type HonkKey, memoryHonkKey } from "./honkKey.prototype.ts";
import { SecureDms, type SecureHost } from "./secureDm.prototype.ts";

let dir = "";
let server: ReturnType<typeof Bun.serve>;
/** The fake GitHub: login -> id and key lists. `down` makes every request fail. */
const users: Record<string, { id: number; signing: string[]; login: string[] }> = {};
let down = false;

function sshKey(name: string, type: "ed25519" | "rsa" = "ed25519"): { path: string; pub: string } {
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
      const path = new URL(req.url).pathname;
      const byId = /^\/api\/user\/(\d+)$/.exec(path);
      if (byId) {
        const e = Object.entries(users).find(([, u]) => u.id === Number(byId[1]));
        return e ? Response.json({ id: e[1].id, login: e[0] }) : new Response("nf", { status: 404 });
      }
      const api = /^\/api\/users\/([^/]+)\/ssh_signing_keys$/.exec(path);
      const web = /^\/web\/([^/]+)\.keys$/.exec(path);
      const u = users[(api?.[1] ?? web?.[1] ?? "").toLowerCase()];
      if (!u) return new Response("nf", { status: 404 });
      return api ? Response.json(u.signing.map((key, id) => ({ id, key }))) : new Response(u.login.join("\n") + "\n");
    },
  });
});
afterAll(() => {
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});
const urls = () => ({ api: `http://localhost:${server.port}/api`, web: `http://localhost:${server.port}/web` });

/** One person: a honk key, a trust file, maybe a vouch. Reused across chats, like a disk. */
interface Person {
  nick: string;
  key: HonkKey;
  trust: TrustStore;
  vouch?: string;
}

async function person(nick: string): Promise<Person> {
  return { nick, key: await memoryHonkKey(), trust: memoryTrust() };
}

/** Signs `p`'s honk key with `ssh` as GitHub user `login` (which must exist in `users`). */
async function vouchFor(p: Person, login: string, ssh: { path: string }): Promise<void> {
  const id = users[login]!.id;
  const sig = await sshSign(ssh.path, vouchMessage(p.key.pub, "github.com", id));
  p.vouch = packVouch({ host: "github.com", id, login, sig: Buffer.from(sig).toString("base64url") });
}

function honk(p: Person, relay: (from: string, to: string, text: string) => void) {
  const notes: string[] = [];
  const chat: string[] = [];
  const host: SecureHost = {
    sendRaw: (_s, peer, text) => {
      relay(p.nick, peer, text);
      return true;
    },
    room: () => 400,
    showChat: (_s, _p, _k, text, self) => chat.push(`${self ? "me" : "them"}: ${text}`),
    note: (_s, _p, text) => notes.push(text),
    fold: (_s, n) => n.toLowerCase(),
    me: () => p.nick,
    honkKey: async () => p.key,
    trust: p.trust,
    github: {
      vouch: () => p.vouch,
      userById: (id) => githubUserById(id, urls()),
      listsKey: (login, blob) => githubListsKey(login, blob, urls()),
    },
  };
  return { dms: new SecureDms(host), notes, chat };
}
type Honk = ReturnType<typeof honk>;

/** A chat between `a` and `b`; `route` can change who a line goes to and seems to come from. */
function chat(a: Person, b: Person, route?: (from: string, to: string) => { to: string; from: string }) {
  const honks: Record<string, Honk> = {};
  const relay = (from: string, to: string, text: string) =>
    queueMicrotask(() => {
      const r = route?.(from, to) ?? { to, from };
      honks[r.to]?.dms.incoming("srv", r.from, text, false);
    });
  honks[a.nick] = honk(a, relay);
  honks[b.nick] = honk(b, relay);
  return { a: honks[a.nick]!, b: honks[b.nick]! };
}

async function until(f: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const said = (h: Honk, re: RegExp) => h.notes.some((n) => re.test(n));
const codeOf = (h: Honk) => h.notes.map((n) => /: (\d{3} \d{3})\. Then type/.exec(n)?.[1]).filter(Boolean).at(-1);

/** Starts a chat: `a` asks, `b` accepts. */
async function start(c: { a: Honk; b: Honk }, aName: string, bName: string) {
  c.a.dms.command("srv", bName, "");
  await until(() => c.b.dms.state("srv", aName) === "offered");
  c.b.dms.command("srv", aName, "");
}
const settled = (s: string | undefined) => s === "verify" || s === "secure" || s === "closed";

test("first contact by code; the next chat needs no code and no GitHub", async () => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const c = chat(alice, bob);
  await start(c, "alice", "bob");
  await until(() => !!codeOf(c.a) && !!codeOf(c.b));
  expect(said(c.a, /bob has no GitHub vouch\. Read this code/)).toBe(true);
  c.a.dms.command("srv", "bob", codeOf(c.b)!);
  c.b.dms.command("srv", "alice", codeOf(c.a)!);
  expect(c.a.dms.state("srv", "bob")).toBe("secure");
  expect(said(c.a, /honk remembers bob's honk key, so the next chat needs no code/)).toBe(true);
  c.a.dms.send("srv", "bob", "message", "hi");
  await until(() => c.b.chat.includes("them: hi"));

  down = true; // GitHub is not needed any more
  try {
    const c2 = chat(alice, bob);
    await start(c2, "alice", "bob");
    await until(() => c2.a.dms.state("srv", "bob") === "secure" && c2.b.dms.state("srv", "alice") === "secure");
    expect(said(c2.a, /bob's honk key is one you trusted on \d{4}-\d\d-\d\d \(codes compared\)\. No code needed\./)).toBe(true);
    expect(codeOf(c2.a)).toBeUndefined(); // no code shown at all
  } finally {
    down = false;
  }
});

test("first contact by GitHub: /trust needs the name; the next chat is verified at once", async () => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const ka = sshKey("ga1");
  const kb = sshKey("gb1");
  users["alice-gh"] = { id: 101, signing: [ka.pub], login: [] };
  users["bob-gh"] = { id: 102, signing: [], login: [kb.pub] };
  await vouchFor(alice, "alice-gh", ka);
  await vouchFor(bob, "bob-gh", kb);
  const c = chat(alice, bob);
  await start(c, "alice", "bob");
  await until(() => said(c.a, /bob's honk is vouched for by GitHub user bob-gh \(github\.com\/bob-gh, login key\)\. Is that the bob you know\? Type \/trust bob-gh/));
  await until(() => said(c.b, /GitHub user alice-gh \(github\.com\/alice-gh, signing key\)/));
  c.a.dms.command("srv", "bob", "trust");
  expect(c.a.notes.at(-1)).toBe("Type the name to trust it: /trust bob-gh");
  c.a.dms.command("srv", "bob", "trust bob-gh");
  c.b.dms.command("srv", "alice", "trust alice-gh");
  expect(c.a.dms.state("srv", "bob")).toBe("secure");
  expect(Object.values(alice.trust.read().keys)).toEqual([{ person: "github.com:102", name: "bob-gh", how: "github", since: expect.any(String) }]);

  const c2 = chat(alice, bob);
  await start(c2, "alice", "bob");
  await until(() => c2.a.dms.state("srv", "bob") === "secure" && c2.b.dms.state("srv", "alice") === "secure");
  expect(said(c2.a, /\(GitHub user bob-gh\)\. No code needed\./)).toBe(true);
});

test("a new install of someone you trust: a clear prompt, never a quiet accept (also a GitHub takeover)", async () => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const kb = sshKey("gb2");
  users["bob2"] = { id: 202, signing: [kb.pub], login: [] };
  await vouchFor(bob, "bob2", kb);
  alice.trust.write({ keys: { OLDKEY: { person: "github.com:202", name: "bob2", since: "2026-11-01", how: "github" } }, seen: { "srv bob": "github.com:202" } });
  const c = chat(alice, bob);
  await start(c, "alice", "bob");
  await until(() => said(c.a, /bob has a new honk key \(a new install\?\)\. GitHub user bob2 .* vouches for it, as for the key you trusted on 2026-11-01\. Type \/trust bob2/));
  expect(c.a.dms.state("srv", "bob")).toBe("verify");
});

test("a nick you know, an unknown key, no vouch: a loud warning, and /trust is refused", async () => {
  const [alice, mallory] = [await person("alice"), await person("bob")];
  users["bob3"] = { id: 303, signing: [], login: [] };
  alice.trust.write({ keys: { K: { person: "github.com:303", name: "bob3", since: "2026-11-01", how: "github" } }, seen: { "srv bob": "github.com:303" } });
  const c = chat(alice, mallory);
  await start(c, "alice", "bob");
  await until(() => said(c.a, /Careful: bob was GitHub user bob3 before, and this is a honk key you do not know\. bob has no GitHub vouch\./));
  c.a.dms.command("srv", "bob", "trust bob3");
  expect(c.a.notes.at(-1)).toBe("There is no GitHub name to trust now.");
});

test("a nick you know, vouched by another GitHub user: a loud warning; only the code works", async () => {
  const [alice, mallory] = [await person("alice"), await person("bob")];
  const km = sshKey("gm4");
  users["bob4"] = { id: 404, signing: [], login: [] };
  users["m4llory"] = { id: 405, signing: [km.pub], login: [] };
  await vouchFor(mallory, "m4llory", km);
  alice.trust.write({ keys: { K: { person: "github.com:404", name: "bob4", since: "2026-11-01", how: "github" } }, seen: { "srv bob": "github.com:404" } });
  const c = chat(alice, mallory);
  await start(c, "alice", "bob");
  await until(() => said(c.a, /Careful: bob was GitHub user bob4 before\. Now bob's honk is vouched for by GitHub user m4llory/));
  c.a.dms.command("srv", "bob", "trust m4llory");
  expect(c.a.notes.at(-1)).toBe("Not while a warning is open. Compare the code with bob by phone instead.");
  await until(() => !!codeOf(c.b));
  c.a.dms.command("srv", "bob", codeOf(c.b)!);
  expect(c.a.dms.state("srv", "bob")).toBe("secure");
});

test("a vouch signed with a key GitHub does not list is caught", async () => {
  const [alice, mallory] = [await person("alice"), await person("bob")];
  const notListed = sshKey("gx5");
  users["bob5"] = { id: 505, signing: [sshKey("gy5").pub], login: [] };
  await vouchFor(mallory, "bob5", notListed);
  const c = chat(alice, mallory);
  await start(c, "alice", "bob");
  await until(() => said(c.a, /GitHub user bob5 does not list the SSH key that signed bob's vouch/));
  expect(c.a.dms.state("srv", "bob")).toBe("verify");
});

test("GitHub down: the code, and why", async () => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const kb = sshKey("gb6");
  users["bob6"] = { id: 606, signing: [kb.pub], login: [] };
  await vouchFor(bob, "bob6", kb);
  down = true;
  try {
    const c = chat(alice, bob);
    await start(c, "alice", "bob");
    await until(() => said(c.a, /GitHub did not answer \(GitHub answered 503\)\. Read this code to bob/));
  } finally {
    down = false;
  }
});

test("Eve relaying under the nick ben is caught by the confirm line", async () => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  // alice talks to "ben" (Eve); Eve passes it on to bob as if from "ben", and back.
  const c = chat(alice, bob, (from) => (from === "alice" ? { to: "bob", from: "ben" } : { to: "alice", from: "ben" }));
  c.a.dms.command("srv", "ben", "");
  await until(() => c.b.dms.state("srv", "ben") === "offered");
  c.b.dms.command("srv", "ben", "");
  await until(() => settled(c.a.dms.state("srv", "ben")) && settled(c.b.dms.state("srv", "ben")));
  expect(c.a.dms.state("srv", "ben")).toBe("closed");
  expect(said(c.a, /ben's confirm line did not match\. Someone may be passing this chat on under another nick/)).toBe(true);
});

test("one side knows the other: it is verified at once and told to read its code", async () => {
  const [alice, bob] = [await person("alice"), await person("bob")];
  const c0 = chat(alice, bob);
  await start(c0, "alice", "bob");
  await until(() => !!codeOf(c0.a) && !!codeOf(c0.b));
  c0.a.dms.command("srv", "bob", codeOf(c0.b)!); // alice now trusts bob's key
  bob.trust.write({ keys: {}, seen: {} }); // bob reinstalled and knows nobody

  const c = chat(alice, bob);
  await start(c, "alice", "bob");
  await until(() => c.a.dms.state("srv", "bob") === "secure" && !!codeOf(c.b));
  await until(() => said(c.a, /bob's honk does not know you yet\. If bob asks, read this code to bob: \d{3} \d{3}/));
  const aliceCode = /read this code to bob: (\d{3} \d{3})/.exec(c.a.notes.find((n) => n.includes("does not know you yet"))!)![1]!;
  c.b.dms.command("srv", "alice", aliceCode);
  expect(c.b.dms.state("srv", "alice")).toBe("secure");
});

test("/trust list and /untrust", async () => {
  const p = await person("alice");
  p.trust.write({ keys: { KEY1234567890: { person: "github.com:9", name: "bob-gh", since: "2026-12-01", how: "github" } }, seen: { "srv bob": "github.com:9" } });
  const h = honk(p, () => {});
  h.dms.trustCommand("srv", "*status", "list");
  expect(h.notes.at(-1)).toBe("Honk keys you trust:\nbob-gh  github.com:9  key KEY1234567...  since 2026-12-01");
  h.dms.trustCommand("srv", "*status", "untrust BOB-GH");
  expect(p.trust.read()).toEqual({ keys: {}, seen: {} });
});

test("the vouch signs the honk key, the host and the id", async () => {
  const k = sshKey("v1");
  const hk = new Uint8Array(32).fill(7);
  const sig = await sshSign(k.path, vouchMessage(hk, "github.com", 12345));
  expect(await verifySshsig(sig, vouchMessage(hk, "github.com", 12345))).toBeDefined();
  expect(await verifySshsig(sig, vouchMessage(hk, "github.com", 12346))).toBeUndefined();
  expect(await verifySshsig(sig, vouchMessage(hk, "ghe.example.com", 12345))).toBeUndefined();
  expect(await verifySshsig(sig, vouchMessage(new Uint8Array(32), "github.com", 12345))).toBeUndefined();
});
