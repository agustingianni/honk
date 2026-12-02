/**
 * Which IP addresses an image preview may connect to. A link in a message comes from
 * anyone in the channel, so it must not make honk send requests into your own network:
 * your router at 192.168.1.1, a dev server on this computer, or a cloud metadata
 * service at 169.254.169.254. Only an address that addressScope calls "public" is
 * allowed, so this computer's own global addresses, and others in the subnets of its
 * interfaces, are refused too.
 *
 * One more IPv6 form carries an IPv4 address, and honk checks that IPv4 address
 * instead, as OWASP advises: the well-known NAT64 prefix (64:ff9b::/96). On an
 * IPv6-only network with DNS64, every IPv4-only host resolves to 64:ff9b::a.b.c.d, so
 * refusing them all would break previews there. DCC refuses them all.
 *
 *   isPublicAddress("93.184.215.14")      -> true
 *   isPublicAddress("10.0.0.1")           -> false
 *   isPublicAddress("::ffff:10.0.0.1")    -> false (the IPv4 address is private)
 *   isPublicAddress("64:ff9b::8.8.8.8")   -> true  (NAT64 of a public address)
 *   isPublicAddress("2606:4700::1111")    -> true
 */

import { networkInterfaces } from "node:os";
import type { Interfaces } from "../irc/protocol/session.ts";
import { addressScope } from "../net/addressScope.ts";

/** True only for a public unicast address. Anything that is not an IP address is false. */
export function isPublicAddress(ip: string, interfaces: Interfaces = networkInterfaces()): boolean {
  return addressScope(ip, interfaces, { unwrapNat64: true }) === "public";
}
