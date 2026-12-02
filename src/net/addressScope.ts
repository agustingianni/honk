/**
 * Where an IP address points, for the features that connect to an address a stranger
 * chose: a DCC offer, or a link to an image. Neither may make honk reach a machine that
 * only you can reach: your router's admin page, a dev server on this computer, a
 * printer, or a cloud server's metadata service at 169.254.169.254.
 *
 *   addressScope("8.8.8.8")          -> "public"
 *   addressScope("192.168.1.1")      -> "lan"
 *   addressScope("127.0.0.1")        -> "loopback"
 *   addressScope("169.254.169.254")  -> "linklocal"
 *   addressScope("203.0.113.9")      -> "blocked"  (documentation range)
 *   addressScope("224.0.0.1")        -> "blocked"  (multicast)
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
 * "public" is an allow list, as the OWASP SSRF cheat sheet advises: plain unicast on
 * the internet. IPv4 leaves out the special-purpose ranges of RFC 6890. IPv6 allows
 * only global unicast (2000::/3) and leaves out the ranges in it that are not plain
 * internet hosts. "blocked" is multicast, broadcast, reserved, documentation, or a
 * tunnel that can hide any IPv4 address: 6to4, Teredo, NAT64, IPv4-compatible.
 * Anything that is not an IP address is blocked too.
 */

import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { blockList, interfaceAddresses, ipv4FromNumber, LINK_LOCAL_RANGES, LOOPBACK_RANGES, type Interfaces } from "./ip.ts";
import { isLocalAddress } from "./localAddress.ts";

export type AddressScope = "public" | "lan" | "loopback" | "linklocal" | "blocked";

/** Told apart from the LAN for DCC's wording. */
const LOOPBACK = blockList(LOOPBACK_RANGES);

const LINK_LOCAL = blockList(LINK_LOCAL_RANGES);

/** IANA special-purpose ranges that are not LAN or loopback, and every multicast range. */
const BLOCKED = blockList([
  "0.0.0.0/8", // "this network"
  "192.0.0.0/24", // IETF protocol assignments
  "192.0.2.0/24", // documentation
  "192.88.99.0/24", // 6to4 relay
  "198.18.0.0/15", // benchmarking
  "198.51.100.0/24", // documentation
  "203.0.113.0/24", // documentation
  "224.0.0.0/4", // multicast
  "240.0.0.0/4", // reserved, and 255.255.255.255 broadcast
  "::/128", // unspecified
  "64:ff9b::/96", // well-known NAT64 prefix (RFC 6052)
  "64:ff9b:1::/48", // local-use NAT64, which a site sets up for its own network
  "100::/64", // discard
  "2001::/23", // IETF protocol assignments, with Teredo 2001::/32
  "2001:db8::/32", // documentation
  "2002::/16", // 6to4: carries an IPv4 address
  "3fff::/20", // documentation (RFC 9637)
  "5f00::/16", // segment routing (SRv6) SIDs
  "fec0::/10", // site-local, deprecated
  "ff00::/8", // multicast
]);

/** IPv6 global unicast: anything outside it, and not loopback or LAN, is blocked. */
const GLOBAL_V6 = blockList(["2000::/3"]);

/** IPv4-mapped IPv6, ::ffff:0:0/96: the scope of the IPv4 address in it. */
const MAPPED = blockList(["::ffff:0:0/96"]);

/** The well-known NAT64 prefix, 64:ff9b::/96 (RFC 6052): blocked, unless the caller asks to unwrap it. */
const NAT64 = blockList(["64:ff9b::/96"]);

export interface ScopeOptions {
  /**
   * Judge a NAT64 address, 64:ff9b::a.b.c.d, by its IPv4 address. Image previews need
   * this: on an IPv6-only network with DNS64, every IPv4-only host resolves to one.
   * DCC leaves it off, so NAT64 stays blocked there.
   */
  unwrapNat64?: boolean;
}

/**
 * True if `host`, an address or a name from the config, is this machine: an address in
 * 127.0.0.0/8 or ::1, or the name localhost. Only for words, such as the SSH tunnel hint
 * on a TLS error (replies.ts): honk never decides what to trust by it.
 *
 *   isLoopbackHost("127.0.0.1") -> true    isLoopbackHost("localhost") -> true
 *   isLoopbackHost("10.0.0.1") -> false    isLoopbackHost("irc.libera.chat") -> false
 */
export function isLoopbackHost(host: string): boolean {
  // No interfaces: the fixed ranges only, not this machine's own public address.
  return /^localhost\.?$/i.test(host) || addressScope(host, {}) === "loopback";
}

/**
 * The scope of an IP address. An IPv4 address written as IPv6, "::ffff:127.0.0.1" or
 * "::ffff:7f00:1", has the scope of the IPv4 address. `interfaces` are read at each
 * call, so a network you join later counts too.
 */
export function addressScope(
  address: string,
  interfaces: Interfaces = networkInterfaces(),
  { unwrapNat64 = false }: ScopeOptions = {},
): AddressScope {
  // A zone ("fe80::1%en0") belongs only to a link-local address. isIP() lets it
  // through, but BlockList can't check it, so it is judged here.
  const [bare = "", zone] = address.split("%");
  if (zone !== undefined) return isIP(bare) === 6 && LINK_LOCAL.check(bare, "ipv6") ? "linklocal" : "blocked";
  const ip = embeddedIpv4(address, unwrapNat64 ? [MAPPED, NAT64] : [MAPPED]) ?? address;
  const version = isIP(ip);
  if (version === 0) return "blocked";
  const family = version === 4 ? "ipv4" : "ipv6";
  // Link-local first: isLocalAddress counts it as LAN, and this computer's own fe80::
  // address too, since without a zone such as %lo0, which an offer can't carry,
  // fe80::1 may be the router on en0 as well.
  if (LINK_LOCAL.check(ip, family)) return "linklocal";
  if (LOOPBACK.check(ip, family) || ownAddresses(interfaces).check(ip, family)) return "loopback";
  // The broad rule (localAddress.ts): the private and shared ranges, and the subnets
  // of this computer's interfaces. The password rule, isPrivateAddress, is narrower.
  if (isLocalAddress(ip, interfaces)) return "lan";
  if (BLOCKED.check(ip, family)) return "blocked";
  if (family === "ipv6" && !GLOBAL_V6.check(ip, family)) return "blocked";
  return "public";
}

/**
 * An IPv4 address written as IPv6 as plain IPv4. Others as they are.
 *
 *   unmapped("::ffff:1.2.3.4") -> "1.2.3.4"
 *   unmapped("::ffff:102:304") -> "1.2.3.4"
 *   unmapped("2001:db8::1")    -> "2001:db8::1"
 */
export function unmapped(address: string): string {
  return embeddedIpv4(address, [MAPPED]) ?? address;
}

/**
 * The IPv4 address in the last 32 bits of `ip`, when `ip` is in one of `prefixes`:
 * embeddedIpv4("64:ff9b::7f00:1", [NAT64]) -> "127.0.0.1". undefined for anything
 * else, a zone included.
 */
function embeddedIpv4(ip: string, prefixes: readonly BlockList[]): string | undefined {
  if (ip.includes("%") || isIP(ip) !== 6 || !prefixes.some((p) => p.check(ip, "ipv6"))) return undefined;
  // The URL parser writes the address in one short form, with no IPv4 tail, where an
  // empty group is zero: "::ffff:1.2.3.4" -> "::ffff:102:304".
  const groups = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split(":");
  return ipv4FromNumber((parseInt(groups.at(-2) || "0", 16) << 16) | parseInt(groups.at(-1) || "0", 16));
}


/** The addresses of this computer's interfaces, such as 2a02:1:2:3::99. */
function ownAddresses(interfaces: Interfaces): BlockList {
  const own = new BlockList();
  for (const a of interfaceAddresses(interfaces)) own.addAddress(a.address, a.type);
  return own;
}
