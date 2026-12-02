/**
 * The DCC offers in a CTCP, as other clients send them, and the text of one. A DCC
 * offer is a CTCP PRIVMSG to you (https://modern.ircdocs.horse/dcc):
 *
 *   \x01DCC SEND notes.txt 3232235777 5000 1200\x01
 *     -> { type: "SEND", file: "notes.txt", address: "192.168.1.1", port: 5000, size: 1200 }
 *   \x01DCC SEND "my notes.txt" 2001:db8::5 5000 1200\x01
 *     -> file "my notes.txt", address "2001:db8::5"
 *   \x01DCC CHAT chat 3232235777 5001\x01
 *     -> { type: "CHAT", address: "192.168.1.1", port: 5001 }
 *
 * The parse checks the form of each field and nothing else: whether honk may connect
 * to the address is address.ts, and the file name on disk is fileName.ts. The offer
 * comes from anyone, so every field is checked here before it is used: an address is
 * an IP address (never a host name, which would need a DNS lookup), and each number
 * is digits only and in its range. Sending files (send.ts) builds its offers with offerText.
 */

import { isIPv4, isIPv6 } from "node:net";
import { ipv4FromNumber } from "../../net/ip.ts";

/** A DCC offer whose fields all have the right form. */
export type DccOffer =
  | {
      readonly type: "SEND";
      /** The file name as the sender wrote it, without its quotes. Not safe as a path: see safeFileName. */
      readonly file: string;
      readonly address: string;
      /** 0 for passive (reverse) DCC, where the sender wants you to listen. */
      readonly port: number;
      /** In bytes. Undefined when the offer leaves it out. */
      readonly size?: number;
      /** The token of passive DCC, digits. */
      readonly token?: string;
    }
  | {
      readonly type: "CHAT";
      readonly address: string;
      readonly port: number;
      readonly token?: string;
    };

/** What parseDccOffer gives: the offer, or why the text is not one honk understands. */
export type ParsedOffer =
  | { readonly ok: true; readonly offer: DccOffer }
  | {
      readonly ok: false;
      /** The DCC type, such as "RESUME", uppercase. "" when the text has none. */
      readonly type: string;
      /** Why, as part of a sentence: "its port is not a number from 0 to 65535". */
      readonly reason: string;
    };

/** The longest file name honk reads from an offer, in characters. A longer one is refused. */
export const MAX_OFFER_NAME = 1024;

/** A size: at most 15 digits, so it stays below 2^53, the largest whole number a JS number holds. */
const SIZE = /^\d{1,15}$/;
/** A token of passive DCC: at most 20 digits. */
const TOKEN = /^\d{1,20}$/;

/**
 * The offer in the text of a CTCP DCC, which is everything after "DCC ". The file name
 * may be in double quotes, so it can hold spaces. There is no escape inside the
 * quotes, and a name with no closing quote is refused (WeeChat CVE-2017-8073 and
 * WSA-2026-5 were overflows in exactly this step).
 *
 *   parseDccOffer("SEND notes.txt 3232235777 5000 1200") -> ok, size 1200
 *   parseDccOffer("SEND notes.txt evil.example 5000")    -> not ok: the address is a name
 *   parseDccOffer("RESUME notes.txt 5000 100")            -> not ok, type "RESUME"
 */
export function parseDccOffer(text: string): ParsedOffer {
  const sp = text.indexOf(" ");
  const type = (sp === -1 ? text : text.slice(0, sp)).toUpperCase();
  const fail = (reason: string): ParsedOffer => ({ ok: false, type, reason });
  if (type !== "SEND" && type !== "CHAT") return fail(`honk does not support DCC ${type || "with no type"}`);
  let rest = sp === -1 ? "" : text.slice(sp + 1).trimStart();

  let arg: string;
  if (rest.startsWith('"')) {
    const close = rest.indexOf('"', 1);
    if (close === -1) return fail("its file name has no closing quote");
    arg = rest.slice(1, close);
    rest = rest.slice(close + 1);
    if (rest !== "" && !rest.startsWith(" ")) return fail("its file name has text after the closing quote");
  } else {
    const end = rest.indexOf(" ");
    arg = end === -1 ? rest : rest.slice(0, end);
    rest = end === -1 ? "" : rest.slice(end);
  }
  if (type === "SEND" && arg === "") return fail("it has no file name");
  if (arg.length > MAX_OFFER_NAME) return fail(`its file name is longer than ${MAX_OFFER_NAME} characters`);

  const fields = rest.split(" ").filter(Boolean);
  const [host = "", portText = "", third, fourth] = fields;
  const address = parseAddress(host);
  if (!address) return fail("its address is not an IP address");
  const port = /^\d{1,5}$/.test(portText) ? Number(portText) : NaN;
  if (!(port >= 0 && port <= 65535)) return fail("its port is not a number from 0 to 65535");

  if (type === "CHAT") {
    if (fields.length > 3) return fail("it has more fields than a DCC CHAT has");
    const token = third;
    if (token !== undefined && !TOKEN.test(token)) return fail("its token is not a number");
    return { ok: true, offer: { type, address, port, ...(token !== undefined ? { token } : {}) } };
  }
  if (fields.length > 4) return fail("it has more fields than a DCC SEND has");
  let size: number | undefined;
  if (third !== undefined) {
    if (!SIZE.test(third)) return fail("its size is not a whole number of bytes");
    size = Number(third);
  }
  if (fourth !== undefined && !TOKEN.test(fourth)) return fail("its token is not a number");
  return {
    ok: true,
    offer: {
      type,
      file: arg,
      address,
      port,
      ...(size !== undefined ? { size } : {}),
      ...(fourth !== undefined ? { token: fourth } : {}),
    },
  };
}

/**
 * The address in an offer, as text, or undefined when it is not an IP address. IPv4
 * comes as one number, the address in network byte order; IPv6 as usual:
 *
 *   parseAddress("3232235777")  -> "192.168.1.1"
 *   parseAddress("2001:db8::5") -> "2001:db8::5"
 *   parseAddress("4294967296")  -> undefined (more than 32 bits)
 *   parseAddress("example.org") -> undefined
 */
export function parseAddress(text: string): string | undefined {
  if (/^\d{1,10}$/.test(text)) {
    const n = Number(text);
    if (n > 0xffffffff) return undefined;
    return ipv4FromNumber(n);
  }
  // A dotted IPv4 address too: some clients send one.
  if (isIPv4(text)) return text;
  // No zone such as "fe80::1%eth0": the zone names an interface of the sender's machine.
  if (isIPv6(text) && !text.includes("%")) return text.toLowerCase();
  return undefined;
}

/**
 * The address as an offer writes it: IPv4 as one number, IPv6 as it is.
 *
 *   offerAddress("192.168.1.1") -> "3232235777"
 */
export function offerAddress(address: string): string {
  if (!isIPv4(address)) return address;
  return String(address.split(".").reduce((n, part) => n * 256 + Number(part), 0));
}

/**
 * The CTCP text of an offer, without the \x01 around it. A file name with a space is
 * put in quotes:
 *
 *   offerText({ type: "SEND", file: "my notes.txt", address: "192.168.1.1", port: 5000, size: 1200 })
 *     -> 'DCC SEND "my notes.txt" 3232235777 5000 1200'
 */
export function offerText(offer: DccOffer): string {
  const fields =
    offer.type === "SEND"
      ? [offer.file.includes(" ") ? `"${offer.file}"` : offer.file, offerAddress(offer.address), offer.port, offer.size ?? (offer.token !== undefined ? 0 : undefined)]
      : ["chat", offerAddress(offer.address), offer.port];
  return ["DCC", offer.type, ...fields, offer.token].filter((f) => f !== undefined).join(" ");
}

/**
 * The CTCP text that takes back an offer of `file`, sent in a NOTICE. The name has no
 * quotes, even with a space: irssi and mIRC send it so, and irssi matches it so. Like
 * offerText, give it only honk's own values (see the NAT helper note in send.ts).
 *
 *   rejectText("my notes.txt") -> "DCC REJECT SEND my notes.txt"
 */
export function rejectText(file: string): string {
  return `DCC REJECT SEND ${file}`;
}

/**
 * A size in bytes as people read it, in units of 1024:
 *
 *   formatSize(1200)       -> "1.2 KB"
 *   formatSize(999)        -> "999 bytes"
 *   formatSize(5_242_880)  -> "5.0 MB"
 */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1024;
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit++;
  }
  return `${n.toFixed(1)} ${units[unit]}`;
}
