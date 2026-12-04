/**
 * Fills a new log file with three months of made-up chat, so the search clip
 * (scripts/tapes/search.tape) has something to find. Made-up people, no real IRC.
 *
 *   bun scripts/tapes/seed-log.ts $XDG_DATA_HOME/honk/logs.db libera
 *
 * The lines are the same on every run; only their dates follow today.
 */
import { DEFAULT_LOG_SETTINGS, openLog, type LogBuffer } from "../../src/log/log.ts";

const [path, serverId = "libera"] = process.argv.slice(2);
if (!path) {
  console.error("usage: bun scripts/tapes/seed-log.ts <logs.db> [server id]");
  process.exit(2);
}

const opened = openLog(path, DEFAULT_LOG_SETTINGS);
if (!opened.log) {
  console.error(`seed-log: ${opened.off}`);
  process.exit(1);
}
const log = opened.log;
log.setNetwork(serverId, { display: "Libera.Chat" });

const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

/** [days ago, minutes into that day after 09:00, buffer, nick, text]. */
type Seed = [number, number, string, string, string];

// The lines the clip looks for: tls, alice, the borrow checker.
const LINES: Seed[] = [
  [84, 30, "#rust", "alice", "the borrow checker caught a use after free in my parser today"],
  [80, 95, "#honk", "bob", "does honk do tls by default? the readme says so"],
  [80, 97, "#honk", "alice", "yes, tls is on unless you set \"tls\": false"],
  [71, 12, "#rust", "theo", "fighting the borrow checker again, lifetimes everywhere"],
  [65, 200, "#bun", "meg", "bun's fetch takes a tls option for a custom CA"],
  [58, 44, "#honk", "carol", "my bouncer uses a self-signed tls cert, how do I trust it?"],
  [58, 46, "#honk", "alice", "tlsFingerprint in the server entry, honk prints the value for you"],
  [52, 310, "alice", "alice", "are you coming to the meetup? we're doing a tls deep dive"],
  [47, 80, "#rust", "alice", "borrowed values that outlive the borrow are the classic one"],
  [39, 150, "#rust", "bob", "the borrow checker is happy now, I cloned the Arc"],
  [33, 20, "#honk", "theo", "client certificates work too, SASL EXTERNAL over tls"],
  [33, 25, "#honk", "alice", "Libera wants a cert fingerprint added with NickServ CERT ADD"],
  [26, 400, "#bun", "alice", "rustls vs openssl, the tls handshake is the same speed for me"],
  [19, 65, "#rust", "meg", "borrowing mutably twice in one scope, the compiler said no"],
  [12, 130, "#honk", "bob", "connected through tor, tls inside the onion still works"],
  [12, 133, "#honk", "alice", "the onion address needs no tls, but it doesn't hurt"],
  [6, 210, "#rust", "alice", "the borrow checker was right, as usual"],
  [3, 90, "alice", "alice", "sent you the tls notes from the meetup"],
  [1, 15, "#honk", "carol", "0.3.0 is out with docs and search"],
];

// Ordinary talk between them, so a search has lines to pass over.
const TALK = [
  "morning all", "anyone tried the new release?", "lunch, back in 30", "that's a good point",
  "can you paste the error?", "works on my machine", "I'll open an issue", "nice, thanks!",
  "which version are you on?", "brb", "the build is green again", "ha, same here",
  "let me check the logs", "it was a typo in the config", "sounds good to me", "good night",
];
const NICKS = ["alice", "bob", "carol", "meg", "theo"];
const CHANNELS = ["#honk", "#rust", "#bun"];

// A small fixed random, so every recording has the same log.
let seed = 7;
const rand = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return (seed >>> 16) % n;
};
const seeds: Seed[] = [...LINES];
for (let day = 88; day >= 0; day--) {
  for (let i = 0; i < 6; i++) {
    seeds.push([day, rand(600), CHANNELS[rand(3)]!, NICKS[rand(5)]!, TALK[rand(TALK.length)]!]);
  }
}

const startOfToday = new Date(now).setHours(0, 0, 0, 0);
seeds
  .map(([ago, minutes, name, nick, text]) => ({ time: startOfToday - ago * DAY + (9 * 60 + minutes) * 60_000, name, nick, text }))
  .filter((l) => l.time < now)
  .sort((a, b) => a.time - b.time)
  .forEach(({ time, name, nick, text }) => {
    const buffer: LogBuffer = { name, kind: name.startsWith("#") ? "channel" : "dm" };
    log.add(serverId, buffer, { kind: "message", nick, text, time, timeFromServer: true });
  });
log.flush();
log.close();
console.log(`seed-log: ${seeds.length} lines in ${path}`);
