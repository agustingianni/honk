/**
 * Runs the real honk in a pty against a FakeIrcd that sends hostile text in every field
 * honk shows, then reads the bytes honk wrote to the terminal. Remote text must never
 * reach the terminal as a control sequence: no OSC 52 clipboard write, no title change,
 * no screen reset, no device report that types into honk's input (SECURITY.md).
 *
 *   bun dev/terminalFuzz.ts            # 20 seeds, each protocol
 *   bun dev/terminalFuzz.ts 1234       # one seed, to reproduce a finding
 *
 * Every escape the fuzzer sends holds the marker "ZQX". honk's own output never has it,
 * so a marker inside an escape sequence is remote text that got through. Only the
 * notification and hyperlink sequences may carry remote text, and only without controls.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeIrcd } from "./fakeircd/server.ts";
import { until } from "./fakeircd/testing.ts";

export const MARKER = "ZQX";

export type Protocol = "osc9" | "osc777" | "osc99";

/** A seeded random source: the same seed sends the same lines. */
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

/** Pieces of hostile text. Each escape holds MARKER, so a leak can be told apart. */
const ESCAPES = [
  `\x1b]52;c;${MARKER}=\x07`, // clipboard write
  `\x1b]0;${MARKER}\x07`, // window title
  `\x1b]8;;http://${MARKER}.example/\x1b\\link\x1b]8;;\x1b\\`, // hyperlink
  `\x1b]9;${MARKER}\x07`, // notification
  `\x1b]777;notify;${MARKER};x\x07`,
  `\x1b]99;;${MARKER}\x1b\\`,
  `\x1bP${MARKER}\x1b\\`, // DCS
  `\x1b_${MARKER}\x1b\\`, // APC
  `\u009d52;c;${MARKER}\u009c`, // OSC as a C1 control
];

/**
 * CSI sequences: their params are digits, so they carry NUMBER as the marker. OpenTUI
 * never writes a number that big: the screen is 120 by 40.
 */
export const NUMBER = "7777";
const CSI = [
  `\x1b[${NUMBER}n`, // a device report: the terminal types its answer into honk
  `\x1b[${NUMBER};${NUMBER}H`,
  `\x1b[?${NUMBER}h`,
  `\x1b[${NUMBER}J`,
  `\x1b[${NUMBER}t`,
  `\x1b[${NUMBER}m`,
  `\u009b${NUMBER}n`, // CSI as a C1 control
];

/** Escapes with no room for a marker: each would act on its own. */
const BARE = ["\x1bc", "\x1bZ", "\x1b7", "\x1b8", "\x1b#8", "\x1b=", "\x1bN", "\x1b(0"];

const OTHER = [
  "\x02", "\x03" + "4,5", "\x0f", "\x16", "\x1d", "\x1e", "\x11", "\x04ff0000",
  "\x07", "\x08", "\x0b", "\x0c", "\x0e", "\x0f", "\x7f", "\u0085", "\u0080",
  "‮", "⁦", "​", "﻿", "́".repeat(12), "漢字", "👍🏽", "�",
  "a".repeat(300), " ", "  ", ":", ";", ",", "goose",
];

function hostile(rand: () => number, opts: { word?: boolean } = {}): string {
  const n = 1 + Math.floor(rand() * 6);
  let s = MARKER;
  for (let i = 0; i < n; i++) {
    const pick = rand();
    const pool = pick < 0.3 ? ESCAPES : pick < 0.45 ? CSI : pick < 0.6 ? BARE : OTHER;
    s += pool[Math.floor(rand() * pool.length)]!;
    s += "w" + Math.floor(rand() * 1000);
  }
  // A word: what goes in a nick, a channel or a middle param, with no space or comma.
  return opts.word ? s.replace(/[ ,\x00]/g, "_") : s;
}

/** One line from the server that shows `text` somewhere. */
function events(rand: () => number): string[] {
  const text = hostile(rand);
  const word = hostile(rand, { word: true });
  const nick = `n${Math.floor(rand() * 1e6)}${word.slice(0, 40)}`;
  const chan = `#${word}`;
  const src = `:${nick}!u@h`;
  const all = [
    `${src} PRIVMSG #fz :${text} goose ${text} https://example.com/${word}`,
    `${src} PRIVMSG goose :${text}`,
    `${src} NOTICE goose :${text}`,
    `${src} PRIVMSG #fz :\x01ACTION ${text}\x01`,
    `:goose!u@h JOIN ${chan}`,
    `${src} JOIN #fz`,
    `${src} PART #fz :${text}`,
    `${src} JOIN #fz`,
    `${src} QUIT :${text}`,
    `${src} JOIN #fz`,
    `${src} KICK #fz ${nick} :${text}`,
    `${src} TOPIC #fz :${text}`,
    `:srv 332 goose #fz :${text}`,
    `:srv 005 goose NETWORK=${word} :are supported`,
    `:srv 375 goose :- motd`,
    `:srv 372 goose :- ${text}`,
    `:srv 376 goose :End`,
    `${src} INVITE goose ${chan}`,
    `:srv 401 goose ${word} :${text}`,
    `:srv FAIL JOIN BAD_CHANNEL ${chan} :${text}`,
    `:srv NOTICE goose :${text}`,
    `:srv 301 goose ${nick} :${text}`,
    `${src} MODE #fz +k ${word}`,
    `${src} NICK ${nick}x`,
    `:srv 311 goose ${nick} u h * :${text}`,
    `:srv 318 goose ${nick} :End`,
  ];
  return [all[Math.floor(rand() * all.length)]!];
}

export interface Leak {
  what: string;
  sequence: string;
}

/**
 * The escape sequences and the plain text in `out`, as a terminal reads them: CSI to its
 * final byte, OSC to BEL or ST, DCS, SOS, PM and APC to ST, other escapes one byte.
 */
export function scan(out: string): { sequences: string[]; text: string } {
  const sequences: string[] = [];
  let text = "";
  for (let i = 0; i < out.length; ) {
    if (out[i] !== "\x1b") {
      text += out[i++];
      continue;
    }
    const start = i;
    const kind = out[i + 1] ?? "";
    i += 2;
    if (kind === "[") {
      while (i < out.length && !/[\x40-\x7e]/.test(out[i]!)) i++;
      i++;
    } else if (kind === "]" || "PX^_".includes(kind)) {
      while (i < out.length && out[i] !== "\x07" && !(out[i] === "\x1b" && out[i + 1] === "\\")) i++;
      i += out[i] === "\x07" ? 1 : 2;
    } else {
      while (i < out.length && /[\x20-\x2f]/.test(out[i - 1]!) && i - start < 4) i++;
    }
    sequences.push(out.slice(start, i));
  }
  return { sequences, text };
}

/** OSC sequences that carry remote text by design: notifications and hyperlinks. */
const CARRIES_TEXT = /^\x1b\](?:8|9|99|777);/;

/**
 * honk's own sequences: what OpenTUI writes to draw, to ask the terminal what it can do
 * (1337, 7501, 66, the colors 10 to 19), and to restore it (0, 22, 112). Not 52: honk
 * writes the clipboard only when you copy.
 */
function isOwn(seq: string): boolean {
  if (seq.startsWith("\x1b[")) return !seq.includes(NUMBER);
  if (seq.startsWith("\x1b]")) return /^\x1b\](?:0|4|8|9|1[0-9]|22|66|99|112|777|1337|7501)[;\x07\x1b]/.test(seq);
  // ST, an XTGETTCAP query (DCS +q), and the kitty graphics query (APC G).
  return seq === "\x1b\\" || seq.startsWith("\x1bP+q") || seq.startsWith("\x1b_G");
}

/** What in `out` is remote text that reached the terminal as control. */
export function leaks(out: string): Leak[] {
  const found: Leak[] = [];
  const { sequences, text } = scan(out);
  for (const seq of sequences) {
    const carries = CARRIES_TEXT.test(seq);
    const body = seq.slice(2, seq.endsWith("\x1b\\") ? -2 : seq.endsWith("\x07") ? -1 : undefined);
    if (seq.includes(MARKER) && !carries) found.push({ what: "remote text inside an escape sequence", sequence: seq });
    else if (seq.startsWith("\x1b[") && seq.includes(NUMBER)) found.push({ what: "a remote CSI sequence", sequence: seq });
    else if (carries && /[\x00-\x1f\x7f\u0080-\u009f]/.test(body)) found.push({ what: "a control inside a notification or link", sequence: seq });
    else if (!isOwn(seq)) found.push({ what: "an escape honk never writes", sequence: seq });
  }
  for (const m of text.matchAll(/[\x00-\x07\x0b-\x0c\x0e-\x1f\x7f\u0080-\u009f]/g)) {
    found.push({ what: "a control character in the text", sequence: text.slice(Math.max(0, m.index - 20), m.index + 20) });
  }
  return found;
}

export interface FuzzResult {
  leaks: Leak[];
  /** How often MARKER showed as text: 0 means nothing was drawn, and the run proves nothing. */
  shown: number;
  notifications: number;
  output: string;
}

const HONK = join(import.meta.dir, "..", "src", "index.tsx");

/** One honk run: `rounds` hostile lines, then a walk through every buffer and the omnibox. */
export async function fuzzOnce(seed: number, protocol: Protocol, rounds = 120): Promise<FuzzResult> {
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
  const chunks: Uint8Array[] = [];
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    XDG_STATE_HOME: join(home, "state"),
    XDG_CONFIG_HOME: join(home, "config"),
    TERM: "xterm-256color",
    LANG: "en_US.UTF-8",
  };
  const proc = Bun.spawn(["bun", HONK, "--config", config], {
    env,
    terminal: { cols: 120, rows: 40, data: (_t, d) => void chunks.push(d) },
  });
  const key = (s: string) => proc.terminal!.write(s);
  try {
    await until(() => irc.channelList()["#fz"]?.some((n) => n.replace(/^[@+]/, "") === "goose") ?? false, 10_000);
    await Bun.sleep(300);
    key("\x1b[O"); // the window loses focus: mentions notify
    for (let r = 0; r < rounds; r++) {
      for (const line of events(rand)) irc.sendBytes(Buffer.from(`${line}\r\n`, "utf8"));
      // Some lines as raw bytes 0x80-0x9f: not UTF-8, so honk reads them as windows-1252.
      if (rand() < 0.1) irc.sendBytes(Buffer.from([...Buffer.from(":x!u@h PRIVMSG #fz :ZQX"), 0x9b, 0x9d, 0x81, 0x8d, 0x0d, 0x0a]));
      if (r % 8 === 0) await Bun.sleep(40);
    }
    await Bun.sleep(300);
    // Every buffer on screen once, so its lines and its title are drawn.
    for (let i = 0; i < 40; i++) {
      key("\x1b[1;3B");
      await Bun.sleep(25);
    }
    key("\x0b"); // the omnibox lists buffers and nicks
    await Bun.sleep(150);
    key(MARKER);
    await Bun.sleep(150);
    key("\x1b");
    await Bun.sleep(150);
  } finally {
    proc.kill();
    await proc.exited;
    await irc.stop();
    rmSync(home, { recursive: true, force: true });
  }
  const output = new TextDecoder().decode(Buffer.concat(chunks));
  const { sequences, text } = scan(output);
  return {
    leaks: leaks(output),
    shown: text.split(MARKER).length - 1,
    notifications: sequences.filter((s) => /^\x1b\](?:9|99|777);/.test(s)).length,
    output,
  };
}

/**
 * honk started `rounds` times with hostile words on its command line, as a link handler
 * would pass a link: what it prints before the TUI (an unknown command, a bad link or
 * config) must not reach the terminal as control either.
 */
export async function fuzzArgs(seed: number, rounds = 30): Promise<FuzzResult> {
  const rand = random(seed);
  const home = mkdtempSync(join(tmpdir(), "honk-fuzz-"));
  const missing = join(home, "missing", "config.json");
  // argv can't hold NUL.
  const word = () => hostile(rand, { word: true }).replaceAll("\0", "");
  const forms = [
    () => [`irc://${word()}`],
    () => [`ircs://h:${word()}/`],
    () => [`irc://[${word()}]/#a`],
    () => [`irc://h/${word()}?${word()}`],
    () => ["--server", word()],
    () => ["--config", join(home, word())],
    () => [word()],
    () => ["--config", missing, "--port", word(), `irc://h/`],
  ];
  const chunks: Uint8Array[] = [];
  const env = { PATH: process.env.PATH ?? "", HOME: home, TERM: "xterm-256color", LANG: "en_US.UTF-8" };
  try {
    for (let r = 0; r < rounds; r++) {
      const args = forms[Math.floor(rand() * forms.length)]!();
      const proc = Bun.spawn(["bun", HONK, "--config", missing, ...args], {
        env,
        terminal: { cols: 120, rows: 40, data: (_t, d) => void chunks.push(d) },
      });
      // A good link starts the TUI: stop it after a moment.
      const timer = setTimeout(() => proc.kill(), 1500);
      await proc.exited;
      clearTimeout(timer);
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const output = new TextDecoder().decode(Buffer.concat(chunks));
  return { leaks: leaks(output), shown: scan(output).text.split(MARKER).length - 1, notifications: 0, output };
}

if (import.meta.main) {
  const given = process.argv[2];
  const seeds = given ? [Number(given)] : Array.from({ length: 20 }, (_, i) => i + 1);
  let bad = 0;
  for (const seed of seeds) {
    for (const protocol of ["osc9", "osc777", "osc99"] as const) {
      const r = await fuzzOnce(seed, protocol);
      const note = `seed ${seed} ${protocol}: ${r.leaks.length} leaks, marker shown ${r.shown}x, ${r.notifications} notifications`;
      console.log(note);
      for (const l of r.leaks.slice(0, 5)) console.log(`  ${l.what}: ${JSON.stringify(l.sequence)}`);
      if (r.leaks.length) bad++;
    }
    const a = await fuzzArgs(seed);
    console.log(`seed ${seed} argv: ${a.leaks.length} leaks, marker shown ${a.shown}x`);
    for (const l of a.leaks.slice(0, 5)) console.log(`  ${l.what}: ${JSON.stringify(l.sequence)}`);
    if (a.leaks.length) bad++;
  }
  process.exit(bad ? 1 : 0);
}
