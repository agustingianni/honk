/**
 * A headless honk Core for memory measurements: IrcManagers and Logs, no renderer.
 * dev/memprobe/run.ts starts it as a child process and drives it over Bun's IPC.
 *
 * It imports nothing from honk at start, so the first "stats" is the floor of Bun
 * itself. "load" imports the modules a Core needs; "setup" makes the tenants. One
 * tenant is one paying user: their own IrcManager and their own Log file.
 */
import { heapStats } from "bun:jsc";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Manager = import("../../src/irc/manager.ts").IrcManager;
type Log = import("../../src/log/log.ts").Log;

interface Tenant {
  manager: Manager;
  log?: Log;
  /** The ids of its servers. The snapshot lists a new server only after the next emit. */
  serverIds: string[];
}

interface SetupSpec {
  tenants: number;
  /** Several IRC servers per tenant, all on the same fakeircd. */
  serversPerTenant?: number;
  port: number;
  channels: string[];
  log: boolean;
  dataDir: string;
  /** Tenants already made in this process; the new ones are numbered after them. */
  first?: number;
  /** One LogScheduler for every Log in this process (src/log/scheduler.ts). */
  logScheduler?: boolean;
  /** SQLite's page cache per Log, in KiB. */
  logCacheKiB?: number;
  /** The LogScheduler's flushMs. */
  flushMs?: number;
}

let mod: {
  IrcManager: typeof import("../../src/irc/manager.ts").IrcManager;
  openLog: typeof import("../../src/log/log.ts").openLog;
  DEFAULT_LOG_SETTINGS: typeof import("../../src/log/log.ts").DEFAULT_LOG_SETTINGS;
  LogScheduler: typeof import("../../src/log/scheduler.ts").LogScheduler;
} | undefined;
let scheduler: InstanceType<NonNullable<typeof mod>["LogScheduler"]> | undefined;

const tenants: Tenant[] = [];

/** /proc/self/smaps_rollup in kB, on Linux. Pss is what this process costs when others share its pages. */
function smaps(): Record<string, number> | undefined {
  try {
    const out: Record<string, number> = {};
    for (const line of readFileSync("/proc/self/smaps_rollup", "utf8").split("\n")) {
      const m = /^(\w+):\s+(\d+) kB/.exec(line);
      if (m) out[m[1]!] = Number(m[2]);
    }
    return out;
  } catch {
    return undefined;
  }
}

function stats() {
  // Twice: the first full GC can leave objects that only the second one frees.
  Bun.gc(true);
  Bun.gc(true);
  const m = process.memoryUsage();
  const h = heapStats();
  return {
    rss: m.rss,
    heapUsed: m.heapUsed,
    heapTotal: m.heapTotal,
    external: m.external,
    jscHeapSize: h.heapSize,
    jscHeapCapacity: h.heapCapacity,
    extraMemory: h.extraMemorySize,
    objectCount: h.objectCount,
    types: h.objectTypeCounts,
    smaps: smaps(),
  };
}

function counts() {
  let servers = 0, buffers = 0, messages = 0, users = 0, connected = 0;
  for (const t of tenants) {
    for (const s of t.manager.getSnapshot().servers) {
      servers++;
      if (s.status === "connected") connected++;
      for (const b of Object.values(s.buffers)) {
        buffers++;
        messages += b.messages.length;
        users += b.users?.length ?? 0;
      }
    }
  }
  return { tenants: tenants.length, servers, connected, buffers, messages, users };
}

async function until(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what} ${JSON.stringify(counts())}`);
    await Bun.sleep(25);
  }
}

function serverIds(): { t: Tenant; id: string }[] {
  const out: { t: Tenant; id: string }[] = [];
  for (const t of tenants) for (const id of t.serverIds) out.push({ t, id });
  return out;
}

async function setup(spec: SetupSpec) {
  const { IrcManager, openLog, DEFAULT_LOG_SETTINGS, LogScheduler } = mod!;
  const first = spec.first ?? tenants.length;
  if (spec.logScheduler) scheduler ??= new LogScheduler({ flushMs: spec.flushMs });
  const made: Tenant[] = [];
  for (let i = first; i < first + spec.tenants; i++) {
    let log: Log | undefined;
    if (spec.log) {
      const opened = openLog(join(spec.dataDir, `t${i}`, "log.db"), DEFAULT_LOG_SETTINGS, {
        scheduler,
        cacheKiB: spec.logCacheKiB,
      });
      if (!opened.log) throw new Error(`no log: ${opened.notices.join("; ")}`);
      log = opened.log;
    }
    const manager = new IrcManager({ log, protocol: { timeouts: { backoff: 200, stable: 100 } }});
    const perTenant = spec.serversPerTenant ?? 1;
    const ids: string[] = [];
    for (let s = 0; s < perTenant; s++) {
      const id = `s${s}`;
      ids.push(id);
      manager.addServer({
        id,
        name: `net${s}`,
        host: "127.0.0.1",
        port: spec.port,
        tls: false,
        nick: perTenant === 1 ? `u${i}` : `u${i}x${s}`,
        channels: spec.channels,
        autoConnect: false,
      });
    }
    const t = { manager, log, serverIds: ids };
    tenants.push(t);
    made.push(t);
  }
  await Promise.all(
    made.flatMap((t) => t.serverIds.map((id) => t.manager.connectServer(id))),
  );
  const want = spec.channels.length;
  await until(
    () =>
      made.every((t) =>
        t.manager.getSnapshot().servers.every(
          (s) => s.status === "connected" && spec.channels.every((c) => (s.buffers[c]?.users?.length ?? 0) > 0),
        ),
      ),
    60_000 + want * 200 * spec.tenants,
    "joins",
  );
  return counts();
}

/** Waits until each server of each tenant shows `text` in `buffer`. */
async function waitText(buffer: string, text: string, timeoutMs: number) {
  await until(
    () =>
      tenants.every((t) =>
        t.manager.getSnapshot().servers.every((s) => {
          const b = s.buffers[buffer] ?? Object.values(s.buffers).find((x) => x.name.toLowerCase() === buffer.toLowerCase());
          return b?.messages.some((m) => m.text === text) ?? false;
        }),
      ),
    timeoutMs,
    `text ${text} in ${buffer}`,
  );
}

/**
 * Event loop delay: a 10 ms timer that notes how late each tick fires. A late tick is
 * time when no tenant in this process could run, so every user's chat froze that long.
 */
const LAG_TICK_MS = 10;
let lags: number[] = [];
let lagTimer: ReturnType<typeof setInterval> | undefined;
let metricsFrom = { cpu: process.cpuUsage(), wall: performance.now() };

function metricsStart() {
  lags = [];
  if (lagTimer) clearInterval(lagTimer);
  let expected = performance.now() + LAG_TICK_MS;
  lagTimer = setInterval(() => {
    const now = performance.now();
    const late = Math.max(0, now - expected);
    lags.push(late);
    expected = now + LAG_TICK_MS;
  }, LAG_TICK_MS);
  metricsFrom = { cpu: process.cpuUsage(), wall: performance.now() };
  scheduler?.resetStats();
}

function metricsRead() {
  const cpu = process.cpuUsage(metricsFrom.cpu);
  const wallMs = performance.now() - metricsFrom.wall;
  if (lagTimer) clearInterval(lagTimer);
  lagTimer = undefined;
  const sorted = [...lags].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  return {
    wallMs,
    cpuMs: (cpu.user + cpu.system) / 1000,
    lagP50: at(0.5),
    lagP99: at(0.99),
    lagMax: sorted.at(-1) ?? 0,
    /** Ticks more than 50 ms late: a pause a person typing would notice. */
    over50: sorted.filter((x) => x > 50).length,
    ticks: sorted.length,
    log: scheduler?.stats,
  };
}

type Request = { id: number; cmd: string; [k: string]: unknown };

async function handle(req: Request): Promise<unknown> {
  switch (req.cmd) {
    case "stats":
      return stats();
    case "load": {
      const [manager, log, sched] = await Promise.all([
        import("../../src/irc/manager.ts"),
        import("../../src/log/log.ts"),
        import("../../src/log/scheduler.ts"),
      ]);
      mod = { IrcManager: manager.IrcManager, openLog: log.openLog, DEFAULT_LOG_SETTINGS: log.DEFAULT_LOG_SETTINGS, LogScheduler: sched.LogScheduler };
      return null;
    }
    case "setup":
      return setup(req as unknown as SetupSpec);
    case "counts":
      return counts();
    case "metricsStart":
      metricsStart();
      return null;
    case "metricsRead":
      return metricsRead();
    case "dump":
      // The status lines of each server, to see why a run is stuck.
      return tenants.map((t) =>
        t.manager.getSnapshot().servers.map((s) => ({ id: s.id, status: s.status, status_lines: s.buffers["*status"]?.messages.map((m) => m.text).slice(-8) })),
      );
    case "waitText":
      await waitText(req.buffer as string, req.text as string, (req.timeoutMs as number) ?? 60_000);
      return counts();
    case "command":
      // A slash command on every server of every tenant, such as "/join #x".
      for (const { t, id } of serverIds()) t.manager.runCommandOn(id, req.line as string);
      return null;
    case "close":
      for (const { t, id } of serverIds()) t.manager.close(id, req.name as string);
      return counts();
    case "closeAllDms": {
      let closed = 0;
      for (const { t, id } of serverIds()) {
        const s = t.manager.getSnapshot().servers.find((x) => x.id === id)!;
        for (const b of Object.values(s.buffers)) {
          if (b.name.startsWith("#") || b.name.startsWith("*")) continue;
          t.manager.close(id, b.name);
          closed++;
        }
      }
      return { closed, ...counts() };
    }
    case "waitDisconnected":
      await until(
        () => tenants.some((t) => t.manager.getSnapshot().servers.some((s) => s.status !== "connected")),
        (req.timeoutMs as number) ?? 10_000,
        "a dropped link",
      );
      return counts();
    case "waitConnected":
      await until(
        () => tenants.every((t) => t.manager.getSnapshot().servers.every((s) => s.status === "connected")),
        (req.timeoutMs as number) ?? 30_000,
        "reconnect",
      );
      return counts();
    case "waitUsers": {
      // Until each server sees `count` users in `buffer`.
      const buffer = req.buffer as string;
      const count = req.count as number;
      await until(
        () => tenants.every((t) => t.manager.getSnapshot().servers.every((s) => (s.buffers[buffer]?.users?.length ?? 0) === count)),
        (req.timeoutMs as number) ?? 60_000,
        `users ${count} in ${buffer}`,
      );
      return counts();
    }
    case "heapSnapshot":
      Bun.gc(true);
      writeFileSync(req.path as string, Bun.generateHeapSnapshot("v8"));
      return null;
    case "flushLogs":
      // Leave time for batched Log writes to land, so their memory is counted.
      await Bun.sleep(1500);
      return null;
    case "exit":
      for (const t of tenants) t.manager.disconnectAll();
      setTimeout(() => process.exit(0), 50);
      return null;
    default:
      throw new Error(`unknown cmd ${req.cmd}`);
  }
}

process.on("message", (req: Request) => {
  handle(req).then(
    (result) => process.send!({ id: req.id, result }),
    (err: Error) => process.send!({ id: req.id, error: err.stack ?? String(err) }),
  );
});
// The driver is gone (it exited or crashed): so is this Core.
process.on("disconnect", () => process.exit(0));
process.send!({ ready: true });
// Keep the process alive while it waits for commands.
setInterval(() => {}, 1 << 30);
