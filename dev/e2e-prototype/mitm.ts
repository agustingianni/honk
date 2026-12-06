// An evil IRC "server": a TCP proxy in front of fakeircd that runs a full man in the
// middle on honk's handshake, following the protocol with its own two key pairs.
// bun mitm.ts <listen> <upstream>
import { commitTo, formatWire, newKeyPair, parseWire } from "/Users/goose/workspace/honk-e2e-proto/src/irc/secureDm.prototype.ts";

const [listen, upstream] = [Number(process.argv[2] ?? 17670), Number(process.argv[3] ?? 17667)];
const toB = await newKeyPair(); // what the initiator's peer sees
const toA = await newKeyPair(); // what the initiator sees
const commitB = await commitTo(toB.pub);

function rewrite(line: string): string {
  const m = /^(PRIVMSG \S+ :)(\+honk-e2e .*)$/.exec(line);
  if (!m) return line;
  const w = parseWire(m[2]!);
  if (!w) return line;
  let out = m[2]!;
  if (w.op === "commit") out = formatWire({ op: "commit", sid: w.sid, data: commitB });
  if (w.op === "key") out = formatWire({ op: "key", sid: w.sid, data: toA.pub });
  if (w.op === "open") out = formatWire({ op: "open", sid: w.sid, data: toB.pub });
  console.log(`MITM rewrote ${w.op}`);
  return m[1] + out;
}

Bun.listen<{ up?: import("bun").Socket; buf: string }>({
  hostname: "127.0.0.1",
  port: listen,
  socket: {
    async open(client) {
      client.data = { buf: "" };
      client.data.up = await Bun.connect({
        hostname: "127.0.0.1",
        port: upstream,
        socket: { data: (_s, d) => void client.write(d), close: () => void client.end() },
      });
    },
    data(client, d) {
      client.data.buf += d.toString();
      let i: number;
      while ((i = client.data.buf.indexOf("\r\n")) >= 0) {
        const line = client.data.buf.slice(0, i);
        client.data.buf = client.data.buf.slice(i + 2);
        client.data.up?.write(rewrite(line) + "\r\n");
      }
    },
    close: (client) => void client.data.up?.end(),
  },
});
console.log(`mitm on ${listen} -> ${upstream}`);
