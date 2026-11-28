/**
 * The client that gets banned in scenario h. bans.ts runs it inside a container on the
 * compose network, so a ban on its IP does not hit the host. It prints "READY <ip>",
 * then "RESULT <json>". Usage: bun dev/lab/scenarios/victim.ts <server> <transcript file>
 */
import { networkInterfaces } from "node:os";
import { describeState, memoryStsStore, Session, tcpTransport, type SessionState, type Transport } from "../../../src/irc/protocol/index.ts";
import { CA, LAB_SERVERS, sleep, Transcript, type ServerName } from "./lib.ts";

const [server, file] = process.argv.slice(2);
if (!server || !file || !(server in LAB_SERVERS)) throw new Error("usage: victim.ts <server> <file>");
const lab = LAB_SERVERS[server as ServerName];
// STS policies name host ports; inside the network the TLS port is another one.
const INSIDE_TLS: Record<number, { host: string; port: number }> = {
  16697: { host: "ergo", port: 6697 },
  16698: { host: "insp-a", port: 16698 },
  16700: { host: "unrealircd", port: 6697 },
};
const transport: Transport = {
  open: (t, signal) => {
    const m = t.tls ? INSIDE_TLS[t.port] : undefined;
    return tcpTransport.open(m ? { ...t, host: m.host, port: m.port, servername: "localhost" } : t, signal);
  },
};
const t = new Transcript(`ban victim on ${server}`);
const states: SessionState[] = [];
const s = new Session({
  host: lab.inside.host,
  port: lab.inside.port,
  tls: false,
  ca: CA,
  nick: `victim${Date.now() % 10000}`,
  username: "banme",
  transport,
  sts: memoryStsStore(),
  trace: (tr) => t.log("v", tr.kind === "in" ? "<-" : tr.kind === "out" ? "->" : "**", tr.text),
});
s.subscribe((e) => {
  if (e.kind === "state") states.push(e.state);
  if (e.kind === "ready") {
    const ip = Object.values(networkInterfaces())
      .flat()
      .find((a) => a && a.family === "IPv4" && !a.internal)?.address;
    console.log(`READY ${ip}`);
  }
});
s.connect();
const end = Date.now() + 40_000;
while (s.state.kind !== "stopped" && Date.now() < end) await sleep(200);
const stoppedAt = s.state;
t.note(`state after the ban: ${describeState(stoppedAt)}`);
await sleep(15_000); // a retry loop would show here
// Connects after we were registered (an STS upgrade before it is one more).
const connects = states.slice(states.findIndex((x) => x.kind === "registered")).filter((x) => x.kind === "connecting").length;
t.note(`connect attempts after registering: ${connects}; states: ${states.map((x) => x.kind).join(" -> ")}`);
t.save(file);
const fatal = stoppedAt.kind === "stopped" ? stoppedAt.fatal : undefined;
console.log("RESULT " + JSON.stringify({ state: describeState(stoppedAt), kind: stoppedAt.kind, fatal, connects }));
s.stop();
process.exit(0);
