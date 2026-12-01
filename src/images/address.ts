/**
 * Which IP addresses an image preview may connect to. A link in a message comes from
 * anyone in the channel, so it must not make honk send requests into your own network:
 * your router at 192.168.1.1, a dev server on 127.0.0.1, or a cloud metadata service at
 * 169.254.169.254.
 *
 * This is an allow list, as the OWASP SSRF cheat sheet advises: an address is public
 * only when it is plain unicast on the internet. IPv4 leaves out the special ranges of
 * RFC 6890. IPv6 allows only global unicast (2000::/3) and leaves out the ranges in it
 * that are not plain internet hosts.
 *
 * Two IPv6 forms carry an IPv4 address, and honk checks that IPv4 address by the IPv4
 * rules, as OWASP advises: IPv4-mapped (::ffff:0:0/96) and the well-known NAT64 prefix
 * (64:ff9b::/96). On an IPv6-only network with DNS64, every IPv4-only host resolves to
 * 64:ff9b::a.b.c.d, so refusing them all would break previews there. Other forms stay
 * refused: IPv4-compatible (::a.b.c.d, deprecated), local-use NAT64 (64:ff9b:1::/48,
 * which a site sets up for its own network), 6to4 (2002::/16) and Teredo (2001::/32).
 *
 *   isPublicAddress("93.184.215.14")      -> true
 *   isPublicAddress("10.0.0.1")           -> false
 *   isPublicAddress("::ffff:10.0.0.1")    -> false (the IPv4 address is private)
 *   isPublicAddress("64:ff9b::8.8.8.8")   -> true  (NAT64 of a public address)
 *   isPublicAddress("2606:4700::1111")    -> true
 */

import { BlockList, isIPv4, isIPv6 } from "node:net";

/** IPv4 ranges that are not public hosts. */
const IPV4_BLOCKED = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, and 255.255.255.255 broadcast
] as const) {
  IPV4_BLOCKED.addSubnet(net, bits, "ipv4");
}

/** IPv6 global unicast: the only IPv6 range honk connects to. */
const IPV6_GLOBAL = new BlockList();
IPV6_GLOBAL.addSubnet("2000::", 3, "ipv6");

/** IPv6 ranges inside 2000::/3 that are not plain internet hosts. */
const IPV6_BLOCKED = new BlockList();
for (const [net, bits] of [
  ["2001::", 23], // IETF protocol assignments, with Teredo 2001::/32
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: carries an IPv4 address
  ["3fff::", 20], // documentation (RFC 9637)
] as const) {
  IPV6_BLOCKED.addSubnet(net, bits, "ipv6");
}

/** IPv6 prefixes whose last 32 bits are an IPv4 address that honk checks instead. */
const IPV4_IN_IPV6 = new BlockList();
IPV4_IN_IPV6.addSubnet("::ffff:0:0", 96, "ipv6"); // IPv4-mapped
IPV4_IN_IPV6.addSubnet("64:ff9b::", 96, "ipv6"); // well-known NAT64 prefix (RFC 6052)

/** The IPv4 address in the last 32 bits of an IPv6 address: "64:ff9b::7f00:1" -> "127.0.0.1". */
function lastIpv4(ip: string): string {
  // The URL parser writes the address in one short form, with no IPv4 tail.
  const short = new URL(`http://[${ip}]/`).hostname.slice(1, -1);
  const [head = "", tail] = short.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  // "::" stands for as many zero groups as it takes to make 8.
  const groups = tail === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  const n = (parseInt(groups[6]!, 16) << 16) | parseInt(groups[7]!, 16);
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}

/** True only for a public unicast address. Anything that is not an IP address is false. */
export function isPublicAddress(ip: string): boolean {
  if (isIPv4(ip)) return !IPV4_BLOCKED.check(ip, "ipv4");
  // A zone ("fe80::1%en0") is link-local anyway.
  if (!isIPv6(ip) || ip.includes("%")) return false;
  if (IPV4_IN_IPV6.check(ip, "ipv6")) return isPublicAddress(lastIpv4(ip));
  return IPV6_GLOBAL.check(ip, "ipv6") && !IPV6_BLOCKED.check(ip, "ipv6");
}
