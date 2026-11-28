// Creates the Atheme test accounts and channel on solanum (safe to run again):
//   goose  / labpass        + the cert in certs/client/ for SASL EXTERNAL
//   umlaut / pässwörd-日本
//   #honk-reg, registered to goose, MLOCK +r (only logged-in users may join), GUARD on
// Writes results/atheme-setup.txt.
import { readFileSync } from "node:fs";
import { Probe, Transcript, ROOT, sleep } from "./lib.ts";

const CERT = readFileSync(`${ROOT}certs/client/cert.pem`, "utf8");
const KEY = readFileSync(`${ROOT}certs/client/key.pem`, "utf8");
const t = new Transcript("atheme setup: accounts goose, umlaut; channel #honk-reg");
const ns = /:NickServ!\S+ NOTICE /;
const cs = /:ChanServ!\S+ NOTICE /;

async function account(name: string, password: string, withCert: boolean) {
  const p = await Probe.open(name, "solanum-tls", t, withCert ? { cert: CERT, key: KEY } : {});
  await p.register(name);
  await p.waitFor(/ (376|422) /);
  p.send(`PRIVMSG NickServ :REGISTER ${password} ${name}@lab.localhost`);
  await p.waitFor(ns);
  await sleep(500);
  p.sendSecret(`PRIVMSG NickServ :IDENTIFY ${name} ${password}`, `PRIVMSG NickServ :IDENTIFY ${name} <hidden>`);
  await p.waitFor(/ 900 /, 5000);
  if (withCert) {
    p.send("PRIVMSG NickServ :CERT ADD");
    await p.waitFor(ns);
    p.send("PRIVMSG NickServ :CERT LIST");
    await p.waitFor(/End of/i);
    p.send("JOIN #honk-reg");
    await p.waitFor(/ 366 /);
    p.send("PRIVMSG ChanServ :REGISTER #honk-reg");
    await p.waitFor(cs);
    p.send("PRIVMSG ChanServ :SET #honk-reg MLOCK +ntr");
    await p.waitFor(cs);
    // GUARD: ChanServ stays in the channel, so it (and its +r) exists when empty.
    p.send("PRIVMSG ChanServ :SET #honk-reg GUARD ON");
    await p.waitFor(cs);
  }
  await sleep(500);
  p.close("setup done");
  await p.done;
}

await account("goose", "labpass", true);
await account("umlaut", "pässwörd-日本", false);
t.save(`${ROOT}results/atheme-setup.txt`);
console.log(t.toString());
process.exit(0);
