/**
 * Which addresses a DCC offer may make honk connect to. An offer names any address,
 * and honk connects to it when you accept, so a stranger could use honk to reach a
 * machine that only you can reach: your router's admin page, a database on this
 * computer, a printer. So honk sorts each address into a scope:
 *
 *   addressScope("203.0.113.9")  -> "blocked"  (documentation range)
 *   addressScope("8.8.8.8")      -> "public"
 *   addressScope("192.168.1.1")  -> "lan"
 *   addressScope("127.0.0.1")    -> "loopback"
 *   addressScope("224.0.0.1")    -> "blocked"  (multicast)
 *
 * A public address is allowed. A LAN or loopback address only with
 * "dcc": { "allowLan": true }. A blocked one never: it is multicast, broadcast,
 * reserved, or a tunnel (6to4, Teredo, NAT64) that can hide any IPv4 address.
 */

import { BlockList, isIPv4 } from "node:net";
import { isPrivateAddress } from "../protocol/session.ts";

export type AddressScope = "public" | "lan" | "loopback" | "blocked";

/** A BlockList of IPv4 and IPv6 subnets, written "10.0.0.0/8" or "fc00::/7". */
function blockList(subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const s of subnets) {
    const [net = "", bits = ""] = s.split("/");
    list.addSubnet(net, Number(bits), net.includes(":") ? "ipv6" : "ipv4");
  }
  return list;
}

/** Loopback, told apart from the rest of isPrivateAddress for the line's wording. */
const LOOPBACK = blockList(["127.0.0.0/8", "::1/128"]);

/** IANA special-purpose ranges that are not LAN or loopback, and every multicast range. */
const BLOCKED = blockList([
  "0.0.0.0/8",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  "::/128",
  "64:ff9b::/96",
  "64:ff9b:1::/48",
  "100::/64",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
  "5f00::/16",
  "fec0::/10",
  "ff00::/8",
]);

/** IPv6 global unicast: anything outside it, and not loopback or LAN, is blocked. */
const GLOBAL_V6 = blockList(["2000::/3"]);

/**
 * The scope of an IP address, as parseAddress gives it. An IPv4 address written as
 * IPv6 ("::ffff:127.0.0.1") has the scope of the IPv4 address.
 */
export function addressScope(address: string): AddressScope {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  const ip = mapped ?? address;
  const family = isIPv4(ip) ? "ipv4" : "ipv6";
  if (LOOPBACK.check(ip, family)) return "loopback";
  // The same list that decides where a password may go in plain text (session.ts).
  if (isPrivateAddress(ip)) return "lan";
  if (BLOCKED.check(ip, family)) return "blocked";
  if (family === "ipv6" && !GLOBAL_V6.check(ip, family)) return "blocked";
  return "public";
}

/**
 * Why honk does not connect to `address`:`port` for an offer, or undefined when it may.
 * Ports below 1024 belong to system services (SSH, a web admin page, SMTP), never to
 * a DCC sender. Port 0 is passive DCC, where you would listen instead: honk does not
 * do that yet (#385).
 *
 *   refusal("8.8.8.8", 5000, false)     -> undefined
 *   refusal("192.168.1.1", 5000, false) -> "192.168.1.1 is an address on a private network. To allow ..."
 *   refusal("8.8.8.8", 22, false)       -> "port 22 is below 1024"
 */
export function refusal(address: string, port: number, allowLan: boolean): string | undefined {
  const scope = addressScope(address);
  if (scope === "blocked") return `${address} is a reserved, multicast or tunnel address`;
  const lanHint = 'To allow those, set "allowLan": true in "dcc" in your config';
  if (scope === "lan" && !allowLan) return `${address} is an address on a private network. ${lanHint}`;
  if (scope === "loopback" && !allowLan) return `${address} is this computer. ${lanHint}`;
  if (port === 0) return "it asks for passive DCC, which honk does not support yet";
  if (port < 1024) return `port ${port} is below 1024`;
  return undefined;
}
