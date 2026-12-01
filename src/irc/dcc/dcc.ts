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
 *   -> "bob offers notes.txt (1.2 KB) from 93.184.216.34. Accepting connects to bob,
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
 *   (fileName.ts).
 * - At most OFFER_BURST offers show per server in OFFER_WINDOW_MS, at most MAX_PENDING
 *   wait, and each waits OFFER_TTL_MS at most, so a flood can't fill the screen.
 * - Every name in a line here passes through withoutControls.
 */

import { homedir } from "node:os";
import { systemClock, type Clock } from "../../clock.ts";
import { withoutControls } from "../../safeText.ts";
import type { DccSettings } from "../../types.ts";
import { refusal } from "./address.ts";
import { DccChat } from "./chat.ts";
import { downloadFolder, openNewFile, safeFileName } from "./fileName.ts";
import { formatSize, parseDccOffer, type DccOffer } from "./offer.ts";
import { DEFAULT_TIMEOUTS, FileReceive, type DccTimeouts } from "./transfer.ts";

/** How many offers show per server in OFFER_WINDOW_MS. More are dropped without a line. */
export const OFFER_BURST = 3;
export const OFFER_WINDOW_MS = 30_000;
/** How many offers wait for an answer at once. A new one drops the oldest. */
export const MAX_PENDING = 10;
/** How long an offer waits for /dcc accept. */
export const OFFER_TTL_MS = 10 * 60_000;
/** How many files honk receives at once. */
export const MAX_FILES = 3;
/** How many DCC chats honk keeps open at once. */
export const MAX_CHATS = 5;
/** The longest file name a line shows, in characters. */
const SHOWN_NAME = 80;

/** The settings when the config has no "dcc". */
export const DEFAULT_DCC: DccSettings = {
  enabled: false,
  downloads: `${homedir()}/Downloads/honk`,
  maxSizeMB: 100,
  allowLan: false,
};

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
  offer: DccOffer;
  at: number;
}

type Running =
  | {
      id: number;
      kind: "file";
      serverId: string;
      from: string;
      name: string;
      path: string;
      size: number;
      receive: FileReceive;
    }
  | { id: number; kind: "chat"; serverId: string; from: string; buffer: string; chat: DccChat };

/** A path with the home folder as "~", as lines show it. */
function shownPath(path: string): string {
  const home = homedir();
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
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
    private readonly clock: Clock = systemClock,
    private readonly timeouts: DccTimeouts = DEFAULT_TIMEOUTS,
  ) {}

  /**
   * A live CTCP DCC from `from` to you alone, with its text after "DCC ". The manager
   * never passes one from a History batch or a playback: those are old, and never
   * acceptable.
   */
  offer(serverId: string, from: string, text: string): void {
    const parsed = parseDccOffer(text);
    // RESUME and ACCEPT answer an offer of yours, and honk sends none: nothing to show.
    if (!parsed.ok && parsed.type !== "SEND" && parsed.type !== "CHAT") return;
    if (!this.mayShow(serverId)) return;
    const nick = shown(from);
    if (!this.settings.enabled) {
      const type = parsed.ok ? parsed.offer.type : parsed.type;
      const what =
        parsed.ok && parsed.offer.type === "SEND"
          ? `the file ${this.describe(parsed.offer)} over DCC`
          : type === "CHAT"
            ? "a DCC chat"
            : "a file over DCC";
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
    if (why) {
      const what = offer.type === "SEND" ? `the file ${shown(safeFileName(offer.file))}` : "a DCC chat";
      return this.host.show(serverId, `honk refused ${what} from ${nick}: ${why}.`, "system");
    }
    this.prune();
    if (this.waiting.length >= MAX_PENDING) this.waiting.shift();
    const id = this.nextId++;
    this.waiting.push({ id, serverId, from, offer, at: this.clock.now() });
    const accept =
      offer.type === "SEND"
        ? `Type /dcc accept ${id} to save it in ${shownPath(this.settings.downloads)}, or /dcc decline ${id}.`
        : `Type /dcc accept ${id} to chat, or /dcc decline ${id}.`;
    const what = offer.type === "SEND" ? this.describe(offer) : "a DCC chat";
    this.host.show(
      serverId,
      `${nick} offers ${what} from ${offer.address}. Accepting connects to ${nick}, who then sees your IP address. ${accept}`,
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
  command(serverId: string, words: readonly string[]): { text: string; kind: "system" | "error" }[] {
    const [sub = "", idText = "", ...nameWords] = words;
    const say = (text: string, kind: "system" | "error" = "system") => [{ text, kind }];
    if (sub === "") return this.list(serverId).map((text) => ({ text, kind: "system" as const }));
    const action = sub.toLowerCase();
    if (!["accept", "decline", "close"].includes(action)) {
      return say(`/dcc ${shown(sub)} is not a DCC command. Usage: /dcc [accept|decline|close] [number] [name]`, "error");
    }
    if (!this.settings.enabled) {
      return say('DCC is off. To allow it, set "dcc": { "enabled": true } in your config.', "error");
    }
    const id = /^\d+$/.test(idText) ? Number(idText) : NaN;
    if (Number.isNaN(id)) return say(`Usage: /dcc ${action} <number>. Type /dcc to see the numbers.`, "error");
    this.prune();
    if (action === "accept") return this.accept(serverId, id, nameWords.join(" "));
    const i = this.waiting.findIndex((w) => w.id === id && w.serverId === serverId);
    if (i !== -1) {
      this.waiting.splice(i, 1);
      return say(`Declined DCC offer ${id}. honk sent nothing to the sender.`);
    }
    const run = this.running.get(id);
    if (action === "close" && run?.serverId === serverId) {
      if (run.kind === "file") run.receive.cancel("you closed it");
      else run.chat.close();
      return [];
    }
    return say(`There is no DCC offer${action === "close" ? " or connection" : ""} ${id} on this server. Type /dcc to see them.`, "error");
  }

  /** The DCC chat in Buffer `buffer` (its key) of `serverId`, if one is or was open there. */
  chatIn(serverId: string, buffer: string): DccChat | undefined {
    for (const r of this.running.values()) {
      if (r.kind === "chat" && r.serverId === serverId && r.buffer === buffer) return r.chat;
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
      if (r.kind === "file") r.receive.cancel("honk closed the server");
      else r.chat.close("honk closed the server");
    }
  }

  /** The lines /dcc shows on a server. */
  list(serverId: string): string[] {
    this.prune();
    if (!this.settings.enabled) return ['DCC is off. To allow it, set "dcc": { "enabled": true } in your config.'];
    const lines: string[] = [];
    for (const w of this.waiting) {
      if (w.serverId !== serverId) continue;
      const what = w.offer.type === "SEND" ? this.describe(w.offer) : "a chat";
      lines.push(`${w.id}: ${shown(w.from)} offers ${what}. /dcc accept ${w.id} or /dcc decline ${w.id}`);
    }
    for (const r of this.running.values()) {
      if (r.serverId !== serverId) continue;
      lines.push(
        r.kind === "file"
          ? `${r.id}: receiving ${shown(r.name)} from ${shown(r.from)}, ${percent(r.receive.bytes, r.size)} of ${formatSize(r.size)}. /dcc close ${r.id} stops it`
          : `${r.id}: chat with ${shown(r.from)} in ${r.buffer}. /dcc close ${r.id} ends it`,
      );
    }
    return lines.length > 0 ? lines : ["No DCC offers or transfers on this server."];
  }

  /** "notes.txt, 1.2 KB" for an offer of a file. */
  private describe(offer: Extract<DccOffer, { type: "SEND" }>): string {
    const name = shown(safeFileName(offer.file));
    return offer.size === undefined ? name : `${name} (${formatSize(offer.size)})`;
  }

  /** Why honk refuses an offer with DCC on, or undefined. */
  private refusal(offer: DccOffer): string | undefined {
    const why = refusal(offer.address, offer.port, this.settings.allowLan);
    if (why) {
      const lan = why.includes("private network") || why.includes("this computer");
      return lan ? `${why}. To allow those, set "allowLan": true in "dcc" in your config` : why;
    }
    if (offer.type === "CHAT") return undefined;
    if (offer.size === undefined) return "the offer gives no size, so honk can't limit it";
    const max = this.settings.maxSizeMB * 1024 * 1024;
    if (offer.size > max) {
      return `it is ${formatSize(offer.size)}, more than the ${this.settings.maxSizeMB} MB that "maxSizeMB" in "dcc" allows`;
    }
    return undefined;
  }

  /** Accepts offer `id`. It waits on, so you can try again, if the file or chat can't start. */
  private accept(serverId: string, id: number, rename: string): { text: string; kind: "system" | "error" }[] {
    const i = this.waiting.findIndex((w) => w.id === id && w.serverId === serverId);
    if (i === -1) return [{ text: `There is no DCC offer ${id} on this server. Type /dcc to see the offers.`, kind: "error" }];
    const w = this.waiting[i]!;
    const kind = w.offer.type === "SEND" ? "file" : "chat";
    const count = [...this.running.values()].filter((r) => r.kind === kind).length;
    if (count >= (kind === "file" ? MAX_FILES : MAX_CHATS)) {
      const what = kind === "file" ? `${MAX_FILES} files` : `${MAX_CHATS} DCC chats`;
      return [{ text: `honk takes at most ${what} at once. Wait for one to end, or stop one with /dcc close.`, kind: "error" }];
    }
    const lines = w.offer.type === "SEND" ? this.receive(w, w.offer, rename) : this.chat(w, w.offer);
    if (this.running.has(id)) this.waiting.splice(this.waiting.indexOf(w), 1);
    return lines;
  }

  private receive(w: Waiting, offer: Extract<DccOffer, { type: "SEND" }>, rename: string): { text: string; kind: "system" | "error" }[] {
    const nick = shown(w.from);
    const size = offer.size!;
    let file: { fd: number; path: string };
    try {
      file = openNewFile(downloadFolder(this.settings.downloads), safeFileName(rename || offer.file));
    } catch (err) {
      return [{ text: `Can't save the file from ${nick}: ${shown((err as Error).message)}.`, kind: "error" as const }];
    }
    const name = shown(file.path.split("/").at(-1)!);
    let shownQuarter = 0;
    const receive = new FileReceive({
      address: offer.address,
      port: offer.port,
      size,
      ...file,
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
        if (end.ok) {
          this.host.show(w.serverId, `Saved ${name} from ${nick} (${formatSize(size)}) in ${shownPath(file.path)}.`, "system");
        } else {
          this.host.show(
            w.serverId,
            `The file ${name} from ${nick} did not arrive: ${shown(end.reason)}. honk deleted the incomplete file.`,
            "error",
          );
        }
      },
    });
    this.running.set(w.id, { id: w.id, kind: "file", serverId: w.serverId, from: w.from, name, path: file.path, size, receive });
    return [
      {
        text: `Receiving ${name} (${formatSize(size)}) from ${nick} at ${offer.address} port ${offer.port}, into ${shownPath(file.path)}. /dcc close ${w.id} stops it.`,
        kind: "system" as const,
      },
    ];
  }

  private chat(w: Waiting, offer: Extract<DccOffer, { type: "CHAT" }>): { text: string; kind: "system" | "error" }[] {
    const nick = shown(w.from);
    const buffer = this.host.openChat(w.serverId, w.from);
    if (this.chatIn(w.serverId, buffer)) {
      return [{ text: `A DCC chat with ${nick} is open already, in ${buffer}.`, kind: "error" as const }];
    }
    this.host.chatNote(w.serverId, buffer, `Connecting to ${nick} at ${offer.address} port ${offer.port}...`);
    const chat = new DccChat({
      address: offer.address,
      port: offer.port,
      timeouts: this.timeouts,
      open: () => this.host.chatNote(w.serverId, buffer, `Connected. What you type here goes straight to ${nick}, not through the server.`),
      line: (text, action) => this.host.chatLine(w.serverId, buffer, w.from, text, action),
      closed: (reason) => {
        this.running.delete(w.id);
        this.host.chatNote(w.serverId, buffer, `The DCC chat with ${nick} ended: ${shown(reason)}.`);
      },
    });
    this.running.set(w.id, { id: w.id, kind: "chat", serverId: w.serverId, from: w.from, buffer, chat });
    return [];
  }

  /** True if another offer may show on this server now, and counts it. */
  private mayShow(serverId: string): boolean {
    const now = this.clock.now();
    const recent = (this.recentOffers.get(serverId) ?? []).filter((t) => now - t < OFFER_WINDOW_MS);
    if (recent.length >= OFFER_BURST) {
      this.recentOffers.set(serverId, recent);
      return false;
    }
    recent.push(now);
    this.recentOffers.set(serverId, recent);
    return true;
  }

  /** Forgets the offers older than OFFER_TTL_MS. */
  private prune(): void {
    const now = this.clock.now();
    while (this.waiting[0] && now - this.waiting[0].at >= OFFER_TTL_MS) this.waiting.shift();
  }
}

/** "45%": how much of `size` bytes `bytes` is, rounded down. */
function percent(bytes: number, size: number): string {
  return `${size === 0 ? 100 : Math.floor((bytes / size) * 100)}%`;
}
