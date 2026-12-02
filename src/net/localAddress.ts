/**
 * Which addresses stay on this machine or a private network. honk uses two rules, and
 * they must fail in opposite directions:
 *
 * - isPrivateAddress, narrow: a password may go there in plain text (session.ts). A
 *   wrong "yes" leaks the password, so it checks fixed ranges only and never guesses
 *   from this machine's interfaces. On a VPS, the next address in its subnet is another
 *   customer.
 * - isLocalAddress, broad: addressScope calls such an address "lan" (addressScope.ts).
 *   Image previews refuse it, and DCC refuses it unless "allowLan" is on, which is
 *   your choice to trust your LAN. So it also counts 100.64.0.0/10 and the subnets of
 *   this machine's interfaces.
 */

import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

/** A BlockList of IPv4 and IPv6 subnets, written "10.0.0.0/8" or "fc00::/7". */
export function blockList(subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const s of subnets) {
    const [net = "", bits = ""] = s.split("/");
    list.addSubnet(net, Number(bits), net.includes(":") ? "ipv6" : "ipv4");
  }
  return list;
}

/** Loopback: this machine. */
export const LOOPBACK_RANGES = ["127.0.0.0/8", "::1/128"] as const;

/** Link-local: only on the network a machine is plugged into. */
export const LINK_LOCAL_RANGES = ["169.254.0.0/16", "fe80::/10"] as const;

/**
 * Ranges that are private by definition, so traffic there stays on this machine or a
 * private network: loopback, RFC 1918, link-local, and IPv6 unique-local. BlockList also
 * matches the IPv4-mapped form, such as ::ffff:192.168.1.1.
 */
const PRIVATE = blockList([
  ...LOOPBACK_RANGES,
  ...LINK_LOCAL_RANGES,
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "fc00::/7",
]);

/**
 * Shared address space, 100.64.0.0/10 (RFC 6598): an ISP's carrier-grade NAT shares it
 * between its customers, and some VPNs use it too. Not private enough for a password,
 * but not a public host either.
 */
const CGNAT = blockList(["100.64.0.0/10"]);

/** "ipv4" or "ipv6" for an IP address, undefined for anything else. */
function ipType(address: string): "ipv4" | "ipv6" | undefined {
  const family = isIP(address);
  return family === 4 ? "ipv4" : family === 6 ? "ipv6" : undefined;
}

/**
 * True if `address` is in a range that is private by definition (see PRIVATE). A
 * password sent there in plain text stays off the internet, such as to a Bouncer on the
 * same host or in the same Docker network. A VPN passes or not by the range it uses. A
 * name, or "", is not an address: false.
 *
 *   isPrivateAddress("192.168.86.253") -> true     isPrivateAddress("172.18.0.3") -> true
 *   isPrivateAddress("100.101.102.103") -> false   (carrier-grade NAT)
 *   isPrivateAddress("203.0.113.5") -> false       isPrivateAddress("localhost") -> false
 */
export function isPrivateAddress(address: string): boolean {
  const type = ipType(address);
  return type !== undefined && PRIVATE.check(address, type);
}

/** The narrowest prefix an interface's subnet may have to count as a LAN. Wider is a VPN pool or worse. */
const LAN_PREFIX = { ipv4: 16, ipv6: 48 } as const;

/** This machine's network interfaces, as os.networkInterfaces() gives them. Tests pass their own. */
export type Interfaces = NodeJS.Dict<readonly { address: string; cidr: string | null; family: string }[]>;

/**
 * Each address of this machine's interfaces, with the prefix length of its subnet (NaN
 * when it has no cidr):
 *
 *   en0 is 2a02:1:2:3::99/64 -> [{ address: "2a02:1:2:3::99", bits: 64, type: "ipv6" }]
 */
export function interfaceAddresses(interfaces: Interfaces): { address: string; bits: number; type: "ipv4" | "ipv6" }[] {
  return Object.values(interfaces)
    .flat()
    .filter((a) => a !== undefined)
    .map((a) => ({ address: a.address, bits: Number(a.cidr?.split("/")[1] ?? NaN), type: a.family === "IPv6" ? "ipv6" : "ipv4" }));
}

/**
 * True if `address` is private (see isPrivateAddress), in CGNAT, or in the subnet
 * of one of this machine's network interfaces: the same LAN, or the same VPS block.
 * For addressScope, where "local" means refused, so a wide answer is the safe one.
 * Never for a password: see isPrivateAddress.
 *
 *   en0 is 2a02:1:2:3::99/64:  isLocalAddress("2a02:1:2:3::5") -> true
 *                              isLocalAddress("2a02:1:2:4::5") -> false
 */
export function isLocalAddress(
  address: string,
  interfaces: Interfaces = networkInterfaces(),
): boolean {
  const type = ipType(address);
  if (type === undefined) return false;
  if (PRIVATE.check(address, type) || CGNAT.check(address, type)) return true;
  const lan = new BlockList();
  for (const a of interfaceAddresses(interfaces)) {
    // NaN, with no cidr, is never >= the prefix.
    if (a.bits >= LAN_PREFIX[a.type]) lan.addSubnet(a.address, a.bits, a.type);
  }
  return lan.check(address, type);
}
