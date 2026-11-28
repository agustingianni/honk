// Claim 1: a CAP REQ with one cap the server does not offer is NAKed as a whole.
import { run, servers, Probe, sleep } from "./lib.ts";
await Promise.all(servers().map((s) => run("01-cap-nak", s, async (t) => {
  const p = await Probe.open("a", s, t);
  p.send("CAP LS 302");
  await p.waitFor(/ CAP \S+ LS (?!\*)/);
  for (const req of ["multi-prefix bogus.example/nope", "multi-prefix draft/not-a-real-cap server-time", "multi-prefix", "multi-prefix server-time", "-multi-prefix bogus.example/nope"]) {
    p.send(`CAP REQ :${req}`);
    await p.waitFor(/ CAP \S+ (ACK|NAK) /);
  }
  p.send("CAP LIST");
  await p.waitFor(/ CAP \S+ LIST /);
  await sleep(200);
  p.destroy();
})));
