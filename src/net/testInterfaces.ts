import type { Interfaces } from "../irc/protocol/session.ts";

/** A computer with no network interfaces, so only the address ranges decide. */
export const NONE: Interfaces = {};

/** A home network that gives each device a global IPv6 address, and a VPS with a public IPv4 one. */
export const HOME: Interfaces = {
  lo0: [
    { address: "127.0.0.1", cidr: "127.0.0.1/8", family: "IPv4" },
    { address: "fe80::1", cidr: "fe80::1/64", family: "IPv6" },
  ],
  en0: [
    { address: "192.168.1.20", cidr: "192.168.1.20/24", family: "IPv4" },
    { address: "2a02:1:2:3::99", cidr: "2a02:1:2:3::99/64", family: "IPv6" },
  ],
  eth1: [{ address: "203.0.114.7", cidr: "203.0.114.7/24", family: "IPv4" }],
};
