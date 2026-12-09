// Session claim 28 (#153, #158): on a plain link to a public address with a password,
// honk sends CAP LS alone and stops unless the server offers STS. This runs honk's real
// IrcManager against a lab server on 127.0.0.1, with the link reported as the public
// address 203.0.113.5, so the hold applies. It records every line on the wire and every
// *status line.
//
//   bun tests/s28-no-cap-hold.ts                  # ircnet for 130 s, then solanum for 5 s
//   ONLY=solanum SECONDS=10 bun tests/s28-no-cap-hold.ts
//
// ircnet (ircd 2.11, no CAP) should stop after two attempts of 60 s, with "the server did
// not answer CAP". solanum (CAP, no sts) should stop at once. No line but CAP LS 302 may
// go out on either.
import { IrcManager } from "../../../src/irc/manager.ts";
import { findBuffer } from "../../../src/irc/buffers.ts";
import { STATUS_BUFFER } from "../../../src/irc/names.ts";
import { tcpTransport } from "../../../src/irc/protocol/transport.ts";
import { SERVERS } from "../probe.ts";
import { Transcript, ROOT } from "./lib.ts";

const PUBLIC = "203.0.113.5";
const RUNS: [string, number][] = [
  ["ircnet", 130],
  ["solanum", 5],
];
const only = process.env.ONLY?.split(",");

for (const [server, defaultSeconds] of RUNS) {
  if (only && !only.includes(server)) continue;
  const seconds = Number(process.env.SECONDS ?? defaultSeconds);
  const port = SERVERS[server]!.port;
  const t = new Transcript(`session claim 28: the plaintext hold against ${server}, ${seconds} s`);
  const t0 = Date.now();
  const log = (s: string) => t.note(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} ${s}`);
  const written: string[] = [];

  const m = new IrcManager({
    protocol: {
      transport: {
        open: async (target, signal) => {
          log(`-- open ${target.host}:${target.port} tls=${target.tls}`);
          const link = await tcpTransport.open({ ...target, host: "127.0.0.1" }, signal);
          return {
            peer: PUBLIC,
            local: link.local,
            write: (line: string) => {
              written.push(line);
              log(`>> ${line}`);
              link.write(line);
            },
            close: () => link.close(),
            chunks: async function* () {
              const dec = new TextDecoder();
              for await (const c of link.chunks()) {
                for (const l of dec.decode(c).split("\r\n")) if (l) log(`<< ${l}`);
                yield c;
              }
              log("-- server closed");
            },
          };
        },
      },
    },
  });
  let seen = 0;
  m.subscribe(() => {
    const msgs = findBuffer(m.getSnapshot().servers[0], STATUS_BUFFER)?.messages ?? [];
    for (; seen < msgs.length; seen++) log(`*status: ${msgs[seen]!.text}`);
  });
  m.addServer({
    id: "lab",
    name: "lab",
    host: "irc.example.org",
    port,
    tls: false,
    nick: "holdprobe",
    password: "labpass",
    channels: [],
    autoConnect: false,
  });
  await m.connectServer("lab");
  await Bun.sleep(seconds * 1000);
  log(`-- end, state: ${m.getSnapshot().servers[0]?.status}`);
  m.disconnectAll();
  const leaked = written.filter((l) => l !== "CAP LS 302");
  t.note(leaked.length === 0 ? "OK: only CAP LS 302 went out" : `LEAK: ${leaked.join(" | ")}`);
  t.save(`${ROOT}results/s28-no-cap-hold-${server}.txt`);
  console.log(t.toString());
}
process.exit(0);
