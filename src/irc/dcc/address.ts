/**
 * Which addresses a DCC offer may make honk connect to. An offer names any address,
 * and honk connects to it when you accept, so a stranger could use honk to reach a
 * machine that only you can reach: your router's admin page, a database on this
 * computer, a printer. addressScope (src/net/addressScope.ts) sorts the address.
 *
 * A public address is allowed. A LAN or loopback address only with
 * "dcc": { "allowLan": true }. A link-local or blocked one never. A link-local address
 * (169.254.0.0/16, fe80::/10) works only on the network a machine is plugged into, and
 * no DCC sender uses one, but 169.254.169.254 is where a cloud server hands out its
 * secret keys. A blocked one is multicast, broadcast, reserved, or a tunnel (6to4,
 * Teredo, NAT64) that can hide any IPv4 address. Image previews let NAT64 through
 * when the IPv4 address in it is public; DCC does not.
 */

import type { Interfaces } from "../../net/ip.ts";
import { addressScope } from "../../net/addressScope.ts";
import { command } from "../messageLines.ts";

/**
 * Why honk does not connect to `address`:`port` for an offer, or undefined when it may.
 * Ports below 1024 belong to system services (SSH, a web admin page, SMTP), never to
 * a DCC sender. Port 0 is passive DCC, where you would listen instead: honk does not
 * receive that way. The answer to a passive offer of yours passes the same check (dcc.ts).
 *
 *   refusal("8.8.8.8", 5000, false)     -> undefined
 *   refusal("192.168.1.1", 5000, false) -> "192.168.1.1 is an address on a private network.\nTo allow ..."
 *   refusal("8.8.8.8", 22, false)       -> "port 22 is below 1024"
 */
export function refusal(address: string, port: number, allowLan: boolean, interfaces?: Interfaces): string | undefined {
  const scope = addressScope(address, interfaces);
  if (scope === "blocked") return `${address} is a reserved, multicast or tunnel address`;
  if (scope === "linklocal") return `${address} is a link-local address, which no DCC sender uses`;
  const lanHint = 'To allow those, add this to "dcc" in your config:' + command('"allowLan": true');
  if (scope === "lan" && !allowLan) return `${address} is an address on a private network.\n${lanHint}`;
  if (scope === "loopback" && !allowLan) return `${address} is this computer.\n${lanHint}`;
  if (port === 0) return "it asks for passive DCC, which honk does not support yet";
  if (port < 1024) return `port ${port} is below 1024`;
  return undefined;
}
