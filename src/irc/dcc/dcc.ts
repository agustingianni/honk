/**
 * DCC offers, the files and chats you accept, and the files you send (/dcc send).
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
 *
 * Sending, with "dcc": { "enabled": true } too:
 *
 *   /dcc send bob ~/notes.txt
 *     -> "Offering notes.txt (1.2 KB) to bob from 203.0.113.5 port 5000. The offer shows bob
 *         your IP address. honk waits 5 minutes for bob to connect. /dcc close 3 cancels it."
 *
 * The rules for sending (send.ts has the offer and the connection):
 * - Only a regular file you may read is offered, and the offer is built from honk's own
 *   values alone: never text a stranger sent.
 * - honk listens on one port of "ports", accepts only the first connection, and stops
 *   listening after it, or after 5 minutes.
 * - The answer to a passive offer makes honk connect only when it is live, comes from
 *   the nick honk offered to on the same server, carries the token honk made, and names
 *   an address that refusal() allows, as for a received offer.
 */

import { randomInt } from "node:crypto";
import { BlockList, isIP } from "node:net";
import { basename } from "node:path";
import { systemClock, type Clock } from "../../clock.ts";
import { withoutControls } from "../../safeText.ts";
import { shownPath } from "../../shownPath.ts";
import type { DccSettings } from "../../types.ts";
import { parseSource } from "../protocol/message.ts";
import { refusal } from "./address.ts";
import { DccChat } from "./chat.ts";
import { type Download, downloadFolder, openDownload, safeFileName } from "./fileName.ts";
import { formatSize, offerText, parseDccOffer, rejectText, type DccOffer } from "./offer.ts";
import { FileSend, listenOnPort, openToSend, sendRoute, type LocalFile } from "./send.ts";
import { DEFAULT_DCC } from "./settings.ts";
import { DEFAULT_TIMEOUTS, FileReceive, type DccTimeouts, type TransferEnd, waitText } from "./transfer.ts";

/** How many offers show per server in OFFER_WINDOW_MS. More are dropped without a line. */
export const OFFER_BURST = 3;
export const OFFER_WINDOW_MS = 30_000;
/** How many offers wait for an answer at once. A new one drops the oldest. */
const MAX_PENDING = 10;
/** How long an offer waits for /dcc accept. */
export const OFFER_TTL_MS = 10 * 60_000;
/** How many files (SEND) and DCC chats (CHAT) honk runs at once. */
const MAX_RUNNING = { SEND: 3, CHAT: 5 } as const;
/** How many files you send at once, offers that wait included. */
const MAX_SENDING = 3;
/** The longest file name a line shows, in characters. */
const SHOWN_NAME = 80;

/** Which key turns DCC on. */
const ENABLE_HINT = 'To allow it, set "dcc": { "enabled": true } in your config.';
/** Says that DCC is off, and which key turns it on. */
const DCC_OFF = `DCC is off. ${ENABLE_HINT}`;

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
  /** Sends PRIVMSG `nick` :\x01`text`\x01. False when the server is not connected. */
  sendCtcp(serverId: string, nick: string, text: string): boolean;
  /** Sends NOTICE `nick` :\x01`text`\x01, a CTCP reply. False when the server is not connected. */
  sendCtcpReply(serverId: string, nick: string, text: string): boolean;
  /** honk's own address on the connection to the server, or undefined. See Link.local. */
  localAddress(serverId: string): string | undefined;
  /** The host of `nick`, as the server showed it, or undefined when honk does not know it. */
  hostOf(serverId: string, nick: string): string | undefined;
  /** True when `a` and `b` are the same nick by the server's casemapping. */
  sameNick(serverId: string, a: string, b: string): boolean;
}

interface Waiting {
  id: number;
  serverId: string;
  /** The nick. */
  from: string;
  /** "eve!e@93.184.216.34", as the server says, or just the nick when it gave no more. */
  source: string;
  offer: DccOffer;
  at: number;
}

/** An accepted offer: a file on its way, or an open chat. The Map key is its offer's id. */
type Running =
  | { kind: "SEND"; serverId: string; from: string; name: string; receive: FileReceive }
  | { kind: "CHAT"; serverId: string; from: string; buffer: string; chat: DccChat }
  | Sending;

/** A file you send. `token` is set while a passive offer waits for its answer. */
interface Sending {
  kind: "OUT";
  serverId: string;
  /** The nick you send it to. */
  to: string;
  /** The name as lines show it: cut when long. */
  name: string;
  /** The name in the offer, whole: a DCC REJECT names it. */
  offered: string;
  passive: boolean;
  send: FileSend;
  token?: string;
  /** True once the offer went out, so a REJECT may take it back. */
  offerSent?: boolean;
}

/**
 * The user and host of a source such as "eve!e@93.184.216.34" (from parseSource), as
 * a line shows them after the nick. The server sets the host, so it tells you who sent
 * an offer when anyone can take a nick:
 *
 *   senderMask("e", "93.184.216.34")   -> " (e@93.184.216.34)"
 *   senderMask("~eve", "user/eve")     -> " (~eve@user/eve)"
 *   senderMask(undefined, undefined)   -> ""
 */
function senderMask(user: string | undefined, host: string | undefined): string {
  if (!host) return "";
  return ` (${user ? `${shown(user)}@` : ""}${shown(host)})`;
}

/**
 * True when the sender's host is an IP address other than `address`, the one the offer
 * names. Not a refusal: NAT, a bouncer, or IPv6 next to IPv4 make that normal. A cloak
 * such as user/eve is no address, so it is never a mismatch.
 *
 *   otherHost("203.0.113.50", "93.184.216.34")        -> true
 *   otherHost("::ffff:93.184.216.34", "93.184.216.34") -> false
 */
function otherHost(host: string, address: string): boolean {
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

  /** DCC is on: "dcc": { "enabled": true } in the config. */
  get enabled(): boolean {
    return this.settings.enabled;
  }

  constructor(
    private readonly host: DccHost,
    private readonly settings: DccSettings = DEFAULT_DCC,
    private readonly timeouts: DccTimeouts = DEFAULT_TIMEOUTS,
    private readonly clock: Clock = systemClock,
  ) {}

  /**
   * A live CTCP DCC to you alone, with its text after "DCC ". `source` is who sent it:
   * "nick!user@host", or just the nick. The manager never passes one from a History
   * batch or a playback: those are old, and never acceptable.
   */
  offer(serverId: string, source: string, text: string): void {
    const parsed = parseDccOffer(text);
    const { name: from, user, host } = parseSource(source);
    // The answer to a passive offer of yours. Only one with your token gets here, so
    // it is not counted against the offers a server may show.
    if (parsed.ok && parsed.offer.type === "SEND" && parsed.offer.token !== undefined && parsed.offer.port !== 0) {
      const sending = this.waitingAnswer(serverId, from, parsed.offer.token);
      if (sending) return this.answered(sending, parsed.offer);
    }
    // RESUME and ACCEPT ask to resume a file of yours, which honk does not do: nothing to show.
    if (!parsed.ok && parsed.type !== "SEND" && parsed.type !== "CHAT") return;
    if (!this.mayShow(serverId)) return;
    const nick = shown(from);
    if (!this.settings.enabled) {
      const type = parsed.ok ? parsed.offer.type : parsed.type;
      const what = parsed.ok && type === "SEND" ? `${describe(parsed.offer)} over DCC` : type === "CHAT" ? "a DCC chat" : "a file over DCC";
      return this.host.show(
        serverId,
        `${nick} offered ${what}. DCC is off: accepting would show ${nick} your IP address. ${ENABLE_HINT}`,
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
    this.waiting.push({ id, serverId, from, source, offer, at: this.clock.now() });
    const accept =
      offer.type === "SEND"
        ? `Type /dcc accept ${id} to save it in ${shownPath(this.settings.downloads)}, or /dcc decline ${id}.`
        : `Type /dcc accept ${id} to chat, or /dcc decline ${id}.`;
    this.host.show(
      serverId,
      `${nick}${senderMask(user, host)} offers ${describe(offer)} from ${offer.address}${host && otherHost(host, offer.address) ? `, not ${nick}'s host` : ""}. Accepting connects to ${nick}, who then sees your IP address. ${accept}`,
      "system",
    );
  }

  /**
   * /dcc and its subcommands, typed on `serverId`. They see only that server's offers
   * and connections, so a number never picks one from another network. The lines to
   * show:
   *
   *   /dcc                    -> the offers and connections
   *   /dcc send bob ~/a.txt   -> offer the file ~/a.txt to bob ("~/my  notes.txt" in quotes too)
   *   /dcc accept 1 [name]    -> accept offer 1, saved as `name` if given
   *   /dcc decline 1          -> forget offer 1: nothing is sent
   *   /dcc close 2            -> stop transfer or chat 2, or decline offer 2
   */
  command(serverId: string, words: readonly string[], text = words.join(" ")): Reply[] {
    const [sub = "", idText = "", ...nameWords] = words;
    if (sub === "") return this.list(serverId).map((text) => ({ text, kind: "system" as const }));
    const action = sub.toLowerCase();
    if (!["accept", "decline", "close", "send"].includes(action)) {
      return say(`/dcc ${shown(sub)} is not a DCC command. Usage: /dcc [send|accept|decline|close] [number] [name]`, "error");
    }
    if (!this.settings.enabled) return say(DCC_OFF, "error");
    // The path as you typed it, with its spaces: everything after the nick, without one pair of quotes.
    if (action === "send") return this.send(serverId, idText, (/^\S+\s+\S+\s+(.*)$/s.exec(text)?.[1] ?? "").replace(/^"(.*)"$/s, "$1"));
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
      // Tell the receiver, whose client still shows the offer, or listens for honk after
      // a passive answer. Once connected, the closed connection tells it. As irssi does,
      // not when the offer times out.
      if (run.kind === "OUT" && run.offerSent && !run.send.started) this.host.sendCtcpReply(serverId, run.to, rejectText(run.offered));
      stop(run, "you closed it");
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
      stop(r, "honk closed the server");
    }
  }

  /** The lines /dcc shows on a server. */
  list(serverId: string): string[] {
    this.prune();
    if (!this.settings.enabled) return [DCC_OFF];
    const lines: string[] = [];
    for (const w of this.waiting) {
      if (w.serverId !== serverId) continue;
      const { user, host } = parseSource(w.source);
      lines.push(`${w.id}: ${shown(w.from)}${senderMask(user, host)} offers ${describe(w.offer)}. /dcc accept ${w.id} or /dcc decline ${w.id}`);
    }
    for (const [id, r] of this.running) {
      if (r.serverId !== serverId) continue;
      if (r.kind === "OUT") {
        const to = shown(r.to);
        const { send } = r;
        lines.push(
          send.started
            ? `${id}: sending ${r.name} to ${to}, ${percent(send.bytes, send.size)} of ${sizeAndSpeed(send.size, send.rate)}. /dcc close ${id} stops it`
            : r.passive && r.token === undefined
              ? `${id}: connecting to ${to} to send ${r.name} (${formatSize(send.size)}). /dcc close ${id} cancels it`
              : `${id}: offering ${r.name} (${formatSize(send.size)}) to ${to}, waiting for ${r.passive ? `${to}'s answer` : `${to} to connect`}. /dcc close ${id} cancels it`,
        );
        continue;
      }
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
    const offer = w.offer;
    const type = offer.type;
    const max = MAX_RUNNING[type];
    if ([...this.running.values()].filter((r) => r.kind === type).length >= max) {
      const what = type === "SEND" ? `${max} files` : `${max} DCC chats`;
      return say(`honk takes at most ${what} at once. Wait for one to end, or stop one with /dcc close.`, "error");
    }
    const started = type === "SEND" ? this.receive(w, offer, rename) : this.chat(w, offer);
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
    const show = (text: string, kind: Reply["kind"] = "system") => this.host.show(w.serverId, text, kind);
    let file: Download;
    try {
      file = openDownload(downloadFolder(this.settings.downloads), safeFileName(rename || offer.file));
    } catch (err) {
      return { ok: false, lines: say(`Can't save the file from ${nick}: ${shown((err as Error).message)}.`, "error") };
    }
    const name = shown(basename(file.path));
    const quarters = quarterLines(size);
    const receive = new FileReceive({
      address: offer.address,
      port: offer.port,
      size,
      fd: file.fd,
      discard: file.discard,
      timeouts: this.timeouts,
      progress: (bytes) => quarters(bytes, (percent) => show(`${name} from ${nick}: ${percent}% of ${formatSize(size)}`)),
      done: async (end) => {
        this.running.delete(w.id);
        if (!end.ok) {
          return show(`The file ${name} from ${nick} did not arrive: ${shown(end.reason)}. honk deleted the incomplete file.`, "error");
        }
        const { error, markError } = await file.complete();
        if (error) return show(`Can't save ${name} from ${nick}: ${shown(error)}. honk deleted it.`, "error");
        show(`Saved ${name} from ${nick} (${formatSize(size)}) in ${shownPath(file.path)}.`);
        if (markError) {
          show(
            `honk could not mark ${name} as downloaded from the internet (${shown(markError)}), so macOS will not check it before you open it.`,
            "error",
          );
        }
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

  /**
   * /dcc send `nick` `path`: checks the file, then offers it, active or passive (send.ts).
   * A file that can't be sent is refused before any offer goes out.
   */
  private send(serverId: string, nick: string, path: string): Reply[] {
    if (nick === "" || path === "") return say("Usage: /dcc send <nick> <file>", "error");
    if (!NICK.test(nick)) return say(`${shown(nick)} is not a nick. /dcc send sends a file to one person.`, "error");
    if ([...this.sendings()].length >= MAX_SENDING) {
      return say(`honk sends at most ${MAX_SENDING} files at once. Wait for one to end, or stop one with /dcc close.`, "error");
    }
    const route = sendRoute(this.settings, this.host.localAddress(serverId));
    // The path you typed, whole: shown() would cut a long one.
    const typed = withoutControls(path);
    if ("error" in route) return say(`Can't send ${typed}: ${route.error}.`, "error");
    let file: LocalFile;
    try {
      file = openToSend(path);
    } catch (err) {
      return say(`Can't send ${typed}: ${withoutControls((err as Error).message)}.`, "error");
    }
    const id = this.nextId++;
    const to = shown(nick);
    const name = shown(file.name);
    const show = (text: string, kind: Reply["kind"] = "system") => this.host.show(serverId, text, kind);
    const what = `${name} (${formatSize(file.size)})`;
    const wait = waitText(this.timeouts.offerMs);
    const send = this.fileSend({ serverId, id, nick, to, name, show }, file, route.passive);
    const sending: Sending = { kind: "OUT", serverId, to: nick, name, offered: file.name, passive: route.passive, send };
    this.running.set(id, sending);
    const offer = (address: string, port: number, token?: string) =>
      offerText({ type: "SEND", file: file.name, address, port, size: file.size, ...(token !== undefined ? { token } : {}) });

    if (route.passive) {
      sending.token = this.newToken();
      if (!this.host.sendCtcp(serverId, nick, offer(route.address, 0, sending.token))) {
        send.cancel("honk is not connected to the server");
        return [];
      }
      sending.offerSent = true;
      return say(
        `Offering ${what} to ${to} by passive DCC, since ${route.why}: ${to} listens, and honk connects to ${to}, who then sees your IP address. honk waits ${wait} for ${to}'s answer. /dcc close ${id} cancels it.`,
      );
    }
    listenOnPort(route.bind, this.settings.ports).then(
      ({ server, port }) => {
        send.listen(server);
        if (!this.running.has(id)) return;
        if (!this.host.sendCtcp(serverId, nick, offer(route.address, port))) return send.cancel("honk is not connected to the server");
        sending.offerSent = true;
        show(
          `Offering ${what} to ${to} from ${route.address} port ${port}. The offer shows ${to} your IP address. honk waits ${wait} for ${to} to connect. /dcc close ${id} cancels it.`,
        );
      },
      (err: Error) => send.cancel(shown(err.message)),
    );
    return [];
  }

  /** The FileSend of a file you send, with the lines it shows. `to` and `name` are as lines show them. */
  private fileSend(
    { serverId, id, nick, to, name, show }: { serverId: string; id: number; nick: string; to: string; name: string; show: (text: string, kind?: Reply["kind"]) => void },
    file: LocalFile,
    passive: boolean,
  ): FileSend {
    const size = file.size;
    const quarters = quarterLines(size);
    const send: FileSend = new FileSend({
      file,
      passive,
      timeouts: this.timeouts,
      now: () => this.clock.now(),
      connected: (peer) => {
        if (passive) return show(`Connected to ${to}: sending ${name}.`);
        // Not a refusal: behind NAT, a bouncer, or IPv6 next to IPv4 the address is
        // another, and a cloak is no address at all. The line lets you see it.
        const host = this.host.hostOf(serverId, nick);
        const other = host && otherHost(host, peer) ? `, not ${to}'s host ${shown(host)}` : "";
        show(`${to} connected from ${peer}${other}: sending ${name}.`);
      },
      progress: (bytes) => quarters(bytes, (percent) => show(`${name} to ${to}: ${percent}% of ${sizeAndSpeed(size, send.rate)}`)),
      done: (end: TransferEnd) => {
        this.running.delete(id);
        if (end.ok) return show(`Sent ${name} to ${to} (${sizeAndSpeed(size, send.rate)}).`);
        // Not shown(), which would cut it: the reason is honk's own text, with names cleaned.
        show(`${name} was not sent to ${to}: ${withoutControls(end.reason)}.`, "error");
      },
    });
    return send;
  }

  /** A token for a passive offer: digits, and not one a waiting offer has. */
  private newToken(): string {
    for (;;) {
      const token = String(randomInt(1, 2 ** 31 - 1));
      if (![...this.sendings()].some((r) => r.token === token)) return token;
    }
  }

  /** The passive offer of yours on `serverId` to `from` with `token`, still waiting for its answer. */
  private waitingAnswer(serverId: string, from: string, token: string): Sending | undefined {
    for (const r of this.sendings()) {
      if (r.serverId === serverId && r.token === token && this.host.sameNick(serverId, r.to, from)) return r;
    }
    return undefined;
  }

  /** The files you send, offers that wait included. */
  private *sendings(): Generator<Sending> {
    for (const r of this.running.values()) if (r.kind === "OUT") yield r;
  }

  /**
   * The answer to a passive offer: connect to the address in it, unless refusal()
   * refuses it, as it would refuse an offer. Either way the token is used up.
   */
  private answered(sending: Sending, answer: Extract<DccOffer, { type: "SEND" }>): void {
    sending.token = undefined;
    const why = refusal(answer.address, answer.port, this.settings.allowLan);
    if (why) return sending.send.cancel(`honk refused ${shown(sending.to)}'s answer: ${why}`);
    this.host.show(sending.serverId, `${shown(sending.to)} answered: connecting to ${answer.address} port ${answer.port}...`, "system");
    sending.send.connect(answer.address, answer.port);
  }

  /**
   * A CTCP DCC in a NOTICE to you: "DCC REJECT SEND notes.txt" says that `source`
   * declined a file of yours, so honk stops waiting for it. False for any other text,
   * which is then a CTCP reply like others.
   */
  reject(serverId: string, source: string, text: string): boolean {
    const m = /^REJECT SEND (.+)$/i.exec(text.trim());
    if (!m) return false;
    const name = m[1]!.replace(/^"(.*)"$/, "$1");
    const from = parseSource(source).name;
    for (const r of this.sendings()) {
      if (r.serverId === serverId && !r.send.started && r.offered === name && this.host.sameNick(serverId, r.to, from)) {
        r.send.cancel(`${shown(r.to)} declined it`);
        break;
      }
    }
    return true;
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

/** Stops a transfer or a chat. */
function stop(r: Running, reason: string): void {
  if (r.kind === "SEND") r.receive.cancel(reason);
  else if (r.kind === "OUT") r.send.cancel(reason);
  else r.chat.close(reason);
}

/**
 * The progress lines of a file of `size` bytes: one at each quarter of a file of 1 MB
 * or more (/dcc shows the rest). Call the result with the bytes so far; it calls
 * `line` with 25, 50 or 75 when a new quarter is reached.
 */
function quarterLines(size: number): (bytes: number, line: (percent: number) => void) => void {
  let shownQuarter = 0;
  return (bytes, line) => {
    const quarter = Math.floor((bytes / size) * 4);
    if (size < 1024 * 1024 || quarter <= shownQuarter || quarter >= 4) return;
    shownQuarter = quarter;
    line(quarter * 25);
  };
}

/** A speed in bytes per second, as people read it: "1.2 MB/s". */
function speed(bytesPerSecond: number): string {
  return `${formatSize(Math.round(bytesPerSecond))}/s`;
}

/** Below this many bytes a send shows no speed: its time is mostly the connect. */
const SPEED_MIN = 64 * 1024;

/**
 * The size of a file you send, and its speed when the file is big enough for the speed
 * to mean something:
 *
 *   sizeAndSpeed(300_000, 1_250_000) -> "293.0 KB, 1.2 MB/s"
 *   sizeAndSpeed(25, 227)            -> "25 bytes"
 */
function sizeAndSpeed(size: number, bytesPerSecond: number): string {
  return size < SPEED_MIN ? formatSize(size) : `${formatSize(size)}, ${speed(bytesPerSecond)}`;
}

/**
 * A nick /dcc send may send to: not a channel (#, &), not a DCC chat (=bob), and no
 * space, comma, wildcard or control character, which would make it a list or a mask.
 */
const NICK = /^[^#&=+!:,\s\p{Cc}\p{Cf}*?@][^,\s\p{Cc}\p{Cf}*?!@]{0,63}$/u;

/** "45%": how much of `size` bytes `bytes` is, rounded down. */
function percent(bytes: number, size: number): string {
  return `${size === 0 ? 100 : Math.floor((bytes / size) * 100)}%`;
}
