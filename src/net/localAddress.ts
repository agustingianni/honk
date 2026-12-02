/**
 * Which addresses stay on this machine, a private network, or the same LAN. honk uses
 * this rule twice: a password may go there in plain text (session.ts), and addressScope
 * calls such an address "lan" (addressScope.ts).
 */

import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";

/**
 * Addresses whose traffic stays on this machine, a private network, or a VPN: loopback,
 * RFC 1918, link-local, Tailscale's 100.64.0.0/10, and IPv6 unique-local. BlockList also
 * matches the IPv4-mapped form, such as ::ffff:192.168.1.1.
 */
const PRIVATE = new BlockList();
for (const [net, bits] of [["127.0.0.0", 8], ["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["169.254.0.0", 16], ["100.64.0.0", 10]] as const) {
  PRIVATE.addSubnet(net, bits, "ipv4");
}
PRIVATE.addAddress("::1", "ipv6");
PRIVATE.addSubnet("fc00::", 7, "ipv6");
PRIVATE.addSubnet("fe80::", 10, "ipv6");

/**
 * True if `address` is on this machine, a private network or a VPN (see PRIVATE). A
 * password sent there in plain text stays off the internet, such as to a Bouncer at
 * home. A name, or "", is not an address: false.
 *
 *   isPrivateAddress("192.168.86.253") -> true     isPrivateAddress("100.101.102.103") -> true
 *   isPrivateAddress("203.0.113.5") -> false       isPrivateAddress("localhost") -> false
 */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  return family !== 0 && PRIVATE.check(address, family === 6 ? "ipv6" : "ipv4");
}

/** The narrowest prefix an interface's subnet may have to count as a LAN. Wider is a VPN pool or worse. */
const LAN_PREFIX = { ipv4: 16, ipv6: 48 } as const;

/** This machine's network interfaces, as os.networkInterfaces() gives them. Tests pass their own. */
export type Interfaces = NodeJS.Dict<readonly { address: string; cidr: string | null; family: string }[]>;

/**
 * True if `address` is private (see isPrivateAddress), or in the subnet of one of this
 * machine's network interfaces: the same LAN. A home network that gives each device a
 * global IPv6 address, such as 2a02:1:2:3::5, needs this, since Bun tries IPv6 first.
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
  const lan = new BlockList();
  for (const a of Object.values(interfaces).flat()) {
    if (!a?.cidr) continue;
    const [net, bits] = a.cidr.split("/");
    const type = a.family === "IPv6" ? "ipv6" : "ipv4";
    if (Number(bits) >= LAN_PREFIX[type]) lan.addSubnet(net!, Number(bits), type);
  }
  return lan.check(address, family === 6 ? "ipv6" : "ipv4");
}
