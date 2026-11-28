// Shared helpers for the claim tests. Each test writes
// results/<claim>-<server>.txt with the real transcript.
import { Probe, Transcript, sleep, type ProbeOptions } from "../probe.ts";
export { Probe, Transcript, sleep };

export const ROOT = new URL("..", import.meta.url).pathname;
/** Servers a client can talk to directly. insp-b is only used for netsplits. */
export const CLIENT_SERVERS = ["ergo", "insp-a", "unreal", "solanum", "soju"] as const;
export type Server = (typeof CLIENT_SERVERS)[number] | "insp-b";

export function servers(): Server[] {
  const only = process.env.ONLY?.split(",");
  return only ? (only as Server[]) : [...CLIENT_SERVERS];
}

let seq = 0;
/** A short unique nick (solanum allows 16 chars). */
export function nick(base: string) {
  return `${base}${(Date.now() % 100000).toString(36)}${(seq++).toString(36)}`;
}

/** Open and register. On soju, log in as goose/ergo with PASS. */
export async function client(t: Transcript, name: string, server: Server, n: string, o: { caps?: string[]; opts?: ProbeOptions; sasl?: { user: string; pass: string } } = {}) {
  const p = await Probe.open(name, server, t, o.opts);
  const soju = server === "soju";
  const r = await p.register(n, { caps: o.caps, sasl: o.sasl, pass: soju ? "labpass" : undefined, user: soju ? "goose/ergo" : undefined });
  if (r && / 001 /.test(r)) await p.waitFor(/ (376|422) /, 5000); // end of MOTD
  return p;
}

export async function run(claim: string, server: string, fn: (t: Transcript) => Promise<void>) {
  const t = new Transcript(`claim ${claim} on ${server}`);
  try {
    await fn(t);
  } catch (e) {
    t.note(`TEST ERROR: ${(e as Error).stack ?? e}`);
  }
  t.save(`${ROOT}results/${claim}-${server}.txt`);
  console.log(`wrote results/${claim}-${server}.txt`);
}

export async function oper(p: Probe) {
  p.send("OPER admin labpass");
  return p.waitFor(/ (381|491|464) /, 5000);
}

/** Two clients in one fresh channel: a (op) and b. On soju, b is a direct ergo client. */
export async function pair(t: Transcript, s: Server, ch: string, o: { capsA?: string[]; capsB?: string[]; optsB?: ProbeOptions } = {}) {
  const a = await client(t, "a", s, nick("pa"), { caps: o.capsA });
  a.send(`JOIN ${ch}`);
  await a.waitFor(/ 366 /, 5000);
  const bs: Server = s === "soju" ? "ergo" : s;
  const b = await client(t, "b", bs, nick("pb"), { caps: o.capsB, opts: o.optsB });
  b.send(`JOIN ${ch}`);
  await b.waitFor(/ 366 /, 5000);
  await sleep(300);
  return { a, b };
}
export const chan = (base: string) => `#${base}${(Date.now() % 100000).toString(36)}`;
