import { describe, expect, test } from "bun:test";
import { HOME, NONE } from "./testInterfaces.ts";
import { addressScope, isLoopbackHost, unmapped, type AddressScope } from "./addressScope.ts";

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
      "5f00::1": "blocked",
      "fec0::1": "blocked",
      "::ffff:7f00:1": "loopback",
      "::ffff:a00:1": "lan",
      "::ffff:808:808": "public",
      "::ffff:0:0": "blocked",
      "fe80::1%en0": "linklocal",
      "2a02:1:2:4::5%en0": "blocked",
      "": "blocked",
      "example.com": "blocked",
      "127.1": "blocked",
      "::ffff:a00:1%en0": "blocked",
      "::ffff:10.0.0.1%en0": "blocked",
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

  test("an IPv4 address written as IPv6 is plain IPv4, in either spelling", () => {
    expect(unmapped("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(unmapped("::FFFF:102:304")).toBe("1.2.3.4");
    expect(unmapped("::ffff:0:0")).toBe("0.0.0.0");
    expect(unmapped("2001:db8::1")).toBe("2001:db8::1");
    expect(unmapped("64:ff9b::102:304")).toBe("64:ff9b::102:304");
    expect(unmapped("::ffff:102:304%en0")).toBe("::ffff:102:304%en0");
  });
});

describe("isLoopbackHost: this machine, by address or by the name localhost (#474)", () => {
  test.each(["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1", "localhost", "LocalHost", "localhost."])("%s is loopback", (host) => {
    expect(isLoopbackHost(host)).toBe(true);
  });

  test.each(["", "10.0.0.1", "128.0.0.1", "::2", "irc.libera.chat", "localhost.example.org", "mylocalhost"])("%s is not", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});
