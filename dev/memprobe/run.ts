/**
 * Measures the memory of a headless honk Core against a FakeIrcd.
 *
 *   bun dev/memprobe/run.ts floor channels members churn tenants soak --out DIR
 *
 * Each scenario starts its own FakeIrcd (in this process) and its own Core processes
 * (dev/memprobe/core.ts), so their memory never mixes with the driver's. Every number
 * is read after two full GCs. Results go to DIR/<scenario>.json, and a short table to
 * stdout. See dev/memprobe/README.md.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { FakeIrcd } from "../fakeircd/server.ts";

// ---- Flags ----

const argv = process.argv.slice(2);
const flag = (name: string, fallback?: string) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
};
const has = (name: string) => argv.includes(`--${name}`);
const numbers = (name: string, fallback: string) => flag(name, fallback)!.split(",").map(Number);
const number = (name: string) => (flag(name) === undefined ? undefined : Number(flag(name)));
const OUT = resolve(flag("out", "memprobe-out")!);
const SMOL = has("smol");
/** Run `channels` and `tenants` without a Log, to tell SQLite's memory from the rest. */
const LOG = !has("no-log");
/** A compiled core binary (bun build --compile dev/memprobe/core.ts), as a release runs. */
const CORE_BIN = flag("core-bin");
const SOAK_SECONDS = Number(flag("soak-seconds", "300"));
/** Close the DMs at each sample, so the slope shows leaks, not DM buffers that stay open. */
const CLOSE_DMS = has("close-dms");
const SOAK_RATE = Number(flag("soak-rate", "100"));
const TENANT_COUNTS = numbers("tenants", "1,10,25,50");
const CHANNEL_COUNTS = numbers("channels", "10,50,200");
const PROC_COUNTS = numbers("procs", "1,10,25");
const VALUED = new Set(["--lines", "--channels", "--out", "--core-bin", "--soak-seconds", "--soak-rate", "--tenants", "--procs", "--shard", "--shard-seconds", "--shard-rate", "--log-cache", "--flush-ms", "--mark-timeout", "--core-args"]);
const scenarios = argv.filter((a, i) => !a.startsWith("--") && !VALUED.has(argv[i - 1] ?? ""));
mkdirSync(OUT, { recursive: true });
const DATA = join(OUT, "data");
/** Progress on stderr, so a stuck run shows where it is. */
const say = (text: string) => console.error(`   ${new Date().toISOString().slice(11, 19)} ${text}`);

// ---- The Core process ----

type Stats = {
  rss: number;
  jscHeapCapacity: number;
  heapUsed: number;
  jscHeapSize: number;
  extraMemory: number;
  objectCount: number;
  types: Record<string, number>;
  smaps?: Record<string, number>;
};
type Counts = { tenants: number; servers: number; connected: number; buffers: number; messages: number; users: number };

/** Every Core started, so a failed run kills them instead of leaving them behind. */
const started = new Set<Core>();
process.on("exit", () => {
  for (const core of started) core.kill();
});

class Core {
  private next = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private proc!: ReturnType<typeof Bun.spawn>;

  static async start(smol = SMOL): Promise<Core> {
    const core = new Core();
    let ready!: () => void;
    let failed!: (e: Error) => void;
    const isReady = new Promise<void>((r, f) => ((ready = r), (failed = f)));
    const cmd = CORE_BIN
      ? [CORE_BIN]
      : [
          process.execPath,
          ...(smol ? ["--smol"] : []),
          // Extra Bun flags for the Core, such as "--cpu-prof-md --cpu-prof-dir=/out".
          ...(flag("core-args")?.split(" ").filter(Boolean) ?? []),
          join(import.meta.dir, "core.ts"),
        ];
    core.proc = Bun.spawn(cmd, {
      stdio: ["ignore", "inherit", "inherit"],
      env: { ...process.env, BUN_BE_BUN: undefined, ...(CORE_BIN && smol ? { BUN_OPTIONS: "--smol" } : {}) },
      serialization: "json",
      ipc: (msg: any) => {
        if (msg.ready) return ready();
        const p = core.pending.get(msg.id);
        if (!p) return;
        core.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error));
        else p.resolve(msg.result);
      },
    });
    started.add(core);
    // A Core that dies (out of memory, an error at load) fails what waits on it.
    void core.proc.exited.then((code) => {
      started.delete(core);
      const err = new Error(`the Core exited with code ${code}`);
      failed(err);
      for (const p of core.pending.values()) p.reject(err);
      core.pending.clear();
    });
    await isReady;
    return core;
  }

  call<T = unknown>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.send({ id, cmd, ...args });
    });
  }

  stats(): Promise<Stats> {
    return this.call<Stats>("stats");
  }

  kill(): void {
    this.proc.kill();
  }

  async exit(): Promise<void> {
    await this.call("exit").catch(() => {});
    await this.proc.exited;
  }
}

// ---- Traffic ----

/** A fixed random sequence, so each run sends the same lines. */
let seed = 1;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const WORDS = (
  "the a to and is it in that you of for on this i have be not with but are do so what can if just " +
  "like was think yeah know about one get there would now use build kernel rust bun sqlite irc honk " +
  "server client patch commit merge config tls sasl nick channel buffer memory leak test works fine " +
  "lol ok thanks anyone here docker linux mac terminal release bug fix issue"
).split(" ");
/** Text such as a real channel has: 20 to 220 characters, sometimes a link. */
function chatText(): string {
  const n = 4 + Math.floor(rand() * 36);
  const words: string[] = [];
  for (let i = 0; i < n; i++) words.push(WORDS[Math.floor(rand() * WORDS.length)]!);
  if (rand() < 0.08) words.push(`https://example.com/${Math.floor(rand() * 1e9).toString(36)}/page`);
  return words.join(" ");
}

let msgid = 0;
const tagged = (line: string) => `@time=${new Date().toISOString()};msgid=p${++msgid} ${line}`;
const mask = (nick: string) => `${nick}!~${nick}@user/${nick}`;
const nicksOf = (count: number, prefix = "n") => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

/** Sends `perChannel` chat lines to each channel, from `nicks`, then waits until every tenant has them. */
async function fill(irc: FakeIrcd, core: Core | Core[], channels: string[], perChannel: number, nicks: string[]) {
  let sent = 0;
  for (let i = 0; i < perChannel; i++) {
    for (const ch of channels) {
      const nick = nicks[Math.floor(rand() * nicks.length)]!;
      irc.sendRaw(tagged(`:${mask(nick)} PRIVMSG ${ch} :${chatText()}`));
      // Let the sockets drain now and then, as a real network would.
      if (++sent % 2000 === 0) await Bun.sleep(1);
    }
  }
  await markAll(irc, core, channels);
}

let markers = 0;
/** Sends one marker line to each channel and waits until each tenant shows it: all lines before it are in. */
async function markAll(irc: FakeIrcd, core: Core | Core[], channels: string[]) {
  const text = `marker-${++markers}`;
  for (const ch of channels) irc.sendRaw(tagged(`:${mask("alice")} PRIVMSG ${ch} :${text}`));
  const cores = Array.isArray(core) ? core : [core];
  for (const c of cores) for (const ch of channels) await c.call("waitText", { buffer: ch, text, timeoutMs: Number(flag("mark-timeout", "300")) * 1000 });
}

// ---- Output ----

const MB = (b: number) => (b / 1024 / 1024).toFixed(1);
const KB = (b: number) => (b / 1024).toFixed(2);
function save(name: string, data: unknown) {
  writeFileSync(join(OUT, `${name}.json`), JSON.stringify(data, null, 2));
}
/** Object types whose count grew the most from `a` to `b`. */
function grown(a: Stats, b: Stats, top = 8): Record<string, number> {
  const out: [string, number][] = [];
  for (const [k, v] of Object.entries(b.types)) {
    const d = v - (a.types[k] ?? 0);
    if (d > 0) out.push([k, d]);
  }
  return Object.fromEntries(out.sort((x, y) => y[1] - x[1]).slice(0, top));
}
const brief = (s: Stats) => ({
  rssMB: MB(s.rss),
  heapMB: MB(s.jscHeapSize),
  extraMB: MB(s.extraMemory),
  objects: s.objectCount,
  ...(s.smaps ? { pssMB: MB(s.smaps.Pss! * 1024), anonMB: MB(s.smaps.Anonymous! * 1024) } : {}),
});

async function withIrcd<T>(fn: (irc: FakeIrcd) => Promise<T>): Promise<T> {
  const irc = await FakeIrcd.start({ network: "probe" });
  // fakeircd keeps every line it saw for CHATHISTORY. sendRaw lines are not kept, but
  // joins and parts are: trim them so a long run doesn't slow the driver down.
  const trim = setInterval(() => {
    const h = (irc as any).history as unknown[];
    if (h.length > 20_000) h.splice(0, h.length - 5_000);
  }, 5_000);
  try {
    return await fn(irc);
  } finally {
    clearInterval(trim);
    await irc.stop();
  }
}

function freshData(name: string): string {
  const dir = join(DATA, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

const channelNames = (n: number, prefix = "#c") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

// ---- Scenarios ----

/** What a Core costs before it holds any IRC data. */
async function floor() {
  const rows: Record<string, unknown>[] = [];
  const raw: Record<string, unknown> = {};
  for (const smol of [false, true]) {
    for (const log of [false, true]) {
      await withIrcd(async (irc) => {
        const core = await Core.start(smol);
        const label = `${smol ? "smol " : ""}${log ? "log" : "no log"}`;
        const bare = await core.stats();
        await core.call("load");
        const loaded = await core.stats();
        const dataDir = freshData(`floor-${smol}-${log}`);
        await core.call("setup", { tenants: 1, port: irc.port, channels: ["#c0"], log, dataDir });
        await core.call("flushLogs");
        const one = await core.stats();
        await core.call("setup", { tenants: 9, port: irc.port, channels: ["#c0"], log, dataDir, first: 1 });
        await core.call("flushLogs");
        const ten = await core.stats();
        // The object type counts are too long to keep.
        raw[label] = Object.fromEntries(Object.entries({ bare, loaded, one, ten }).map(([k, st]) => [k, { ...st, types: undefined }]));
        rows.push(
          { run: label, stage: "bun alone", ...brief(bare) },
          { run: label, stage: "honk modules loaded", ...brief(loaded) },
          { run: label, stage: "1 tenant, 1 channel", ...brief(one) },
          { run: label, stage: "10 tenants, 1 channel", ...brief(ten) },
          { run: label, stage: "=> per extra idle tenant", rssMB: MB((ten.rss - one.rss) / 9), heapMB: MB((ten.jscHeapSize - one.jscHeapSize) / 9) },
        );
        await core.exit();
      });
    }
  }
  console.table(rows);
  save("floor", { rows, raw });
}

/** Cost per channel, and per line of scrollback, with the Log on. */
async function channels() {
  const rows: Record<string, unknown>[] = [];
  for (const n of CHANNEL_COUNTS) {
    await withIrcd(async (irc) => {
      const core = await Core.start();
      await core.call("load");
      const base = await core.stats();
      const chans = channelNames(n);
      say(`channels ${n}: setup`);
      const before = await core.call<Counts>("setup", { tenants: 1, port: irc.port, channels: chans, log: LOG, dataDir: freshData(`channels-${n}`) });
      await core.call("flushLogs");
      const empty = await core.stats();
      say(`channels ${n}: fill`);
      await fill(irc, core, chans, 500, nicksOf(50));
      await core.call("flushLogs");
      const full = await core.stats();
      // The allocator may give pages back to the system some time after a GC.
      await Bun.sleep(20_000);
      const settled = await core.stats();
      const c = await core.call<Counts>("counts");
      rows.push({
        channels: n,
        lines: c.messages,
        emptyRssMB: MB(empty.rss - base.rss),
        fullRssMB: MB(full.rss - base.rss),
        settledRssMB: MB(settled.rss - base.rss),
        fullHeapMB: MB(full.jscHeapSize - base.jscHeapSize),
        heapCapMB: MB(full.jscHeapCapacity - base.jscHeapCapacity),
        "heap KB/empty channel": KB((empty.jscHeapSize - base.jscHeapSize) / n),
        "heap bytes/line": Math.round((full.jscHeapSize - empty.jscHeapSize) / (c.messages - before.messages)),
        "rss bytes/line": Math.round((full.rss - empty.rss) / (c.messages - before.messages)),
        "heap MB/full channel": MB((full.jscHeapSize - base.jscHeapSize) / n),
      });
      await core.exit();
    });
  }
  console.table(rows);
  save("channels", rows);
}

/** Cost per member of a channel: the nick list. */
async function members() {
  const rows: Record<string, unknown>[] = [];
  for (const m of [100, 1000, 5000, 20000]) {
    await withIrcd(async (irc) => {
      const users = nicksOf(m, "m").map((n, i) => (i % 50 === 0 ? `@${n}` : i % 10 === 0 ? `+${n}` : n));
      irc.setUsers("#big", users);
      const core = await Core.start();
      await core.call("load");
      await core.call("setup", { tenants: 1, port: irc.port, channels: ["#small"], log: true, dataDir: freshData(`members-${m}`) });
      const before = await core.stats();
      await core.call("command", { line: "/join #big" });
      say(`members ${m}: join`);
      await core.call("waitUsers", { buffer: "#big", count: m + 1, timeoutMs: 120_000 });
      const after = await core.stats();
      rows.push({
        members: m,
        heapMB: MB(after.jscHeapSize - before.jscHeapSize),
        rssMB: MB(after.rss - before.rss),
        "heap bytes/member": Math.round((after.jscHeapSize - before.jscHeapSize) / m),
        grown: JSON.stringify(grown(before, after, 4)),
      });
      await core.exit();
    });
  }
  console.table(rows);
  save("members", rows);
}

/**
 * Things that come and go. Each step runs ROUNDS times, and the heap is read after each
 * round. A bounded cache grows in the first round and then stays; a leak grows by about
 * the same amount every round. `grown` names the objects the last round added.
 */
const ROUNDS = 3;
async function churn() {
  const rows: Record<string, unknown>[] = [];
  const detail: Record<string, unknown> = {};
  await withIrcd(async (irc) => {
    const core = await Core.start();
    await core.call("load");
    const chans = channelNames(10);
    irc.setUsers("#c0", nicksOf(200, "base"));
    await core.call("setup", { tenants: 1, port: irc.port, channels: chans, log: true, dataDir: freshData("churn") });
    // Warm up: full buffers, so later lines replace old ones instead of adding.
    await fill(irc, core, chans, 500, nicksOf(30));
    await core.call("flushLogs");

    async function step(name: string, round: (r: number) => Promise<void>) {
      say(`churn: ${name}`);
      const start = await core.stats();
      const after: Stats[] = [];
      for (let r = 0; r < ROUNDS; r++) {
        await round(r);
        await core.call("flushLogs");
        after.push(await core.stats());
      }
      const prev = (i: number) => (i === 0 ? start : after[i - 1]!);
      const last = after.at(-1)!;
      const g = grown(prev(ROUNDS - 1), last);
      detail[name] = { start: brief(start), rounds: after.map(brief), grownLastRound: g, grownTotal: grown(start, last) };
      rows.push({
        churn: name,
        ...Object.fromEntries(after.map((s, i) => [`round ${i + 1} heap KB`, Math.round((s.jscHeapSize - prev(i).jscHeapSize) / 1024)])),
        ...Object.fromEntries(after.map((s, i) => [`round ${i + 1} objects`, s.objectCount - prev(i).objectCount])),
        "last round adds": Object.entries(g).slice(0, 3).map(([k, v]) => `${k}+${v}`).join(" "),
      });
    }

    // Lines keep coming into full buffers: the buffers stay at 500.
    await step("10k lines into full buffers", () => fill(irc, core, chans, 1000, nicksOf(30)));

    // 3000 people new to honk join and leave, per round: per-nick state must go.
    let n = 0;
    await step("3k joins+parts of new nicks", async () => {
      for (let i = 0; i < 3000; i++) {
        const nick = `j${n++}`;
        const ch = chans[i % chans.length]!;
        irc.join(nick, ch);
        irc.part(nick, ch, "bye");
        if (i % 500 === 0) await Bun.sleep(1);
      }
      await markAll(irc, core, chans);
    });

    await step("3k join, talk, away, nick, quit", async () => {
      for (let i = 0; i < 3000; i++) {
        const nick = `q${n++}`;
        const ch = chans[i % chans.length]!;
        irc.join(nick, ch);
        irc.sendRaw(tagged(`:${mask(nick)} PRIVMSG ${ch} :${chatText()}`));
        irc.sendRaw(tagged(`:${mask(nick)} AWAY :gone for lunch`));
        irc.renick(nick, `${nick}_`);
        irc.quit(`${nick}_`, "Quit: bye");
        if (i % 500 === 0) await Bun.sleep(1);
      }
      await markAll(irc, core, chans);
    });

    // A spammer, or a popular user: 1000 new DMs open 1000 buffers, then /close.
    await step("1k DMs from new nicks, closed", async (r) => {
      for (let i = 0; i < 1000; i++) {
        irc.sendRaw(tagged(`:${mask(`dm${r}x${i}`)} PRIVMSG $NICK :${chatText()}`));
        if (i % 200 === 0) await Bun.sleep(1);
      }
      irc.sendRaw(tagged(`:${mask(`dmlast${r}`)} PRIVMSG $NICK :marker-dm`));
      await core.call("waitText", { buffer: `dmlast${r}`, text: "marker-dm", timeoutMs: 120_000 });
      await core.call("closeAllDms");
    });

    // 100 channels, each joined, spoken in, and closed.
    await step("100 channels joined, closed", async (r) => {
      for (let i = 0; i < 100; i++) {
        const ch = `#tmp${r}x${i}`;
        await core.call("command", { line: `/join ${ch}` });
        await core.call("waitUsers", { buffer: ch, count: 4 });
        irc.sendRaw(tagged(`:${mask("alice")} PRIVMSG ${ch} :hello ${i}`));
        await core.call("waitText", { buffer: ch, text: `hello ${i}` });
        await core.call("close", { name: ch });
      }
    });

    await step("1k /whois of new nicks", async (r) => {
      for (let i = 0; i < 1000; i++) await core.call("command", { line: `/whois w${r}x${i}` });
      await Bun.sleep(2000);
    });

    // The link drops; honk reconnects and joins again each time.
    await step("30 dropped links", async () => {
      for (let i = 0; i < 30; i++) {
        irc.drop();
        // Until honk has seen the drop, its status still says connected.
        await core.call("waitDisconnected", { timeoutMs: 10_000 });
        await core.call("waitConnected", { timeoutMs: 30_000 });
        await core.call("waitUsers", { buffer: "#c0", count: 201, timeoutMs: 30_000 });
        // Stay up past `stable`, so the next drop starts the backoff over.
        await Bun.sleep(150);
      }
      await markAll(irc, core, chans);
    });

    await core.call("heapSnapshot", { path: join(OUT, "churn-end.heapsnapshot") });
    await core.exit();
  });
  console.table(rows);
  save("churn", { rows, detail });
}

/** The "typical" paying user used by `tenants`: 20 channels of 100 people, full buffers. */
const TYPICAL = { channels: 20, members: 100, lines: Number(flag("lines", "500")) };

function typicalIrcd(irc: FakeIrcd): string[] {
  const chans = channelNames(TYPICAL.channels);
  for (const ch of chans) irc.setUsers(ch, nicksOf(TYPICAL.members, `${ch.slice(1)}m`));
  return chans;
}

/** Many tenants in one process, against one process per tenant. */
async function tenants() {
  const rows: Record<string, unknown>[] = [];
  for (const k of TENANT_COUNTS) {
    await withIrcd(async (irc) => {
      const chans = typicalIrcd(irc);
      const core = await Core.start();
      await core.call("load");
      const base = await core.stats();
      const dir = freshData(`tenants-${k}`);
      // In groups of 10, so the joins don't all land at once.
      for (let first = 0; first < k; first += 10) {
        say(`one process, ${k} tenants: setup ${first}`);
        await core.call("setup", { tenants: Math.min(10, k - first), first, port: irc.port, channels: chans, log: LOG, dataDir: dir });
      }
      await fill(irc, core, chans, TYPICAL.lines, nicksOf(TYPICAL.members, "c0m"));
      await core.call("flushLogs");
      // The allocator gives pages back some time after a GC: read the steady state.
      await Bun.sleep(20_000);
      const s = await core.stats();
      rows.push({
        model: "one process",
        tenants: k,
        lines: TYPICAL.lines,
        totalRssMB: MB(s.rss),
        "rss MB/tenant": MB(s.rss / k),
        "marginal rss MB/tenant": MB((s.rss - base.rss) / k),
        "heap MB/tenant": MB((s.jscHeapSize - base.jscHeapSize) / k),
        ...(s.smaps ? { totalPssMB: MB(s.smaps.Pss! * 1024) } : {}),
      });
      await core.exit();
    });
  }
  for (const k of PROC_COUNTS) {
    await withIrcd(async (irc) => {
      const chans = typicalIrcd(irc);
      const dir = freshData(`procs-${k}`);
      const cores: Core[] = [];
      for (let i = 0; i < k; i++) {
        const core = await Core.start();
        await core.call("load");
        if (i % 5 === 0) say(`process per tenant, ${k}: start ${i}`);
        await core.call("setup", { tenants: 1, first: i, port: irc.port, channels: chans, log: LOG, dataDir: dir });
        cores.push(core);
      }
      await fill(irc, cores, chans, TYPICAL.lines, nicksOf(TYPICAL.members, "c0m"));
      await Promise.all(cores.map((c) => c.call("flushLogs")));
      await Bun.sleep(20_000);
      const all = await Promise.all(cores.map((c) => c.stats()));
      const rss = all.reduce((a, s) => a + s.rss, 0);
      const pss = all[0]!.smaps ? all.reduce((a, s) => a + s.smaps!.Pss! * 1024, 0) : undefined;
      rows.push({
        model: "process per tenant",
        tenants: k,
        lines: TYPICAL.lines,
        totalRssMB: MB(rss),
        "rss MB/tenant": MB(rss / k),
        ...(pss !== undefined ? { totalPssMB: MB(pss), "pss MB/tenant": MB(pss / k) } : {}),
      });
      await Promise.all(cores.map((c) => c.exit()));
    });
  }
  console.table(rows);
  save("tenants", rows);
}

/**
 * Steady traffic for a long time, with people coming and going. Samples the heap after
 * GC every 10 s. A leak shows as a slope in the second half, after the buffers are full.
 */
async function soak() {
  const samples: Record<string, unknown>[] = [];
  await withIrcd(async (irc) => {
    const chans = channelNames(20);
    for (const ch of chans) irc.setUsers(ch, nicksOf(50, `${ch.slice(1)}m`));
    const core = await Core.start();
    await core.call("load");
    await core.call("setup", { tenants: 1, port: irc.port, channels: chans, log: true, dataDir: freshData("soak") });
    const start = Date.now();
    let sent = 0;
    let people = 0;
    let nextSample = start;
    while (Date.now() - start < SOAK_SECONDS * 1000) {
      const tick = Date.now();
      // One tenth of a second of traffic.
      const lines = Math.max(1, Math.round(SOAK_RATE / 10));
      for (let i = 0; i < lines; i++) {
        const ch = chans[Math.floor(rand() * chans.length)]!;
        const r = rand();
        if (r < 0.9) {
          irc.sendRaw(tagged(`:${mask(`${ch.slice(1)}m${Math.floor(rand() * 50)}`)} PRIVMSG ${ch} :${chatText()}`));
        } else if (r < 0.97) {
          // Someone new comes in, says something, and leaves.
          const nick = `s${people++}`;
          irc.join(nick, ch);
          irc.sendRaw(tagged(`:${mask(nick)} PRIVMSG ${ch} :${chatText()}`));
          irc.part(nick, ch, "later");
        } else if (r < 0.99) {
          const nick = `s${people++}`;
          irc.join(nick, ch);
          irc.quit(nick, "Ping timeout: 240 seconds");
        } else {
          irc.sendRaw(tagged(`:${mask(`dm${people++}`)} PRIVMSG $NICK :${chatText()}`));
        }
        sent++;
      }
      if (tick >= nextSample) {
        nextSample += 10_000;
        await markAll(irc, core, [chans[0]!]);
        // A user closes DMs now and then; open ones are expected to cost (see churn).
        if (CLOSE_DMS) await core.call("closeAllDms");
        const s = await core.stats();
        const c = await core.call<Counts>("counts");
        samples.push({ t: Math.round((tick - start) / 1000), sent, ...brief(s), buffers: c.buffers, lines: c.messages });
        console.log(JSON.stringify(samples.at(-1)));
      }
      await Bun.sleep(Math.max(0, 100 - (Date.now() - tick)));
    }
    await core.exit();
  });
  // Slope of the heap over the second half, in MB per hour.
  const half = samples.slice(Math.floor(samples.length / 2));
  const slope = (key: string) => {
    const xs = half.map((s) => s.t as number);
    const ys = half.map((s) => Number(s[key]));
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const num = xs.reduce((a, x, i) => a + (x - mx) * (ys[i]! - my), 0);
    const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
    return den ? ((num / den) * 3600).toFixed(2) : "n/a";
  };
  const summary = { seconds: SOAK_SECONDS, rate: SOAK_RATE, "heap MB/hour (2nd half)": slope("heapMB"), "rss MB/hour (2nd half)": slope("rssMB") };
  console.table([summary]);
  save("soak", { summary, samples });
}

type Metrics = { wallMs: number; cpuMs: number; lagP50: number; lagP99: number; lagMax: number; over50: number; ticks: number };
const SHARD_COUNTS = numbers("shard", "50,100,200");
const SHARD_SECONDS = Number(flag("shard-seconds", "60"));
/** Lines per second into the channels. Every tenant is in every channel, so each tenant gets them all. */
const SHARD_RATE = Number(flag("shard-rate", "10"));
/** The Log options of `shard`: one LogScheduler, its flushMs, and the page cache per Log. */
const SHARD_LOG_OPTIONS = {
  logScheduler: has("log-scheduler"),
  logCacheKiB: number("log-cache"),
  flushMs: number("flush-ms"),
};

/**
 * Many typical tenants in one process, as a hosted shard would run: memory per tenant,
 * CPU per delivered line, event loop delay while idle and under steady traffic, and the
 * time for all tenants to reconnect after every link drops at once.
 */
async function shard() {
  const rows: Record<string, unknown>[] = [];
  const ms = (x: number) => x.toFixed(1);
  for (const k of SHARD_COUNTS) {
    await withIrcd(async (irc) => {
      const chans = typicalIrcd(irc);
      const core = await Core.start();
      await core.call("load");
      const base = await core.stats();
      const dir = freshData(`shard-${k}`);
      const setupStart = Date.now();
      for (let first = 0; first < k; first += 10) {
        say(`shard ${k}: setup ${first}`);
        await core.call("setup", { tenants: Math.min(10, k - first), first, port: irc.port, channels: chans, log: LOG, dataDir: dir, ...SHARD_LOG_OPTIONS });
      }
      const setupS = (Date.now() - setupStart) / 1000;
      say(`shard ${k}: fill`);
      await fill(irc, core, chans, TYPICAL.lines, nicksOf(TYPICAL.members, "c0m"));
      await core.call("flushLogs");
      await Bun.sleep(20_000);
      const mem = await core.stats();

      say(`shard ${k}: idle`);
      await core.call("metricsStart");
      await Bun.sleep(30_000);
      const idle = await core.call<Metrics>("metricsRead");

      say(`shard ${k}: traffic ${SHARD_RATE}/s for ${SHARD_SECONDS} s`);
      await core.call("metricsStart");
      const start = Date.now();
      let sent = 0;
      while (Date.now() - start < SHARD_SECONDS * 1000) {
        const tick = Date.now();
        // The lines due by now, so a rate under 10 a second is not rounded up to one per tick.
        const due = Math.floor(((tick - start) / 1000) * SHARD_RATE) - sent;
        for (let i = 0; i < due; i++) {
          const ch = chans[Math.floor(rand() * chans.length)]!;
          irc.sendRaw(tagged(`:${mask(`${ch.slice(1)}m${Math.floor(rand() * TYPICAL.members)}`)} PRIVMSG ${ch} :${chatText()}`));
          sent++;
        }
        await Bun.sleep(Math.max(0, 100 - (Date.now() - tick)));
      }
      await markAll(irc, core, chans);
      await core.call("flushLogs");
      const busy = await core.call<Metrics>("metricsRead");
      const delivered = sent * k;

      say(`shard ${k}: every link drops`);
      await core.call("metricsStart");
      const dropAt = Date.now();
      irc.drop();
      await core.call("waitDisconnected", { timeoutMs: 10_000 });
      await core.call("waitConnected", { timeoutMs: 300_000 });
      for (const ch of chans) await core.call("waitUsers", { buffer: ch, count: TYPICAL.members + k, timeoutMs: 300_000 });
      const reconnectS = (Date.now() - dropAt) / 1000;
      const storm = await core.call<Metrics>("metricsRead");

      rows.push({
        tenants: k,
        "setup s": setupS.toFixed(1),
        ...(mem.smaps ? { "pss MB": MB(mem.smaps.Pss! * 1024), "pss MB/tenant": MB((mem.smaps.Pss! * 1024) / k) } : {}),
        "rss MB/tenant": MB(mem.rss / k),
        "marginal rss MB/tenant": MB((mem.rss - base.rss) / k),
        "idle cpu %": ms((idle.cpuMs / idle.wallMs) * 100),
        "idle lag p99 ms": ms(idle.lagP99),
        "busy lines/s per tenant": (sent / (busy.wallMs / 1000)).toFixed(1),
        "busy cpu %": ms((busy.cpuMs / busy.wallMs) * 100),
        // Minus what the same time costs with no traffic (timers, Log flushes, PINGs).
        "cpu us/line delivered": (((busy.cpuMs - (idle.cpuMs / idle.wallMs) * busy.wallMs) * 1000) / delivered).toFixed(1),
        "busy lag p50 ms": ms(busy.lagP50),
        "busy lag p99 ms": ms(busy.lagP99),
        "busy lag max ms": ms(busy.lagMax),
        "busy ticks >50ms": busy.over50,
        "reconnect s": reconnectS.toFixed(1),
        "reconnect lag max ms": ms(storm.lagMax),
      });
      save(`shard-${k}`, { k, rate: SHARD_RATE, seconds: SHARD_SECONDS, sent, delivered, setupS, mem: brief(mem), idle, busy, reconnectS, storm });
      await core.exit();
    });
  }
  console.table(rows);
  save("shard", rows);
}

const ALL: Record<string, () => Promise<void>> = { floor, channels, members, churn, tenants, soak, shard };
for (const name of scenarios.length ? scenarios : ["floor"]) {
  const run = ALL[name];
  if (!run) throw new Error(`unknown scenario ${name}; known: ${Object.keys(ALL).join(" ")}`);
  console.log(`\n== ${name} (${process.platform}, bun ${Bun.version}${SMOL ? ", --smol" : ""}${CORE_BIN ? `, ${CORE_BIN}` : ""})`);
  const t = Date.now();
  await run();
  console.log(`   ${((Date.now() - t) / 1000).toFixed(0)} s`);
}
process.exit(0);
