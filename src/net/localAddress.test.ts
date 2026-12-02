import { describe, expect, test } from "bun:test";
import { isLocalAddress, isLoopbackHost, isPrivateAddress } from "./localAddress.ts";
import { HOME } from "./testInterfaces.ts";

test.each([
  "127.0.0.1", "127.1.2.3", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "10.0.0.1", "172.16.0.1",
  "172.31.255.255", "172.18.0.3", "192.168.0.1", "169.254.1.1", "fc00::1", "fd12:3456::1",
  "fe80::1", "::ffff:192.168.1.1",
])("%s is this machine or a private network", (address) => expect(isPrivateAddress(address)).toBe(true));

test.each([
  "", "localhost", "irc.example.org", "203.0.113.5", "8.8.8.8", "128.0.0.1", "172.32.0.1", "100.128.0.1", "::2",
  "2001:db8::1", "::ffff:8.8.8.8",
  // Carrier-grade NAT, shared between an ISP's customers (Tailscale uses it too).
  "100.64.0.1", "100.127.255.255", "::ffff:100.70.1.2",
  // The next customer in a VPS's public /24: no interface makes it private.
  "198.51.100.7",
])("%s is not", (address) => expect(isPrivateAddress(address)).toBe(false));

describe("an address in the subnet of one of this machine's interfaces is local too", () => {
  // HOME: en0 is 192.168.1.20/24 and 2a02:1:2:3::99/64, eth1 is the public 203.0.114.7/24.
  test.each(["2a02:1:2:3::5", "203.0.114.9", "192.168.86.253", "100.64.0.1", "100.127.255.255", "::ffff:100.70.1.2"])(
    "%s is local",
    (address) => expect(isLocalAddress(address, HOME)).toBe(true),
  );

  test.each(["2a02:1:2:4::5", "203.0.115.9", "203.0.113.5", ""])("%s is not", (address) => {
    expect(isLocalAddress(address, HOME)).toBe(false);
  });

  test("a subnet too wide to be a LAN, such as a /8 or a /32 of IPv6, makes nothing local", () => {
    const iface = (cidr: string, family: "IPv4" | "IPv6") => ({ address: cidr.split("/")[0]!, cidr, family });
    const wide = { utun0: [iface("44.1.2.3/8", "IPv4"), iface("2a02::1/32", "IPv6")] };
    expect(isLocalAddress("44.200.0.1", wide)).toBe(false);
    expect(isLocalAddress("2a02:ffff::1", wide)).toBe(false);
  });
});

describe("a loopback host is this machine, by address or by the name localhost (#474)", () => {
  test.each(["127.0.0.1", "127.1.2.3", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "localhost", "LocalHost", "localhost.", "irc.localhost", "a.b.LOCALHOST."])(
    "%s is loopback",
    (host) => expect(isLoopbackHost(host)).toBe(true),
  );

  test.each(["", "10.0.0.1", "192.168.1.1", "128.0.0.1", "::2", "irc.libera.chat", "localhost.example.org", "mylocalhost"])(
    "%s is not",
    (host) => expect(isLoopbackHost(host)).toBe(false),
  );
});
