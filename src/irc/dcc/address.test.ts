import { describe, expect, test } from "bun:test";
import type { Interfaces } from "../protocol/session.ts";
import { addressScope, refusal, type AddressScope } from "./address.ts";

/** A computer with no network interfaces, so only the address ranges decide. */
const NONE: Interfaces = {};

/** A home network that gives each device a global IPv6 address, and a VPS with a public IPv4 one. */
const HOME: Interfaces = {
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

describe("addressScope", () => {
  test("sorts addresses", () => {
    const cases: Record<string, AddressScope> = {
      "8.8.8.8": "public",
      "93.184.216.34": "public",
      "2606:4700::1111": "public",
      "127.0.0.1": "loopback",
      "127.1.2.3": "loopback",
      "::1": "loopback",
      "::ffff:127.0.0.1": "loopback",
      "10.1.2.3": "lan",
      "172.16.0.1": "lan",
      "172.31.255.255": "lan",
      "192.168.1.1": "lan",
      "100.64.0.1": "lan",
      "169.254.169.254": "linklocal",
      "169.254.1.2": "linklocal",
      "::ffff:169.254.169.254": "linklocal",
      "fd00::1": "lan",
      "fe80::1": "linklocal",
      "fe80::1c2b:3aff:fe4d:5e6f": "linklocal",
      "::ffff:192.168.1.1": "lan",
      "::ffff:8.8.8.8": "public",
      "0.0.0.0": "blocked",
      "224.0.0.1": "blocked",
      "239.255.255.250": "blocked",
      "255.255.255.255": "blocked",
      "240.0.0.1": "blocked",
      "192.0.2.1": "blocked",
      "203.0.113.9": "blocked",
      "::": "blocked",
      "ff02::1": "blocked",
      "2001:db8::1": "blocked",
      "2002:c0a8:101::1": "blocked",
      "2001:0:4136:e378::1": "blocked",
      "64:ff9b::c0a8:101": "blocked",
      "::c0a8:101": "blocked",
    };
    const got = Object.fromEntries(Object.keys(cases).map((a) => [a, addressScope(a, NONE)]));
    expect(got).toEqual(cases);
  });

  test("an address of this computer is loopback, and one in its subnets is LAN, even when global", () => {
    expect(addressScope("2a02:1:2:3::99", HOME)).toBe("loopback");
    expect(addressScope("2a02:1:2:3:0:0:0:99", HOME)).toBe("loopback");
    expect(addressScope("2a02:1:2:3::5", HOME)).toBe("lan");
    expect(addressScope("2a02:1:2:4::5", HOME)).toBe("public");
    expect(addressScope("203.0.114.7", HOME)).toBe("loopback");
    expect(addressScope("::ffff:203.0.114.7", HOME)).toBe("loopback");
    expect(addressScope("203.0.114.9", HOME)).toBe("lan");
    expect(addressScope("203.0.115.9", HOME)).toBe("public");
  });
});

describe("refusal", () => {
  test("a private, loopback or link-local address is refused unless the LAN is allowed", () => {
    const hint = 'To allow those, set "allowLan": true in "dcc" in your config';
    expect(refusal("192.168.1.1", 5000, false)).toBe(`192.168.1.1 is an address on a private network. ${hint}`);
    expect(refusal("127.0.0.1", 5000, false)).toBe(`127.0.0.1 is this computer. ${hint}`);
    expect(refusal("192.168.1.1", 5000, true)).toBeUndefined();
    expect(refusal("127.0.0.1", 5000, true)).toBeUndefined();
  });

  test("a link-local address is refused even with the LAN allowed: 169.254.169.254 is a cloud server's keys", () => {
    const why = "169.254.169.254 is a link-local address, which no DCC sender uses";
    expect(refusal("169.254.169.254", 8080, false, NONE)).toBe(why);
    expect(refusal("169.254.169.254", 8080, true, NONE)).toBe(why);
    expect(refusal("fe80::5", 5000, true, NONE)).toBe("fe80::5 is a link-local address, which no DCC sender uses");
    // Also this computer's own: with no zone, fe80::1 may as well be the router.
    expect(refusal("fe80::1", 5000, true, HOME)).toBe("fe80::1 is a link-local address, which no DCC sender uses");
  });

  test("multicast and reserved addresses are refused even with the LAN allowed", () => {
    expect(refusal("224.0.0.1", 5000, true)).toBe("224.0.0.1 is a reserved, multicast or tunnel address");
    expect(refusal("2002:c0a8:101::1", 5000, true)).toContain("tunnel");
  });

  test("port 0 (passive DCC) and ports below 1024 are refused", () => {
    expect(refusal("8.8.8.8", 0, false)).toBe("it asks for passive DCC, which honk does not support yet");
    expect(refusal("8.8.8.8", 22, false)).toBe("port 22 is below 1024");
    expect(refusal("8.8.8.8", 1023, true)).toBe("port 1023 is below 1024");
    expect(refusal("8.8.8.8", 1024, false)).toBeUndefined();
  });

  test("this computer's own global address is refused unless the LAN is allowed", () => {
    expect(refusal("2a02:1:2:3::99", 8080, false, HOME)).toStartWith("2a02:1:2:3::99 is this computer.");
    expect(refusal("2a02:1:2:3::5", 5000, false, HOME)).toStartWith("2a02:1:2:3::5 is an address on a private network.");
    expect(refusal("2a02:1:2:3::99", 8080, true, HOME)).toBeUndefined();
    expect(refusal("2a02:1:2:4::5", 5000, false, HOME)).toBeUndefined();
  });
});
