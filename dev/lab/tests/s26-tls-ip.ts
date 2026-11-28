// Session claim 26: Bun tls.connect to an IP host with no servername. Does it
// check the IP SAN? Uses a local TLS echo server, once with the lab cert
// (IP:127.0.0.1 in SAN) and once with a cert that has only DNS:localhost.
import tls from "node:tls";
import { readFileSync } from "node:fs";
import { Transcript, ROOT } from "./lib.ts";
const t = new Transcript(`session claim 26, Bun ${Bun.version}`);
for (const [label, cert, key] of [["cert with IP SAN", "certs/cert.pem", "certs/key.pem"], ["cert without IP SAN", "certs/noip-cert.pem", "certs/noip-key.pem"]]) {
  const srv = tls.createServer({ cert: readFileSync(ROOT + cert!), key: readFileSync(ROOT + key!) }, (s) => s.end("hello\r\n"));
  await new Promise<void>((r) => srv.listen(16690, "127.0.0.1", r));
  for (const sni of [false, true]) {
    const opts: tls.ConnectionOptions = { host: "127.0.0.1", port: 16690, ca: readFileSync(ROOT + cert!, "utf8"), ...(sni ? { servername: "localhost" } : {}) };
    const res = await new Promise<string>((resolve) => {
      try {
        const c = tls.connect(opts, () => { resolve(`connected, authorized=${c.authorized}`); c.destroy(); });
        c.on("error", (e: any) => resolve(`error ${e.code ?? ""}: ${e.message}`));
      } catch (e: any) { resolve(`throws ${e.code ?? ""}: ${e.message}`); }
    });
    t.note(`${label}; host 127.0.0.1; ${sni ? 'servername "localhost"' : "no servername"} -> ${res}`);
  }
  srv.close();
  const res2 = await new Promise<string>((resolve) => {
    try { const c = tls.connect({ host: "127.0.0.1", port: 1, servername: "127.0.0.1" }); c.on("error", (e: any) => resolve(`error ${e.code ?? ""}: ${e.message}`)); }
    catch (e: any) { resolve(`throws ${e.code ?? ""}: ${e.message}`); }
  });
  if (label === "cert with IP SAN") t.note(`servername "127.0.0.1" (what honk does today) -> ${res2}`);
}
t.save(ROOT + "results/s26-bun-tls-ip-san-bun.txt");
console.log(t.toString());
