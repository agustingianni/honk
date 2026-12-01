/**
 * Which IP addresses an image preview may connect to. A link in a message comes from
 * anyone in the channel, so it must not make honk send requests into your own network:
 * your router at 192.168.1.1, a dev server on 127.0.0.1, or a cloud metadata service at
 * 169.254.169.254.
 *
 * This is an allow list, as the OWASP SSRF cheat sheet advises: an address is public
 * only when it is plain unicast on the internet. IPv4 leaves out the special ranges of
 * RFC 6890. IPv6 allows only global unicast (2000::/3) and leaves out the ranges in it
 * that are not plain internet hosts. So every IPv6 form that carries an IPv4 address
 * (::ffff:127.0.0.1, ::127.0.0.1, NAT64 64:ff9b::7f00:1) is refused, since it sits
 * outside 2000::/3, and 6to4 (2002::/16) and Teredo (2001::/32) are refused inside it.
 *
 *   isPublicAddress("93.184.215.14")     -> true
 *   isPublicAddress("10.0.0.1")          -> false
 *   isPublicAddress("::ffff:10.0.0.1")   -> false
 *   isPublicAddress("2606:4700::1111")   -> true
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

/** True only for a public unicast address. Anything that is not an IP address is false. */
export function isPublicAddress(ip: string): boolean {
  if (isIPv4(ip)) return !IPV4_BLOCKED.check(ip, "ipv4");
  // A zone ("fe80::1%en0") is link-local anyway.
  if (!isIPv6(ip) || ip.includes("%")) return false;
  return IPV6_GLOBAL.check(ip, "ipv6") && !IPV6_BLOCKED.check(ip, "ipv6");
}
