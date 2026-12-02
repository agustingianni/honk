/**
 * DCC offers, and the files and chats you accept. honk only receives: sending is #385.
 *
 * With DCC off (the default, docs/adr/0007), an offer only shows a line:
 *
 *   :bob!b@h PRIVMSG goose :\x01DCC SEND notes.txt 1572395042 5000 1200\x01
 *     -> "bob offered the file notes.txt (1.2 KB) over DCC. DCC is off: accepting
 *         would show bob your IP address. To allow it, set "dcc": { "enabled": true }
 *         in your config."
 *
 * With "dcc": { "enabled": true }, the offer waits for you, and nothing connects and
 * nothing is written until you accept that one offer:
 *
 *   -> "bob (b@93.184.216.34) offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting connects to bob,
 *       who then sees your IP address. Type /dcc accept 1 to save it in
 *       ~/Downloads/honk, or /dcc decline 1."
 *   /dcc accept 1           -> connects, writes ~/Downloads/honk/notes.txt
 *   /dcc accept 1 todo.txt  -> the same, as todo.txt
 *
 * The rules, each against one way a stranger could misuse an offer:
 * - An offer to a private, loopback, reserved or multicast address, or to a port below
 *   1024, is refused (address.ts), so an offer can't make honk reach a machine only
 *   you can reach. "allowLan": true allows private and loopback addresses.
 * - An offer with no size, or with more than "maxSizeMB", is refused, and a transfer
 *   stops at the offered size (transfer.ts), so an offer can't fill your disk.
 * - The file name is cleaned and the file created new in the download folder only
 *   (fileName.ts). On macOS it is marked as downloaded, so Gatekeeper checks an app
 *   in it before it runs (quarantine.ts).
 * - At most OFFER_BURST offers show per server in OFFER_WINDOW_MS, at most MAX_PENDING
 *   wait, and each waits OFFER_TTL_MS at most, so a flood can't fill the screen.
 * - Every name in a line here passes through withoutControls.
 * - The manager never passes an offer from someone you ignore for "ctcp" (ignore.ts).
 */

import { renameSync, rmSync } from "node:fs";
import { BlockList, isIP } from "node:net";
import { homedir } from "node:os";
import { basename } from "node:path";
import { systemClock, type Clock } from "../../clock.ts";
import { withoutControls } from "../../safeText.ts";
import type { DccSettings } from "../../types.ts";
import { parseSource } from "../protocol/message.ts";
import { refusal } from "./address.ts";
import { DccChat } from "./chat.ts";
import { type Download, downloadFolder, openDownload, safeFileName } from "./fileName.ts";
import { formatSize, parseDccOffer, type DccOffer } from "./offer.ts";
import { quarantine } from "./quarantine.ts";
import { DEFAULT_DCC } from "./settings.ts";
import { DEFAULT_TIMEOUTS, FileReceive, type DccTimeouts } from "./transfer.ts";

/** How many offers show per server in OFFER_WINDOW_MS. More are dropped without a line. */
export const OFFER_BURST = 3;
export const OFFER_WINDOW_MS = 30_000;
/** How many offers wait for an answer at once. A new one drops the oldest. */
const MAX_PENDING = 10;
/** How long an offer waits for /dcc accept. */
export const OFFER_TTL_MS = 10 * 60_000;
/** How many files (SEND) and DCC chats (CHAT) honk runs at once. */
const MAX_RUNNING = { SEND: 3, CHAT: 5 } as const;
/** The longest file name a line shows, in characters. */
const SHOWN_NAME = 80;

/** Says that DCC is off, and which key turns it on. */
const DCC_OFF = 'DCC is off. To allow it, set "dcc": { "enabled": true } in your config.';

/** A line that /dcc shows. */
export interface Reply {
  text: string;
  kind: "system" | "error";
}

const say = (text: string, kind: Reply["kind"] = "system"): Reply[] => [{ text, kind }];

/** What Dcc needs from the manager. */
export interface DccHost {
  /** Shows honk's own text about DCC, where command replies go on that server. */
  show(serverId: string, text: string, kind: "system" | "error"): void;
  /** Opens the DCC chat Buffer for `nick` ("=bob"), puts it on screen, and gives its key. */
  openChat(serverId: string, nick: string): string;
  /** A Chat line from the peer in a DCC chat Buffer. */
  chatLine(serverId: string, buffer: string, from: string, text: string, action: boolean): void;
  /** honk's own text in a DCC chat Buffer. */
  chatNote(serverId: string, buffer: string, text: string): void;
}

interface Waiting {
  id: number;
  serverId: string;
  from: string;
  /** " (e@93.184.216.34)": who sent it, as the server says, for the lines. "" when unknown. */
  mask: string;
  offer: DccOffer;
  at: number;
}

/** An accepted offer: a file on its way, or an open chat. The Map key is its offer's id. */
type Running =
  | { kind: "SEND"; serverId: string; from: string; name: string; receive: FileReceive }
  | { kind: "CHAT"; serverId: string; from: string; buffer: string; chat: DccChat };

/** A path with the home folder as "~", as lines show it. */
function shownPath(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/**
 * The user and host of a source such as "eve!e@93.184.216.34", as a line shows them
 * after the nick. The server sets the host, so it tells you who sent an offer when
 * anyone can take a nick:
 *
 *   senderMask("eve!e@93.184.216.34") -> " (e@93.184.216.34)"
 *   senderMask("eve!~eve@user/eve")   -> " (~eve@user/eve)"
 *   senderMask("eve")                 -> ""
 */
function senderMask(source: string | undefined): string {
  const { user, host } = parseSource(source ?? "");
  if (!host) return "";
  return ` (${user ? `${shown(user)}@` : ""}${shown(host)})`;
}

/**
 * True when the sender's host is an IP address other than `address`, the one the offer
 * names. Not a refusal: NAT, a bouncer, or IPv6 next to IPv4 make that normal. A cloak
 * such as user/eve is no address, so it is never a mismatch.
 *
 *   otherHost("eve!e@203.0.113.50", "93.184.216.34") -> true
 *   otherHost("eve!e@::ffff:93.184.216.34", "93.184.216.34") -> false
 */
function otherHost(source: string | undefined, address: string): boolean {
  const host = parseSource(source ?? "").host ?? "";
  const family = isIP(host);
  if (family === 0) return false;
  const same = new BlockList();
  same.addAddress(host, family === 6 ? "ipv6" : "ipv4");
  return !same.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

/** Text from an offer, as a line may show it: no control characters, and not too long. */
function shown(text: string): string {
  const clean = withoutControls(text).replace(/[\t\n]/g, " ");
  return clean.length > SHOWN_NAME ? `${clean.slice(0, SHOWN_NAME - 3)}...` : clean;
}

export class Dcc {
  private nextId = 1;
  private readonly waiting: Waiting[] = [];
  private readonly running = new Map<number, Running>();
  /** When each server last showed an offer (clock ms), newest last. */
  private readonly recentOffers = new Map<string, number[]>();

  constructor(
    private readonly host: DccHost,
    private readonly settings: DccSettings = DEFAULT_DCC,
    private readonly timeouts: DccTimeouts = DEFAULT_TIMEOUTS,
    private readonly clock: Clock = systemClock,
  ) {}

  /**
   * A live CTCP DCC from `from` to you alone, with its text after "DCC ". `source` is
   * the whole "nick!user@host", for the lines. The manager never passes one from a
   * History batch or a playback: those are old, and never acceptable.
   */
  offer(serverId: string, from: string, text: string, source?: string): void {
    const parsed = parseDccOffer(text);
    // RESUME and ACCEPT answer an offer of yours, and honk sends none: nothing to show.
    if (!parsed.ok && parsed.type !== "SEND" && parsed.type !== "CHAT") return;
    if (!this.mayShow(serverId)) return;
    const nick = shown(from);
    if (!this.settings.enabled) {
      const type = parsed.ok ? parsed.offer.type : parsed.type;
      const what = parsed.ok && type === "SEND" ? `${describe(parsed.offer)} over DCC` : type === "CHAT" ? "a DCC chat" : "a file over DCC";
      return this.host.show(
        serverId,
        `${nick} offered ${what}. DCC is off: accepting would show ${nick} your IP address. To allow it, set "dcc": { "enabled": true } in your config.`,
        "system",
      );
    }
    if (!parsed.ok) {
      return this.host.show(serverId, `honk ignored a DCC offer from ${nick}: ${parsed.reason}.`, "system");
    }
    const offer = parsed.offer;
    const why = this.refusal(offer);
    if (why) return this.host.show(serverId, `honk refused ${describe(offer, false)} from ${nick}: ${why}.`, "system");
    this.prune();
    if (this.waiting.length >= MAX_PENDING) this.waiting.shift();
    const id = this.nextId++;
    const mask = senderMask(source);
    this.waiting.push({ id, serverId, from, mask, offer, at: this.clock.now() });
    const accept =
      offer.type === "SEND"
        ? `Type /dcc accept ${id} to save it in ${shownPath(this.settings.downloads)}, or /dcc decline ${id}.`
        : `Type /dcc accept ${id} to chat, or /dcc decline ${id}.`;
    this.host.show(
      serverId,
      `${nick}${mask} offers ${describe(offer)} from ${offer.address}${otherHost(source, offer.address) ? `, not ${nick}'s host` : ""}. Accepting connects to ${nick}, who then sees your IP address. ${accept}`,
      "system",
    );
  }

  /**
   * /dcc and its subcommands, typed on `serverId`. They see only that server's offers
   * and connections, so a number never picks one from another network. The lines to
   * show:
   *
   *   /dcc                    -> the offers and connections
   *   /dcc accept 1 [name]    -> accept offer 1, saved as `name` if given
   *   /dcc decline 1          -> forget offer 1: nothing is sent
   *   /dcc close 2            -> stop transfer or chat 2, or decline offer 2
   */
  command(serverId: string, words: readonly string[]): Reply[] {
    const [sub = "", idText = "", ...nameWords] = words;
    if (sub === "") return this.list(serverId).map((text) => ({ text, kind: "system" as const }));
    const action = sub.toLowerCase();
    if (!["accept", "decline", "close"].includes(action)) {
      return say(`/dcc ${shown(sub)} is not a DCC command. Usage: /dcc [accept|decline|close] [number] [name]`, "error");
    }
    if (!this.settings.enabled) return say(DCC_OFF, "error");
    const id = /^\d+$/.test(idText) ? Number(idText) : NaN;
    if (Number.isNaN(id)) return say(`Usage: /dcc ${action} <number>. Type /dcc to see the numbers.`, "error");
    this.prune();
    if (action === "accept") return this.accept(serverId, id, nameWords.join(" "));
    const i = this.waitingIndex(serverId, id);
    if (i !== -1) {
      this.waiting.splice(i, 1);
      return say(`Declined DCC offer ${id}. honk sent nothing to the sender.`);
    }
    const run = this.running.get(id);
    if (action === "close" && run?.serverId === serverId) {
      if (run.kind === "SEND") run.receive.cancel("you closed it");
      else run.chat.close();
      return [];
    }
    return say(`There is no DCC offer${action === "close" ? " or connection" : ""} ${id} on this server. Type /dcc to see them.`, "error");
  }

  /** The DCC chat in Buffer `buffer` (its key) of `serverId`, if one is or was open there. */
  chatIn(serverId: string, buffer: string): DccChat | undefined {
    for (const r of this.running.values()) {
      if (r.kind === "CHAT" && r.serverId === serverId && r.buffer === buffer) return r.chat;
    }
    return undefined;
  }

  /** Stops every offer, transfer and chat of a server, as when it closes. Undefined: all. */
  closeServer(serverId?: string): void {
    for (let i = this.waiting.length - 1; i >= 0; i--) {
      if (serverId === undefined || this.waiting[i]!.serverId === serverId) this.waiting.splice(i, 1);
    }
    for (const r of [...this.running.values()]) {
      if (serverId !== undefined && r.serverId !== serverId) continue;
      if (r.kind === "SEND") r.receive.cancel("honk closed the server");
      else r.chat.close("honk closed the server");
    }
  }

  /** The lines /dcc shows on a server. */
  list(serverId: string): string[] {
    this.prune();
    if (!this.settings.enabled) return [DCC_OFF];
    const lines: string[] = [];
    for (const w of this.waiting) {
      if (w.serverId !== serverId) continue;
      lines.push(`${w.id}: ${shown(w.from)}${w.mask} offers ${describe(w.offer)}. /dcc accept ${w.id} or /dcc decline ${w.id}`);
    }
    for (const [id, r] of this.running) {
      if (r.serverId !== serverId) continue;
      lines.push(
        r.kind === "SEND"
          ? `${id}: receiving ${r.name} from ${shown(r.from)}, ${percent(r.receive.bytes, r.receive.size)} of ${formatSize(r.receive.size)}. /dcc close ${id} stops it`
          : `${id}: chat with ${shown(r.from)} in ${r.buffer}. /dcc close ${id} ends it`,
      );
    }
    return lines.length > 0 ? lines : ["No DCC offers or transfers on this server."];
  }

  /** Why honk refuses an offer with DCC on, or undefined. */
  private refusal(offer: DccOffer): string | undefined {
    const why = refusal(offer.address, offer.port, this.settings.allowLan);
    if (why) return why;
    if (offer.type === "CHAT") return undefined;
    if (offer.size === undefined) return "the offer gives no size, so honk can't limit it";
    const max = this.settings.maxSizeMB * 1024 * 1024;
    if (offer.size > max) {
      return `it is ${formatSize(offer.size)}, more than the ${this.settings.maxSizeMB} MB that "maxSizeMB" in "dcc" allows`;
    }
    return undefined;
  }

  /** Accepts offer `id`. It waits on, so you can try again, if the file or chat can't start. */
  private accept(serverId: string, id: number, rename: string): Reply[] {
    const i = this.waitingIndex(serverId, id);
    if (i === -1) return say(`There is no DCC offer ${id} on this server. Type /dcc to see the offers.`, "error");
    const w = this.waiting[i]!;
    const type = w.offer.type;
    const max = MAX_RUNNING[type];
    if ([...this.running.values()].filter((r) => r.kind === type).length >= max) {
      const what = type === "SEND" ? `${max} files` : `${max} DCC chats`;
      return say(`honk takes at most ${what} at once. Wait for one to end, or stop one with /dcc close.`, "error");
    }
    const started = w.offer.type === "SEND" ? this.receive(w, w.offer, rename) : this.chat(w, w.offer);
    if (started.ok) this.waiting.splice(i, 1);
    return started.lines;
  }

  /** Where offer `id` of `serverId` is in `waiting`, or -1. */
  private waitingIndex(serverId: string, id: number): number {
    return this.waiting.findIndex((w) => w.id === id && w.serverId === serverId);
  }

  /** Starts receiving the file of an offer. Not ok when the file can't be created. */
  private receive(w: Waiting, offer: Extract<DccOffer, { type: "SEND" }>, rename: string): Started {
    const nick = shown(w.from);
    const size = offer.size!;
    let file: Download;
    try {
      file = openDownload(downloadFolder(this.settings.downloads), safeFileName(rename || offer.file));
    } catch (err) {
      return { ok: false, lines: say(`Can't save the file from ${nick}: ${shown((err as Error).message)}.`, "error") };
    }
    const name = shown(basename(file.path));
    // Marked before any byte comes, so a .part that a crash leaves is marked too. The
    // rename at the end waits for it: a rename keeps the mark, but xattr on a .part
    // that is gone already would fail.
    const marked = quarantine(file.part);
    let shownQuarter = 0;
    const receive = new FileReceive({
      address: offer.address,
      port: offer.port,
      size,
      fd: file.fd,
      path: file.part,
      timeouts: this.timeouts,
      progress: (bytes) => {
        // A line at each quarter of a file of 1 MB or more. /dcc shows the rest.
        const quarter = Math.floor((bytes / size) * 4);
        if (size < 1024 * 1024 || quarter <= shownQuarter || quarter >= 4) return;
        shownQuarter = quarter;
        this.host.show(w.serverId, `${name} from ${nick}: ${quarter * 25}% of ${formatSize(size)}`, "system");
      },
      done: (end) => {
        this.running.delete(w.id);
        if (!end.ok) {
          // FileReceive deleted the .part; the empty file that kept the name goes too.
          rmSync(file.path, { force: true });
          return this.host.show(
            w.serverId,
            `The file ${name} from ${nick} did not arrive: ${shown(end.reason)}. honk deleted the incomplete file.`,
            "error",
          );
        }
        void marked.then((why) => {
          try {
            renameSync(file.part, file.path);
          } catch (err) {
            try {
              rmSync(file.part, { force: true });
              rmSync(file.path, { force: true });
            } catch {
              // Something else is at the path now, such as a folder: leave it.
            }
            const reason = shown((err as NodeJS.ErrnoException).code ?? (err as Error).message);
            return this.host.show(w.serverId, `Can't save ${name} from ${nick}: ${reason}. honk deleted it.`, "error");
          }
          this.host.show(w.serverId, `Saved ${name} from ${nick} (${formatSize(size)}) in ${shownPath(file.path)}.`, "system");
          if (why) {
            this.host.show(
              w.serverId,
              `honk could not mark ${name} as downloaded from the internet (${shown(why)}), so macOS will not check it before you open it.`,
              "error",
            );
          }
        });
      },
    });
    this.running.set(w.id, { kind: "SEND", serverId: w.serverId, from: w.from, name, receive });
    return {
      ok: true,
      lines: say(
        `Receiving ${name} (${formatSize(size)}) from ${nick} at ${offer.address} port ${offer.port}, into ${shownPath(file.path)}. /dcc close ${w.id} stops it.`,
      ),
    };
  }

  /** Opens the chat of an offer. Not ok when a chat with that nick is open already. */
  private chat(w: Waiting, offer: Extract<DccOffer, { type: "CHAT" }>): Started {
    const nick = shown(w.from);
    const buffer = this.host.openChat(w.serverId, w.from);
    if (this.chatIn(w.serverId, buffer)) {
      return { ok: false, lines: say(`A DCC chat with ${nick} is open already, in ${buffer}.`, "error") };
    }
    this.host.chatNote(w.serverId, buffer, `Connecting to ${nick} at ${offer.address} port ${offer.port}...`);
    const chat = new DccChat({
      address: offer.address,
      port: offer.port,
      timeouts: this.timeouts,
      clock: this.clock,
      open: () => this.host.chatNote(w.serverId, buffer, `Connected. What you type here goes straight to ${nick}, not through the server.`),
      line: (text, action) => this.host.chatLine(w.serverId, buffer, w.from, text, action),
      closed: (reason) => {
        this.running.delete(w.id);
        this.host.chatNote(w.serverId, buffer, `The DCC chat with ${nick} ended: ${shown(reason)}.`);
      },
    });
    this.running.set(w.id, { kind: "CHAT", serverId: w.serverId, from: w.from, buffer, chat });
    return { ok: true, lines: [] };
  }

  /** True if another offer may show on this server now, and counts it. */
  private mayShow(serverId: string): boolean {
    const now = this.clock.now();
    const recent = (this.recentOffers.get(serverId) ?? []).filter((t) => now - t < OFFER_WINDOW_MS);
    this.recentOffers.set(serverId, recent);
    if (recent.length >= OFFER_BURST) return false;
    recent.push(now);
    return true;
  }

  /** Forgets the offers older than OFFER_TTL_MS. */
  private prune(): void {
    const now = this.clock.now();
    while (this.waiting[0] && now - this.waiting[0].at >= OFFER_TTL_MS) this.waiting.shift();
  }
}

/** What accepting an offer gave: whether it started, and the lines to show. */
interface Started {
  ok: boolean;
  lines: Reply[];
}

/**
 * What an offer is, as a line says it. `size` adds the size of a file:
 *
 *   describe(SEND notes.txt 1200)        -> "the file notes.txt (1.2 KB)"
 *   describe(SEND notes.txt 1200, false) -> "the file notes.txt"
 *   describe(CHAT)                       -> "a DCC chat"
 */
function describe(offer: DccOffer, size = true): string {
  if (offer.type === "CHAT") return "a DCC chat";
  const name = `the file ${shown(safeFileName(offer.file))}`;
  return size && offer.size !== undefined ? `${name} (${formatSize(offer.size)})` : name;
}

/** "45%": how much of `size` bytes `bytes` is, rounded down. */
function percent(bytes: number, size: number): string {
  return `${size === 0 ? 100 : Math.floor((bytes / size) * 100)}%`;
}
