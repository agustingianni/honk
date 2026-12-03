/**
 * Small helpers for IP addresses that src/net and its callers share: range lists,
 * BlockLists from CIDR text, this machine's interfaces, and dotted IPv4 from a number.
 * No policy lives here: for what an address may be used for, see localAddress.ts and
 * addressScope.ts.
 */

import { BlockList } from "node:net";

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

/** The host of a URL without the brackets of an IPv6 literal: "[::1]" -> "::1". */
export function bareHost(url: URL): string {
  return url.hostname.replace(/^\[(.*)\]$/, "$1");
}

/**
 * An IPv4 address from its 32 bits, in network byte order. A negative number from
 * JavaScript's signed bit operators works too:
 *
 *   ipv4FromNumber(3232235777) -> "192.168.1.1"
 *   ipv4FromNumber(0x7f000001) -> "127.0.0.1"
 */
export function ipv4FromNumber(n: number): string {
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");
}
