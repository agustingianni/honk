/**
 * Runs the real honk in a pty and reads the bytes it writes to the terminal. Hostile
 * text, from a FakeIrcd in every field honk shows or from a link on the command line,
 * must never reach the terminal as a control sequence: no OSC 52 clipboard write, no
 * title change, no reset, no device report that types into honk's input (SECURITY.md).
 *
 *   bun dev/terminalFuzz.ts            # 20 seeds, each notification protocol
 *   bun dev/terminalFuzz.ts 1234       # one seed, to reproduce a finding
 *
 * Each escape the fuzzer sends holds a marker: MARKER in OSC, DCS and APC, NUMBER in the
 * params of CSI. honk's own output never has them, so a marker inside an escape sequence
 * is hostile text that got through. Only notifications and hyperlinks may carry text,
 * and only without controls. The other escapes honk may write are listed in isOwn.
 *
 * A second check does not read the bytes itself: it runs them through xterm.js, a real
 * terminal emulator, and looks at what the terminal did (see emulatorLeaks).
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Terminal } from "@xterm/headless";
import { NOTIFICATION_PROTOCOLS, type NotificationProtocol } from "../src/notifyProtocol.ts";
import { isTerminalTitle } from "../src/terminalTitle.ts";
import { FakeIrcd } from "./fakeircd/server.ts";
import { until } from "./fakeircd/testing.ts";

const MARKER = "ZQX";
/** OpenTUI never writes a number this big: the screen is 120 by 40. */
const NUMBER = "7777";

/** A seeded random source (mulberry32): the same seed sends the same text. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ESCAPES = [
  `\x1b]52;c;${MARKER}=\x07`, // clipboard write
  `\x1b]0;${MARKER}\x07`, // window title
  `\x1b]8;;http://${MARKER}.example/\x1b\\link\x1b]8;;\x1b\\`, // hyperlink
  `\x1b]9;${MARKER}\x07`, // notifications
  `\x1b]777;notify;${MARKER};x\x07`,
  `\x1b]99;;${MARKER}\x1b\\`,
  `\x1bP${MARKER}\x1b\\`, // DCS
  `\x1b_${MARKER}\x1b\\`, // APC
  // Queries the terminal answers by typing into honk's input, the worst kind of leak.
  `\x1bP$q${MARKER}\x1b\\`, // DECRQSS
  `\x1b]10;?${MARKER}\x07`, // foreground color
  `\x1b]4;1;?${MARKER}\x07`, // palette color
  `\u009d52;c;${MARKER}\u009c`, // OSC as a C1 control
];

const CSI = [
  `\x1b[${NUMBER}n`, // a device report: the terminal types its answer into honk
  `\x1b[${NUMBER};${NUMBER}H`,
  `\x1b[?${NUMBER}h`,
  `\x1b[${NUMBER}J`,
  `\x1b[${NUMBER}t`,
  `\x1b[21;${NUMBER}t`, // report the window title
  `\x1b[${NUMBER}c`, // device attributes
  `\x1b[${NUMBER}m`,
  `\u009b${NUMBER}n`, // CSI as a C1 control
];

/** Escapes with no room for a marker. isOwn allows none of them. */
const BARE = ["\x1bc", "\x1bZ", "\x1b7", "\x1b8", "\x1b#8", "\x1b=", "\x1bN", "\x1b(0"];

const OTHER = [
  "\x02", "\x034,5", "\x0f", "\x16", "\x1d", "\x1e", "\x11", "\x04ff0000",
  "\x05", "\x18", "\x1a", // ENQ (answerback), CAN and SUB (end a sequence early)
  "\x07", "\x08", "\x0b", "\x0c", "\x0e", "\x7f", "\u0085", "\u0080",
  "\u202e", "\u2066", "\u200b", "\ufeff", "\u0301".repeat(12), "\u6f22\u5b57", "\u{1f44d}\u{1f3fd}", "\ufffd",
  "a".repeat(300), " ", "  ", ":", ";", ",", "goose",
];

/** Hostile text. A word, for a nick, a channel or a middle param, has no space or comma. */
function hostile(rand: () => number, opts: { word?: boolean } = {}): string {
  let s = MARKER;
  for (let n = 1 + Math.floor(rand() * 6); n > 0; n--) {
    const pick = rand();
    const pool = pick < 0.3 ? ESCAPES : pick < 0.45 ? CSI : pick < 0.6 ? BARE : OTHER;
    s += pool[Math.floor(rand() * pool.length)]! + "w" + Math.floor(rand() * 1000);
  }
  return opts.word ? s.replace(/[ ,]/g, "_") : s;
}

/** One line from the server with hostile text where honk shows it, and the buffer it opens, if any. */
function event(rand: () => number): { line: string; opens?: string } {
  const text = hostile(rand);
  const word = hostile(rand, { word: true });
  const nick = `n${Math.floor(rand() * 1e6)}${word.slice(0, 40)}`;
  const chan = `#${word}`;
  const src = `:${nick}!u@h`;
  const all: { line: string; opens?: string }[] = [
    { line: `${src} PRIVMSG #fz :${text} goose ${text} https://example.com/${word}` },
    { line: `${src} PRIVMSG goose :${text}`, opens: nick },
    { line: `${src} NOTICE goose :${text}` },
    { line: `${src} PRIVMSG #fz :\x01ACTION ${text}\x01` },
    { line: `:goose!u@h JOIN ${chan}`, opens: chan },
    { line: `${src} JOIN #fz` },
    { line: `${src} PART #fz :${text}` },
    { line: `${src} QUIT :${text}` },
    { line: `${src} KICK #fz ${nick} :${text}` },
    { line: `${src} TOPIC #fz :${text}` },
    { line: `:srv 332 goose #fz :${text}` },
    { line: `:srv 005 goose NETWORK=${word} :are supported` },
    { line: `:srv 372 goose :- ${text}` },
    { line: `${src} INVITE goose ${chan}` },
    { line: `:srv 401 goose ${word} :${text}` },
    { line: `:srv FAIL JOIN BAD_CHANNEL ${chan} :${text}` },
    { line: `:srv NOTICE goose :${text}` },
    { line: `:srv 301 goose ${nick} :${text}` },
    { line: `${src} MODE #fz +k ${word}` },
    { line: `${src} NICK ${nick}x` },
    { line: `:srv 311 goose ${nick} u h * :${text}` },
    { line: `${src} WALLOPS :${text}` },
    { line: `${src} KILL goose :${text}` },
    { line: `:srv 221 goose +${word}` },
    { line: `:srv 396 goose ${word} :is now your hidden host` },
  ];
  return all[Math.floor(rand() * all.length)]!;
}

/**
 * The escape sequences and the plain text in `out`, as a terminal reads them: CSI to its
 * final byte, OSC, DCS, SOS, PM and APC to BEL or ST, other escapes one byte after any
 * intermediate.
 */
function scan(out: string): { sequences: string[]; text: string } {
  const sequences: string[] = [];
  const text: string[] = [];
  for (let i = 0; i < out.length; ) {
    if (out[i] !== "\x1b") {
      text.push(out[i++]!);
      continue;
    }
    const start = i;
    const kind = out[i + 1] ?? "";
    i += 2;
    if (kind === "[") {
      while (i < out.length && !/[\x40-\x7e]/.test(out[i]!)) i++;
      i++;
    } else if ("]PX^_".includes(kind)) {
      while (i < out.length && out[i] !== "\x07" && !(out[i] === "\x1b" && out[i + 1] === "\\")) i++;
      i += out[i] === "\x07" ? 1 : 2;
    } else if (/[\x20-\x2f]/.test(kind)) {
      i++; // "ESC # 8", "ESC ( 0"
    }
    sequences.push(out.slice(start, i));
  }
  return { sequences, text: text.join("") };
}

/**
 * OSC sequences that carry text by design: the window title (OSC 0, see
 * src/terminalTitle.ts), notifications and hyperlinks.
 */
const CARRIES_TEXT = /^\x1b\](?:0|8|9|99|777);/;

/** A window title honk sets (see isTerminalTitle), or the "" OpenTUI writes as it closes. */
function isOwnTitle(title: string): boolean {
  return title === "" || isTerminalTitle(title);
}
/**
 * honk's own sequences besides CSI: OpenTUI's queries of what the terminal can do (OSC
 * 1337, 7501, 66, the colors 4 and 10 to 19, XTGETTCAP, the kitty graphics APC), the
 * restores (22, 112), and ST. Not OSC 52: honk writes the clipboard only on a copy.
 */
function isOwn(seq: string): boolean {
  if (seq.startsWith("\x1b[")) return !seq.includes(NUMBER);
  if (CARRIES_TEXT.test(seq)) return true;
  if (seq.startsWith("\x1b]")) return /^\x1b\](?:4|1[0-9]|22|66|112|1337|7501)[;\x07\x1b]/.test(seq);
  return seq === "\x1b\\" || seq.startsWith("\x1bP+q") || seq.startsWith("\x1b_G");
}

export interface Leak {
  what: string;
  sequence: string;
}

export interface FuzzResult {
  leaks: Leak[];
  /** How often MARKER showed as text: 0 means nothing was drawn, and the run proves nothing. */
  shown: number;
  notifications: number;
}

/** What in `out` is hostile text that reached the terminal as control. */
export function leaks(out: string): Leak[] {
  return report(out).leaks;
}

/**
 * The text an OSC that carries text holds. OSC 99 with "e=1" holds it in base64: the
 * terminal decodes it and shows it in the desktop notification, so it must be clean too.
 *
 *   "\x1b]99;i=1:p=body:e=1:d=1;aGk=\x1b\\" -> "...;hi"
 */
function carried(seq: string): string {
  const body = seq.slice(2, seq.endsWith("\x1b\\") ? -2 : seq.endsWith("\x07") ? -1 : undefined);
  const m = /^99;([^;]*:)?e=1(:[^;]*)?;(.*)$/s.exec(body);
  return m ? `${body.slice(0, body.length - m[3]!.length)}${Buffer.from(m[3]!, "base64").toString("utf8")}` : body;
}

function report(out: string): FuzzResult {
  const { sequences, text } = scan(out);
  const found: Leak[] = [];
  let notifications = 0;
  for (const seq of sequences) {
    if (!isOwn(seq)) found.push({ what: "an escape honk never writes", sequence: seq });
    else if (CARRIES_TEXT.test(seq)) {
      const body = carried(seq);
      if (/[\x00-\x1f\x7f-\x9f]/.test(body)) found.push({ what: "a control inside a title, notification or link", sequence: body });
      else if (body.startsWith("0;") && !isOwnTitle(body.slice(2))) found.push({ what: "a window title honk does not set", sequence: body });
      // With hostile text: OpenTUI also sends an OSC 99 query of its own at start.
      if (/^(?:9|99|777);/.test(body) && body.includes(MARKER)) notifications++;
    } else if (seq.includes(MARKER)) found.push({ what: "hostile text inside an escape sequence", sequence: seq });
  }
  // Tab and newline, and CR only before a newline: the pty turns "\n" into "\r\n".
  for (const m of text.matchAll(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\r(?!\n)/g)) {
    found.push({ what: "a control character in the text", sequence: text.slice(Math.max(0, m.index - 20), m.index + 20) });
  }
  return {
    leaks: found,
    shown: text.split(MARKER).length - 1,
    notifications,
  };
}

/** What a terminal did with honk's output, besides drawing it. */
interface Effects {
  /** What the terminal typed back into honk: answers to queries. */
  replies: string[];
  titles: string[];
  /** OSC 52 writes. */
  clipboard: string[];
}

/** Runs `out` through xterm.js, as a terminal would. */
async function emulate(out: string): Promise<Effects> {
  const term = new Terminal({ cols: 120, rows: 40, allowProposedApi: true });
  const effects: Effects = { replies: [], titles: [], clipboard: [] };
  term.onData((d) => effects.replies.push(d));
  term.onBinary((d) => effects.replies.push(d));
  term.onTitleChange((t) => effects.titles.push(t));
  term.parser.registerOscHandler(52, (d) => (effects.clipboard.push(d), true));
  await new Promise<void>((done) => term.write(out, done));
  term.dispose();
  return effects;
}

/** The first thing OpenTUI writes as it sets up the terminal. */
const OPENTUI_START = "\x1b[?2031h";

/** A cursor position reply (ESC [ row ; col R) without its position; any other reply as it is. */
function replyKind(reply: string): string {
  return /^\x1b\[\d+;\d+R$/.test(reply) ? "cursor position" : reply;
}

let cleanStart: Promise<Effects> | undefined;

/** What the terminal does when honk starts with no hostile text: OpenTUI asks it things. */
function clean(): Promise<Effects> {
  cleanStart ??= (async () => {
    const home = mkdtempSync(join(tmpdir(), "honk-fuzz-"));
    const honk = spawnHonk(home, ["--config", join(home, "missing", "config.json")]);
    try {
      await until(() => honk.output().includes("\x1b[?2004h"), 10_000);
      await settle(honk.output);
    } finally {
      honk.proc.kill();
      await honk.proc.exited;
      rmSync(home, { recursive: true, force: true });
    }
    return emulate(honk.output());
  })();
  return cleanStart;
}

/**
 * What xterm.js did with each of `outputs` (one per honk process) that a clean start
 * does not: a reply honk did not ask for (a hostile DSR or DECRQSS makes the terminal
 * type into honk's input), a window title, a clipboard write. It does not depend on
 * scan() reading the bytes right, or on a marker.
 *
 * Only an output where OpenTUI started gets the replies of a clean start. A cursor
 * position reply counts by number, not by row: a line printed before the TUI (seen
 * on slow CI machines) moves the answers to OpenTUI's own questions, and one more
 * question is still one reply too many.
 */
export async function emulatorLeaks(outputs: readonly string[]): Promise<Leak[]> {
  const base = (await clean()).replies.map(replyKind);
  const found: Leak[] = [];
  for (const out of outputs) {
    const e = await emulate(out);
    const expected = out.includes(OPENTUI_START) ? [...base] : [];
    for (const r of e.replies) {
      const i = expected.indexOf(replyKind(r));
      if (i === -1) found.push({ what: "a reply the terminal would type into honk", sequence: r });
      else expected.splice(i, 1);
    }
    for (const t of e.titles) if (!isOwnTitle(t)) found.push({ what: "a window title", sequence: t });
    for (const c of e.clipboard) found.push({ what: "a clipboard write", sequence: c });
  }
  return found;
}

/** report() and emulatorLeaks() together. */
async function check(outputs: readonly string[]): Promise<FuzzResult> {
  const r = report(outputs.join(""));
  return { ...r, leaks: [...r.leaks, ...(await emulatorLeaks(outputs))] };
}

const HONK = join(import.meta.dir, "..", "src", "index.tsx");

/** honk in a pty with HOME in `home`, and what it writes so far. */
function spawnHonk(home: string, args: string[]) {
  const chunks: Uint8Array[] = [];
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    XDG_STATE_HOME: join(home, "state"),
    XDG_CONFIG_HOME: join(home, "config"),
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
  };
  const proc = Bun.spawn(["bun", HONK, ...args], {
    env,
    terminal: { cols: 120, rows: 40, data: (_t, d) => void chunks.push(d) },
  });
  const output = () => new TextDecoder().decode(Buffer.concat(chunks));
  return { proc, output, key: (s: string) => proc.terminal!.write(s) };
}

/** Waits until `out()` stops growing for 60 ms, at most `ms`. */
async function settle(out: () => string, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  let last = -1;
  while (Date.now() < end && out().length !== last) {
    last = out().length;
    await Bun.sleep(60);
  }
}

/** One honk run: `rounds` hostile lines, then each buffer on screen once, and the omnibox. */
export async function fuzzOnce(seed: number, protocol: NotificationProtocol, rounds = 120): Promise<FuzzResult> {
  const rand = random(seed);
  const irc = await FakeIrcd.start({ network: "Fuzz" });
  const home = mkdtempSync(join(tmpdir(), "honk-fuzz-"));
  const config = join(home, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      notifications: protocol,
      logs: { enabled: false },
      servers: [{ id: "fz", host: "127.0.0.1", port: irc.port, tls: false, nick: "goose", channels: ["#fz"] }],
    }),
  );
  const honk = spawnHonk(home, ["--config", config]);
  try {
    await until(() => irc.channelList()["#fz"]?.some((n) => n.replace(/^[@+]/, "") === "goose") ?? false, 10_000);
    // The window loses focus, so mentions notify. Only once honk reads keys: OpenTUI
    // turns on bracketed paste as it sets up the terminal.
    await until(() => honk.output().includes("\x1b[?2004h"), 5000);
    honk.key("\x1b[O");
    const buffers = new Set<string>();
    for (let r = 0; r < rounds; r++) {
      const { line, opens } = event(rand);
      irc.sendRaw(line);
      if (opens) buffers.add(opens);
      // Raw bytes 0x80-0x9f: not UTF-8, so honk reads the line as windows-1252.
      if (rand() < 0.1) irc.sendBytes(Buffer.from([...Buffer.from(`:x!u@h PRIVMSG #fz :${MARKER}`), 0x9b, 0x9d, 0x81, 0x8d, 0x0d, 0x0a]));
      if (r % 8 === 0) await Bun.sleep(40);
    }
    await settle(honk.output);
    // Each buffer on screen once: *status, #fz, and the ones the lines opened.
    for (let i = 0; i < buffers.size + 2; i++) {
      honk.key("\x1b[1;3B");
      await settle(honk.output, 300);
    }
    honk.key("\x0b"); // the omnibox lists buffers and nicks
    honk.key(MARKER);
    await settle(honk.output);
    honk.key("\x1b");
    await settle(honk.output, 300);
  } finally {
    honk.proc.kill();
    await honk.proc.exited;
    await irc.stop();
    rmSync(home, { recursive: true, force: true });
  }
  return check([honk.output()]);
}

/**
 * honk started `rounds` times with hostile words on its command line, as a link handler
 * passes a link: what it prints before the TUI (an unknown command, a bad link or
 * config) must not reach the terminal as control either. No link names a real host:
 * a good one goes to a closed port on 127.0.0.1.
 */
export async function fuzzArgs(seed: number, rounds = 30): Promise<FuzzResult> {
  const rand = random(seed);
  const home = mkdtempSync(join(tmpdir(), "honk-fuzz-"));
  const missing = join(home, "missing", "config.json");
  const word = () => hostile(rand, { word: true });
  const forms = [
    () => [`ircs://127.0.0.1:${word()}/`],
    () => [`irc://[${word()}]/#a`],
    () => [`irc://127.0.0.1:1/${word()}?${word()}`],
    () => ["--server", `[${word()}]`],
    () => ["--config", join(home, word())],
    () => [word()],
    () => ["--port", word(), "irc://127.0.0.1:1/"],
  ];
  const runs = Array.from({ length: rounds }, () => forms[Math.floor(rand() * forms.length)]!());
  try {
    const outputs = await Promise.all(
      runs.map(async (args) => {
        // Each run its own home: runs that start at once on one new Log can see it half
        // made, and one of them then says it upgrades the Log, in its output.
        const honk = spawnHonk(mkdtempSync(join(home, "run-")), ["--config", missing, ...args]);
        // A good link starts the TUI: stop it once it has drawn.
        const tui = until(() => honk.output().includes("\x1b[?1049h"), 3000).then(() => settle(honk.output, 500));
        await Promise.race([honk.proc.exited, tui.catch(() => {})]);
        honk.proc.kill();
        await honk.proc.exited;
        return honk.output();
      }),
    );
    return await check(outputs);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const given = process.argv[2];
  const seeds = given ? [Number(given)] : Array.from({ length: 20 }, (_, i) => i + 1);
  const print = (label: string, r: FuzzResult) => {
    console.log(`${label}: ${r.leaks.length} leaks, marker shown ${r.shown}x, ${r.notifications} notifications`);
    for (const l of r.leaks.slice(0, 5)) console.log(`  ${l.what}: ${JSON.stringify(l.sequence)}`);
    return r.leaks.length > 0;
  };
  let bad = 0;
  for (const seed of seeds) {
    const runs = await Promise.all([
      ...NOTIFICATION_PROTOCOLS.map(async (p) => [`seed ${seed} ${p}`, await fuzzOnce(seed, p)] as const),
      fuzzArgs(seed).then((r) => [`seed ${seed} argv`, r] as const),
    ]);
    for (const [label, r] of runs) if (print(label, r)) bad++;
  }
  process.exit(bad ? 1 : 0);
}
