// Claim 15: what a K-line and a D-line (or Z-line) look like to the client.
import { run, client, nick, sleep, oper, ROOT, type Server } from "./lib.ts";
const BAN: Record<string, { k: (ip: string) => string; unk: (ip: string) => string; d: (ip: string) => string; und: (ip: string) => string; port: number; host: string }> = {
  ergo: { host: "ergo", port: 6667, k: (ip) => `KLINE ANDKILL *!*@${ip} :lab kline test`, unk: (ip) => `UNKLINE *!*@${ip}`, d: (ip) => `DLINE ANDKILL ${ip} :lab dline test`, und: (ip) => `UNDLINE ${ip}` },
  "insp-a": { host: "insp-a", port: 6667, k: (ip) => `KLINE *@${ip} 5m :lab kline test`, unk: (ip) => `KLINE *@${ip}`, d: (ip) => `ZLINE ${ip} 5m :lab zline test`, und: (ip) => `ZLINE ${ip}` },
  unreal: { host: "unrealircd", port: 6667, k: (ip) => `KLINE *@${ip} 5m :lab kline test`, unk: (ip) => `KLINE -*@${ip}`, d: (ip) => `ZLINE *@${ip} 5m :lab zline test`, und: (ip) => `ZLINE -*@${ip}` },
  solanum: { host: "solanum", port: 6667, k: (ip) => `KLINE 5 *@${ip} :lab kline test`, unk: (ip) => `UNKLINE *@${ip}`, d: (ip) => `DLINE 5 ${ip} :lab dline test`, und: (ip) => `UNDLINE ${ip}` },
};
const only = process.env.ONLY?.split(",");
for (const s of Object.keys(BAN).filter((s) => !only || only.includes(s))) {
  const b = BAN[s]!;
  for (const kind of ["kline", "dline"] as const) {
    await run(`15-ban-${kind}`, s, async (t) => {
      // UnrealIRCd allows OPER only over TLS by default.
      const o = await client(t, "op", (s === "unreal" ? "unreal-tls" : s) as Server, nick("bo"));
      t.note(`oper: ${await oper(o)}`);
      const name = `honklab-victim-${s}`;
      const out = `/lab/results/15-ban-${kind}-${s}-victim.txt`;
      const proc = Bun.spawn(["docker", "run", "--rm", "--name", name, "--network", "honklab_default", "-v", `${ROOT}:/lab`, "-w", "/lab", "oven/bun:1.4.5", "bun", "tests/c15-victim.ts", b.host, String(b.port), out, "12"], { stdout: "inherit", stderr: "inherit" });
      let ip = "";
      for (let i = 0; i < 40 && !ip; i++) {
        await sleep(250);
        const r = Bun.spawnSync(["docker", "inspect", "-f", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", name]);
        ip = r.stdout.toString().trim();
      }
      t.note(`victim container IP: ${ip}`);
      await sleep(3000);
      const cmd = kind === "kline" ? b.k(ip) : b.d(ip);
      o.send(cmd);
      await sleep(1500);
      await proc.exited;
      o.send(kind === "kline" ? b.unk(ip) : b.und(ip));
      await sleep(1500);
      o.destroy();
      t.note(`victim transcript: results/15-ban-${kind}-${s}-victim.txt`);
    });
  }
}
