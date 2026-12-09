/**
 * Runs a FakeIrcd from the command line, with an HTTP control port on the next port up.
 *
 *   bun run fakeircd --port 16667 --network alpha
 *   curl -d '{"from":"alice","target":"#honk","text":"hi"}' localhost:16668/say
 *
 * See dev/fakeircd/README.md for every control route.
 */
import { appendFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { capName, FakeIrcd, LIST_FAILURES } from "./server.ts";

const USAGE = `usage: bun run fakeircd [--port N] [--network NAME] [--tls] [--without-cap NAME]... [--control N] [--log FILE] [--quiet]

  --port N        IRC port (default 16667)
  --network NAME  the network name honk shows (default FakeNet)
  --tls           speak TLS with a self-signed cert; it prints how to trust it
  --without-cap NAME
                  leave NAME out of CAP LS, such as draft/read-marker; repeat it
                  for more than one
  --control N     HTTP control port (default: the IRC port + 1)
  --log FILE      also append every line to FILE
  --quiet         don't print every line`;

/** The flags, or exit 2 with the usage on a flag that is unknown or lacks its value. */
function parseFlags(args: string[]) {
  try {
    return parseArgs({
      args,
      strict: true,
      options: {
        port: { type: "string" },
        network: { type: "string" },
        tls: { type: "boolean" },
        "without-cap": { type: "string", multiple: true },
        control: { type: "string" },
        log: { type: "string" },
        quiet: { type: "boolean" },
        help: { type: "boolean" },
      },
    }).values;
  } catch (err) {
    console.error(`${(err as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
}

const values = parseFlags(process.argv.slice(2));
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}

const port = Number(values.port ?? 16667);
const logFile = values.log;
if (logFile) writeFileSync(logFile, "");

/** Exits with a short message when a port is taken, instead of a stack trace. */
function failOnPort(err: unknown, port: number): never {
  const code = (err as NodeJS.ErrnoException).code;
  console.error(
    code === "EADDRINUSE"
      ? `fakeircd: port ${port} is in use (another fakeircd?)`
      : `fakeircd: ${String(err)}`,
  );
  process.exit(1);
}

const irc = await FakeIrcd.start({
  port,
  network: values.network,
  tls: Boolean(values.tls),
  log: (line) => {
    if (!values.quiet) console.log(line);
    if (logFile) appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`);
  },
}).catch((err) => failOnPort(err, port));
// Like most networks: honk monitors the nicks of open DMs (see src/irc/monitor.ts).
irc.monitorLimit = 100;
// Like Ergo: /register and /verify work. The code that VERIFY needs is 39281.
irc.accountRegistration = "";
const offered = irc.caps().map(capName);
for (const cap of values["without-cap"] ?? []) {
  if (!offered.includes(cap)) {
    console.error(`--without-cap: fakeircd does not offer "${cap}"\n\n${USAGE}`);
    await irc.stop();
    process.exit(2);
  }
  irc.withheldCaps.add(cap);
}

type Body = Record<string, unknown>;
const s = (b: Body, k: string): string => {
  const v = b[k];
  if (typeof v !== "string" || !v) throw new Error(`missing "${k}"`);
  return v;
};
const opt = (b: Body, k: string): string | undefined =>
  typeof b[k] === "string" ? (b[k] as string) : undefined;
const num = (b: Body, k: string): number | undefined =>
  b[k] === undefined ? undefined : Number(b[k]);

/** POST routes: the JSON body names the arguments. */
const routes: Record<string, (b: Body) => unknown> = {
  say: (b) =>
    irc.say(s(b, "from"), s(b, "target"), opt(b, "text") ?? "", {
      notice: Boolean(b.notice),
      ctcp: opt(b, "ctcp"),
    }),
  join: (b) => irc.join(s(b, "nick"), s(b, "channel"), opt(b, "prefix")),
  part: (b) => irc.part(s(b, "nick"), s(b, "channel"), opt(b, "reason")),
  quit: (b) => irc.quit(s(b, "nick"), opt(b, "reason")),
  back: (b) => irc.back(s(b, "nick")),
  nick: (b) => irc.renick(s(b, "from"), s(b, "to")),
  rename: (b) => irc.renameChannel(s(b, "from"), s(b, "to"), opt(b, "reason"), opt(b, "by")),
  kick: (b) => irc.kick(opt(b, "by") ?? "alice", s(b, "channel"), s(b, "nick"), opt(b, "reason")),
  topic: (b) => irc.setTopic(s(b, "channel"), opt(b, "text") ?? "", opt(b, "by")),
  users: (b) => irc.setUsers(s(b, "channel"), Array.isArray(b.users) ? (b.users as string[]) : []),
  key: (b) => irc.setKey(s(b, "channel"), opt(b, "key") ?? null),
  ban: (b) => irc.ban(s(b, "channel")),
  unban: (b) => irc.unban(s(b, "channel")),
  silence: (b) => irc.silence(s(b, "channel")),
  unsilence: (b) => irc.unsilence(s(b, "channel")),
  ignorepart: (b) => irc.ignorePart(s(b, "channel")),
  unignorepart: (b) => irc.unignorePart(s(b, "channel")),
  forward: (b) => irc.forward(s(b, "from"), opt(b, "to") ?? null),
  history: (b) => irc.fillHistory(s(b, "channel"), num(b, "count") ?? 50),
  raw: (b) => ({ sent: irc.sendRaw(s(b, "line"), num(b, "client")) }),
  drop: (b) => ({ dropped: irc.drop(num(b, "client")) }),
  away: (b) => irc.setAway(s(b, "nick"), opt(b, "text") ?? null),
  whois: (b) => irc.setWhoisLines(s(b, "nick"), Array.isArray(b.lines) ? b.lines.map(String) : []),
  failhistory: (b) => {
    irc.failHistory = b.fail === true;
  },
  failmarkread: (b) => {
    irc.failMarkRead = b.fail === true;
  },
  rejectcap: (b) => {
    irc.rejectCap = b.reject === true;
  },
  sasl: (b) => {
    irc.rejectSasl = b.reject === true;
  },
  delay: (b) => {
    irc.acceptDelayMs = num(b, "ms") ?? 0;
  },
  addchannels: (b) => irc.addChannels(num(b, "count") ?? 1000, opt(b, "prefix")),
  faillist: (b) => {
    const how = opt(b, "how");
    if (how === undefined) return irc.failList(null);
    const failure = LIST_FAILURES.find((f) => f === how);
    if (!failure) throw new Error(`"how" must be one of: ${LIST_FAILURES.join(", ")}`);
    irc.failList(failure, num(b, "times") ?? 1);
  },
  emptylist: (b) => {
    irc.emptyList = b.empty === true;
  },
  listrate: (b) => {
    irc.listRate = num(b, "perSecond") ?? 0;
  },
  ctcpdelay: (b) => {
    irc.ctcpDelayMs = num(b, "ms") ?? 0;
  },
  accountregistration: (b) => {
    irc.accountRegistration = typeof b.value === "string" ? b.value : b.off === true ? null : "";
  },
};

const controlPort = Number(values.control ?? port + 1);
try {
  Bun.serve({
    port: controlPort,
    hostname: "127.0.0.1",
    async fetch(req) {
      const name = new URL(req.url).pathname.slice(1);
      if (req.method === "GET" && name === "clients") return Response.json(irc.clientList());
      if (req.method === "GET" && name === "channels") return Response.json(irc.channelList());
      if (req.method === "GET" && name === "received")
        return Response.json(irc.received.slice(-200));
      const route = routes[name];
      if (req.method !== "POST" || !route) {
        return new Response(`unknown route: ${req.method} /${name}\n`, { status: 404 });
      }
      try {
        const text = await req.text();
        const body = (text ? JSON.parse(text) : {}) as Body;
        return Response.json(route(body) ?? { ok: true });
      } catch (err) {
        return new Response(`${(err as Error).message}\n`, { status: 400 });
      }
    },
  });
} catch (err) {
  await irc.stop();
  failOnPort(err, controlPort);
}

console.log(
  `fakeircd: ${irc.network} on ${irc.host}:${irc.port}${irc.certPath ? " (TLS)" : ""}, control on 127.0.0.1:${controlPort}`,
);
if (irc.certFingerprint)
  console.log(`fakeircd: trust the cert with "tlsFingerprint": "${irc.certFingerprint}" on the server in honk's config`);

const shutdown = () => void irc.stop().then(() => process.exit(0));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
