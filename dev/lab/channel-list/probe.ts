// Connect to one IRC server, register, record ISUPPORT, then time LIST queries.
// See README.md. This script can talk to a public network: run it by hand, rarely.
//
//   bun probe.ts <name> <host> <port> <tls:0|1> <outdir> [query ...]
//
// Queries run in order, GAP ms apart. "FULL" is a plain LIST; anything else is
// sent as its argument, such as ">0", "*rust*" or "C<60". With no query, one
// full LIST. It writes <outdir>/<name>.json (ISUPPORT, notices, timings) and
// <outdir>/<name>.list<N>.txt (the raw 322 lines of query N).
//
// Environment: WAIT (ms after the MOTD before the first LIST, default 3000; use
// 65000 for servers that refuse LIST in the first minute), GAP (ms between
// queries, default 2000), TIMEOUT (ms, default 240000), PASS, NICK, USERNAME
// (for a bouncer login).
import { connect as tlsConnect } from "node:tls";
import { connect as tcpConnect, type Socket } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";

const [name, host, portArg, tlsArg, outdir, ...args] = process.argv.slice(2);
if (!name || !host || !portArg || !tlsArg || !outdir) {
  console.error("usage: bun probe.ts <name> <host> <port> <tls:0|1> <outdir> [query ...]");
  process.exit(2);
}
const env = (key: string, fallback: number) => Number(process.env[key] ?? fallback);
const useTls = tlsArg === "1";
mkdirSync(outdir, { recursive: true });

const nick = process.env.NICK ?? "lst" + Math.random().toString(36).slice(2, 8);
const queries = (args.length ? args : ["FULL"]).map((q) => (q === "FULL" ? "" : q));
const t0 = performance.now();
const ms = () => Math.round(performance.now() - t0);

interface Result {
  query: string;
  atMs: number;
  /** "323", or the numeric that ended the query early (263 is RPL_TRYAGAIN), or "timeout". */
  why: string;
  channels: number;
  bytes: number;
  firstMs: number | null;
  totalMs: number;
}
const results: Result[] = [];
const isupport: string[] = [];
const events: string[] = [];
let index = -1;
let ended = -1;
let start = 0;
let first = 0;
let bytes = 0;
let lines: string[] = [];
let done = false;

const sock: Socket = useTls
  ? tlsConnect({ host, port: Number(portArg), servername: host, rejectUnauthorized: false })
  : tcpConnect({ host, port: Number(portArg) });
const send = (line: string) => sock.write(line + "\r\n");

sock.on(useTls ? "secureConnect" : "connect", () => {
  events.push(`${ms()} connected`);
  if (process.env.PASS) send(`PASS ${process.env.PASS}`);
  send(`NICK ${nick}`);
  send(`USER ${process.env.USERNAME ?? nick} 0 * :list probe`);
});

function nextQuery() {
  index++;
  if (index >= queries.length) return finish("done");
  start = performance.now();
  first = 0;
  bytes = 0;
  lines = [];
  const q = queries[index]!;
  send(q ? `LIST ${q}` : "LIST");
}

// A server that refuses sends 263 and then 323; count the query once.
function endQuery(why: string) {
  if (ended === index) return;
  ended = index;
  const result: Result = {
    query: queries[index] || "(full)",
    atMs: ms(),
    why,
    channels: lines.length,
    bytes,
    firstMs: first ? Math.round(first - start) : null,
    totalMs: Math.round(performance.now() - start),
  };
  results.push(result);
  writeFileSync(`${outdir}/${name}.list${index}.txt`, lines.join("\n"));
  console.log(name, JSON.stringify(result));
  setTimeout(nextQuery, env("GAP", 2000));
}

function handle(line: string) {
  const parts = line.split(" ");
  let at = line.startsWith("@") ? 1 : 0;
  if (parts[at]?.startsWith(":")) at++;
  const command = parts[at] ?? "";
  if (command === "PING") return void send("PONG " + parts.slice(at + 1).join(" "));
  if (command === "001") events.push(`${ms()} registered`);
  if (command === "005") isupport.push(...parts.slice(at + 2).filter((p) => !p.startsWith(":")));
  if (command === "376" || command === "422") {
    events.push(`${ms()} motd end`);
    setTimeout(nextQuery, env("WAIT", 3000));
  }
  if (index >= 0 && index < queries.length) {
    if (command === "322") {
      if (!first) first = performance.now();
      bytes += Buffer.byteLength(line) + 2;
      lines.push(line);
      return;
    }
    if (command === "323") return endQuery("323");
    if (["263", "416", "421", "461", "481"].includes(command)) {
      events.push(`${ms()} ${line}`);
      return endQuery(command);
    }
    // ergo and Snoonet explain a refusal in a NOTICE.
    if (command === "NOTICE" && /list/i.test(line)) events.push(`${ms()} ${line}`);
  }
  if (["ERROR", "433", "465"].includes(command)) events.push(`${ms()} ${line}`);
}

let buf = "";
sock.on("data", (data: Buffer) => {
  buf += data.toString("utf8");
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    handle(buf.slice(0, i).replace(/\r$/, ""));
    buf = buf.slice(i + 1);
  }
});

function finish(why: string) {
  if (done) return;
  done = true;
  writeFileSync(
    `${outdir}/${name}.json`,
    JSON.stringify({ name, host, port: Number(portArg), tls: useTls, why, isupport, events, results }, null, 2),
  );
  try {
    send("QUIT :bye");
  } catch {
    // The socket is already gone.
  }
  setTimeout(() => process.exit(0), 500);
}

sock.on("error", (e: Error) => {
  events.push(`${ms()} error ${e.message}`);
  finish("error");
});
sock.on("close", () => finish("closed"));
setTimeout(() => {
  if (index >= 0 && index < queries.length) endQuery("timeout");
  finish("timeout");
}, env("TIMEOUT", 240_000));
