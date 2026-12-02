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

/**
 * Addresses whose traffic stays on this machine or a private network: loopback,
 * RFC 1918, link-local, and IPv6 unique-local. BlockList also matches the IPv4-mapped
 * form, such as ::ffff:192.168.1.1.
 */
const PRIVATE = new BlockList();
for (const [net, bits] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16]] as const) {
  PRIVATE.addSubnet(net, bits, "ipv4");
}
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

/**
 * Not private enough for a password, but not a public host either: shared address
 * space, 100.64.0.0/10 (RFC 6598), which an ISP's carrier-grade NAT shares between its
 * customers and which Tailscale also uses, and Tailscale's IPv6 range, which sits
 * inside fc00::/7. A bouncer over Tailscale gets the same answer over IPv4 and IPv6.
 */
const SHARED = new BlockList();
SHARED.addSubnet("100.64.0.0", 10, "ipv4");
SHARED.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");

/**
 * True if `address` is on this machine or a private network (see PRIVATE). A password
 * sent there in plain text stays off the internet, such as to a Bouncer on the same
 * host or in the same Docker network. A name, or "", is not an address: false.
 *
 *   isPrivateAddress("192.168.86.253") -> true     isPrivateAddress("172.18.0.3") -> true
 *   isPrivateAddress("100.101.102.103") -> false   (carrier-grade NAT, or Tailscale)
 *   isPrivateAddress("fd7a:115c:a1e0::1") -> false (Tailscale)
 *   isPrivateAddress("203.0.113.5") -> false       isPrivateAddress("localhost") -> false
 */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  const type = family === 6 ? "ipv6" : "ipv4";
  return PRIVATE.check(address, type) && !SHARED.check(address, type);
}

/** The narrowest prefix an interface's subnet may have to count as a LAN. Wider is a VPN pool or worse. */
const LAN_PREFIX = { ipv4: 16, ipv6: 48 } as const;

/** This machine's network interfaces, as os.networkInterfaces() gives them. Tests pass their own. */
export type Interfaces = NodeJS.Dict<readonly { address: string; cidr: string | null; family: string }[]>;

/**
 * True if `address` is private (see isPrivateAddress), in SHARED, or in the
 * subnet of one of this machine's network interfaces: the same LAN, or the same VPS
 * block. For addressScope, where "local" means refused, so a wide answer is the safe
 * one. Never for a password: see isPrivateAddress.
 *
 *   en0 is 2a02:1:2:3::99/64:  isLocalAddress("2a02:1:2:3::5") -> true
 *                              isLocalAddress("2a02:1:2:4::5") -> false
 */
export function isLocalAddress(
  address: string,
  interfaces: Interfaces = networkInterfaces(),
): boolean {
  if (isPrivateAddress(address)) return true;
  const family = isIP(address);
  if (family === 0) return false;
  if (SHARED.check(address, family === 6 ? "ipv6" : "ipv4")) return true;
  const lan = new BlockList();
  for (const a of Object.values(interfaces).flat()) {
    if (!a?.cidr) continue;
    const [net, bits] = a.cidr.split("/");
    const type = a.family === "IPv6" ? "ipv6" : "ipv4";
    if (Number(bits) >= LAN_PREFIX[type]) lan.addSubnet(net!, Number(bits), type);
  }
  return lan.check(address, family === 6 ? "ipv6" : "ipv4");
}
