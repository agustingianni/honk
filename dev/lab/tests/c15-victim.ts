// Runs inside a container on the compose network, so a ban on its IP does
// not hit the host. Usage: bun tests/c15-victim.ts <host> <port> <out> <seconds>
import { Probe, Transcript, sleep } from "../probe.ts";
const [host, port, out, secs] = process.argv.slice(2);
const t = new Transcript(`ban victim on ${host}:${port}`);
const target = { host: host!, port: Number(port), tls: false };
const p = await Probe.open("v", target, t);
await p.register("victim" + (Date.now() % 1000), { user: "banme" });
await Promise.race([p.done, sleep(Number(secs) * 1000)]);
p.destroy();
t.note("--- reconnect while the ban is set");
await sleep(1000);
try {
  const q = await Probe.open("v2", target, t);
  await q.register("victim2" + (Date.now() % 1000), { user: "banme" });
  await Promise.race([q.done, sleep(5000)]);
  q.destroy();
} catch (e) {
  t.note(`connect failed: ${e}`);
}
t.save(out!);
