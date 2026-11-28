/**
 * Scenario h, the ban part: an oper on the host K-lines a client that runs in a
 * container (victim.ts), then removes the K-line. Usage: bun dev/lab/scenarios/bans.ts [servers]
 */
import { check, LAB_SERVERS, MAIN, na, nick, Raw, RESULTS, ROOT, scenario, sleep, type ServerName } from "./lib.ts";

const BAN: Partial<Record<ServerName, { k: (ip: string) => string; unk: (ip: string) => string }>> = {
  ergo: { k: (ip) => `KLINE ANDKILL *!*@${ip} :lab kline test`, unk: (ip) => `UNKLINE *!*@${ip}` },
  "insp-a": { k: (ip) => `KLINE *@${ip} 5m :lab kline test`, unk: (ip) => `KLINE *@${ip}` },
  unreal: { k: (ip) => `KLINE *@${ip} 5m :lab kline test`, unk: (ip) => `KLINE -*@${ip}` },
  solanum: { k: (ip) => `KLINE 5 *@${ip} :lab kline test`, unk: (ip) => `UNKLINE *@${ip}` },
};
const servers = (process.argv[2]?.split(",") ?? MAIN).filter((s): s is ServerName => s in LAB_SERVERS);
await Promise.all(
  servers.map((s) =>
    scenario("h", s, async (t) => {
      const ban = BAN[s];
      if (!ban) return na(`${s} is a Bouncer: it has no K-line of its own`);
      const op = await Raw.open("op", s, t);
      await op.register(nick("bo"));
      op.send("OPER admin labpass");
      t.note(`oper: ${await op.waitFor(/ (381|491|464) /, 5000)}`);
      const name = `honk-protocol-victim-${s}`;
      // The container sees the repo at /honk and writes its transcript to RESULTS.
      const proc = Bun.spawn(
        ["docker", "run", "--rm", "--name", name, "--network", "honklab_default", "-v", `${ROOT}:/honk:ro`, "-v", `${RESULTS}:/results`,
          "-e", "HONK_LAB_RESULTS=/results", "-e", "HONK_LAB_CA=/honk-ca.pem", "-v", `${process.env.HONK_LAB_CA ?? `${ROOT}/dev/lab/certs/cert.pem`}:/honk-ca.pem:ro`,
          "-w", "/honk", "oven/bun:1.4.5", "bun", "dev/lab/scenarios/victim.ts", s, `h-${s}-victim.txt`],
        { stdout: "pipe", stderr: "inherit" },
      );
      let out = "";
      let ip = "";
      const reader = (async () => {
        const decoder = new TextDecoder();
        for await (const chunk of proc.stdout) {
          out += decoder.decode(chunk);
          ip ||= /READY (\S+)/.exec(out)?.[1] ?? "";
        }
      })();
      for (let i = 0; i < 100 && !ip; i++) await sleep(200);
      if (!ip) return check(false, `the victim did not register: ${out}`);
      t.note(`victim IP ${ip}; sending the K-line`);
      await sleep(1000);
      op.send(ban.k(ip));
      await proc.exited;
      await reader;
      op.send(ban.unk(ip));
      await sleep(1000);
      op.close();
      const r = JSON.parse(/RESULT (.*)/.exec(out)?.[1] ?? "{}") as { state?: string; kind?: string; fatal?: { code: string }; connects?: number };
      t.note(`victim transcript: h-${s}-victim.txt`);
      return check(r.kind === "stopped" && r.fatal?.code === "banned" && r.connects === 0, `${r.state}; ${r.connects} reconnects in the 15 s after`);
    }),
  ),
);
process.exit(0);
