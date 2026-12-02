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
 *   addressScope("169.254.169.254") -> "linklocal"  (a cloud server's metadata service)
 *   addressScope("224.0.0.1")    -> "blocked"  (multicast)
 *
 * An address of this computer counts as loopback, and one in the subnet of this
 * computer's network interfaces counts as LAN, even when it is a global address. With
 * IPv6, most home networks give every device one, so the range alone can't tell:
 *
 *   en0 is 2a02:1:2:3::99/64:  addressScope("2a02:1:2:3::99") -> "loopback"  (this computer)
 *                              addressScope("2a02:1:2:3::5")  -> "lan"       (a printer next to it)
 *                              addressScope("2a02:1:2:4::5")  -> "public"
 *
 * Your router's public IPv4 address is not on any interface, so honk can't see that
 * it is yours. Only a service would know, and honk asks none.
 *
 * A public address is allowed. A LAN or loopback address only with
 * "dcc": { "allowLan": true }. A link-local or blocked one never. A link-local address
 * (169.254.0.0/16, fe80::/10) works only on the network a machine is plugged into, and
 * no DCC sender uses one, but 169.254.169.254 is where a cloud server hands out its
 * secret keys. A blocked one is multicast, broadcast, reserved, or a tunnel (6to4,
 * Teredo, NAT64) that can hide any IPv4 address.
 */

import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { isLocalAddress, type Interfaces } from "../protocol/session.ts";

export type AddressScope = "public" | "lan" | "loopback" | "linklocal" | "blocked";

/** A BlockList of IPv4 and IPv6 subnets, written "10.0.0.0/8" or "fc00::/7". */
function blockList(subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const s of subnets) {
    const [net = "", bits = ""] = s.split("/");
    list.addSubnet(net, Number(bits), net.includes(":") ? "ipv6" : "ipv4");
  }
  return list;
}

/** Loopback: this computer, told apart from the LAN for the line's wording. */
const LOOPBACK = blockList(["127.0.0.0/8", "::1/128"]);

/** Link-local: only on the network a machine is plugged into. */
const LINK_LOCAL = blockList(["169.254.0.0/16", "fe80::/10"]);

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
 * IPv6 ("::ffff:127.0.0.1") has the scope of the IPv4 address. `interfaces` are read
 * at each call, so a network you join later counts too.
 */
export function addressScope(address: string, interfaces: Interfaces = networkInterfaces()): AddressScope {
  // BlockList matches IPv4 rules against "::ffff:8.8.8.8" by itself, but GLOBAL_V6
  // would then call it blocked: it is outside 2000::/3.
  const ip = unmapped(address);
  const family = isIPv4(ip) ? "ipv4" : "ipv6";
  // Link-local first: isLocalAddress counts it as LAN, and this computer's own fe80::
  // address too, since without a zone such as %lo0, which an offer can't carry,
  // fe80::1 may be the router on en0 as well.
  if (LINK_LOCAL.check(ip, family)) return "linklocal";
  if (LOOPBACK.check(ip, family) || ownAddresses(interfaces).check(ip, family)) return "loopback";
  // The same rule that decides where a password may go in plain text (session.ts):
  // the private ranges, and the subnets of this computer's interfaces.
  if (isLocalAddress(ip, interfaces)) return "lan";
  if (BLOCKED.check(ip, family)) return "blocked";
  if (family === "ipv6" && !GLOBAL_V6.check(ip, family)) return "blocked";
  return "public";
}

/** An IPv4 address written as IPv6 as plain IPv4: "::ffff:1.2.3.4" -> "1.2.3.4". Others as they are. */
export function unmapped(address: string): string {
  return /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1] ?? address;
}

/** The addresses of this computer's interfaces, such as 2a02:1:2:3::99. */
function ownAddresses(interfaces: Interfaces): BlockList {
  const own = new BlockList();
  for (const a of Object.values(interfaces).flat()) {
    if (a) own.addAddress(a.address, a.family === "IPv6" ? "ipv6" : "ipv4");
  }
  return own;
}

/**
 * Why honk does not connect to `address`:`port` for an offer, or undefined when it may.
 * Ports below 1024 belong to system services (SSH, a web admin page, SMTP), never to
 * a DCC sender. Port 0 is passive DCC, where you would listen instead: honk does not
 * receive that way. The answer to a passive offer of yours passes the same check (dcc.ts).
 *
 *   refusal("8.8.8.8", 5000, false)     -> undefined
 *   refusal("192.168.1.1", 5000, false) -> "192.168.1.1 is an address on a private network. To allow ..."
 *   refusal("8.8.8.8", 22, false)       -> "port 22 is below 1024"
 */
export function refusal(address: string, port: number, allowLan: boolean, interfaces?: Interfaces): string | undefined {
  const scope = addressScope(address, interfaces);
  if (scope === "blocked") return `${address} is a reserved, multicast or tunnel address`;
  if (scope === "linklocal") return `${address} is a link-local address, which no DCC sender uses`;
  const lanHint = 'To allow those, set "allowLan": true in "dcc" in your config';
  if (scope === "lan" && !allowLan) return `${address} is an address on a private network. ${lanHint}`;
  if (scope === "loopback" && !allowLan) return `${address} is this computer. ${lanHint}`;
  if (port === 0) return "it asks for passive DCC, which honk does not support yet";
  if (port < 1024) return `port ${port} is below 1024`;
  return undefined;
}
