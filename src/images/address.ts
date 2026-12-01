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

import { isIPv4, isIPv6 } from "node:net";

/** IPv4 ranges that are not public hosts, as [first octets, prefix length]. */
const IPV4_BLOCKED: readonly [string, number][] = [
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
];

/** IPv6 ranges inside 2000::/3 that are not plain internet hosts. */
const IPV6_BLOCKED: readonly [string, number][] = [
  ["2001::", 23], // IETF protocol assignments, with Teredo 2001::/32
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4: carries an IPv4 address
  ["3fff::", 20], // documentation (RFC 9637)
];

function ipv4Number(ip: string): number {
  return ip.split(".").reduce((n, part) => n * 256 + Number(part), 0);
}

function inIpv4Range(ip: string, [base, bits]: readonly [string, number]): boolean {
  const size = 2 ** (32 - bits);
  return Math.floor(ipv4Number(ip) / size) === Math.floor(ipv4Number(base) / size);
}

/** The 8 groups of an IPv6 address as numbers. An IPv4 tail ("::ffff:1.2.3.4") becomes two groups. */
function ipv6Groups(ip: string): number[] {
  let text = ip.toLowerCase();
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const n = ipv4Number(tail[1]!);
    text = `${text.slice(0, tail.index)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head = "", rest] = text.split("::");
  const left = head ? head.split(":") : [];
  const right = rest ? rest.split(":") : [];
  const fill = rest === undefined ? [] : Array(8 - left.length - right.length).fill("0");
  return [...left, ...fill, ...right].map((g) => parseInt(g, 16));
}

function inIpv6Range(groups: number[], [base, bits]: readonly [string, number]): boolean {
  const baseGroups = ipv6Groups(base);
  for (let i = 0; i < 8 && bits > 0; i++, bits -= 16) {
    const mask = bits >= 16 ? 0xffff : (0xffff << (16 - bits)) & 0xffff;
    if ((groups[i]! & mask) !== (baseGroups[i]! & mask)) return false;
  }
  return true;
}

/** True only for a public unicast address. Anything that is not an IP address is false. */
export function isPublicAddress(ip: string): boolean {
  if (isIPv4(ip)) return !IPV4_BLOCKED.some((range) => inIpv4Range(ip, range));
  // A zone ("fe80::1%en0") is link-local anyway.
  if (!isIPv6(ip) || ip.includes("%")) return false;
  const groups = ipv6Groups(ip);
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g))) return false;
  // Global unicast is 2000::/3.
  if ((groups[0]! & 0xe000) !== 0x2000) return false;
  return !IPV6_BLOCKED.some((range) => inIpv6Range(groups, range));
}
