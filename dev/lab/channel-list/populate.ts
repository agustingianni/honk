// Fill a lab server with channels, so LIST has something to send. Lab only:
// it only connects to 127.0.0.1. See README.md.
//
//   bun populate.ts <port> <channels> <per-client> <nick-prefix>
//
// Opens enough clients that each joins <per-client> channels and sets a topic.
// It keeps running, because a channel goes away when its last user leaves.
// Prints "READY" when every channel exists. Stop it with Ctrl+C.
//
// Environment: PACE (ms between lines of one client, default 15), PAR (clients
// that join at the same time, default 10). Servers with flood limits need slower
// settings, for example InspIRCd PACE=400 PAR=40 with 50 per client, and
// Solanum PACE=1100 PAR=100 with 15 per client (max_chans_per_user = 15).
import { connect, type Socket } from "node:net";

const [portArg, totalArg, perArg, prefix] = process.argv.slice(2);
if (!portArg || !totalArg || !perArg || !prefix) {
  console.error("usage: bun populate.ts <port> <channels> <per-client> <nick-prefix>");
  process.exit(2);
}
const port = Number(portArg);
const total = Number(totalArg);
const perClient = Number(perArg);
const pace = Number(process.env.PACE ?? 15);
const parallel = Number(process.env.PAR ?? 10);
const WORDS = "rust linux python go haskell nix debian arch music games anime chess math art books k8s docker emacs vim security".split(" ");
const sockets: Socket[] = [];

function client(index: number): Promise<void> {
  return new Promise((resolve) => {
    const nick = `${prefix}${index}`;
    const sock = connect({ host: "127.0.0.1", port });
    sockets.push(sock);
    const queue: string[] = [];
    let busy = false;
    const pump = () => {
      const line = queue.shift();
      busy = line !== undefined;
      if (line === undefined) return;
      sock.write(line + "\r\n");
      setTimeout(pump, pace);
    };
    const send = (line: string) => {
      queue.push(line);
      if (!busy) pump();
    };
    sock.on("connect", () => sock.write(`NICK ${nick}\r\nUSER ${nick} 0 * :populate\r\n`));
    let buf = "";
    sock.on("data", (data: Buffer) => {
      buf += data.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        const parts = line.split(" ");
        if (parts[0] === "PING") sock.write(`PONG ${parts.slice(1).join(" ")}\r\n`);
        if (parts[1] === "001") {
          for (let k = 0; k < perClient && index * perClient + k < total; k++) {
            const n = index * perClient + k;
            const word = WORDS[n % WORDS.length]!;
            const channel = `#${word}-${n}`;
            send(`JOIN ${channel}`);
            send(`TOPIC ${channel} :Channel ${n} about ${word} and ${WORDS[(n * 7) % WORDS.length]} | rules: be nice | https://example.org/${n}`);
          }
          // The PONG to this PING says every line before it was read.
          send("PING :populate-done");
        }
        if (line.endsWith(" :populate-done") || line.endsWith(" populate-done")) resolve();
        if (["263", "405", "471", "473", "474"].includes(parts[1] ?? "") || parts[0] === "ERROR") {
          console.error(nick, line.slice(0, 160));
        }
      }
    });
    sock.on("error", (e: Error) => console.error(nick, e.message));
  });
}

const clients = Math.ceil(total / perClient);
for (let i = 0; i < clients; i += parallel) {
  await Promise.all(Array.from({ length: Math.min(parallel, clients - i) }, (_, k) => client(i + k)));
}
console.log("READY", total, "channels", clients, "clients");
process.on("SIGINT", () => {
  for (const s of sockets) s.end("QUIT :done\r\n");
  setTimeout(() => process.exit(0), 300);
});
setInterval(() => {}, 1 << 30);
