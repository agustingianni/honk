import { describe, expect, test } from "bun:test";
import { HOME, NONE } from "../../net/testInterfaces.ts";
import { refusal } from "./address.ts";

describe("refusal", () => {
  test("a private, loopback or link-local address is refused unless the LAN is allowed", () => {
    const hint = 'To allow those, add this to "dcc" in your config:\n  "allowLan": true';
    expect(refusal("192.168.1.1", 5000, false)).toBe(`192.168.1.1 is an address on a private network.\n${hint}`);
    expect(refusal("127.0.0.1", 5000, false)).toBe(`127.0.0.1 is this computer.\n${hint}`);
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

  test("an IPv4 address written as IPv6 is judged by the IPv4 address, in either spelling", () => {
    expect(refusal("::ffff:808:808", 5000, false, NONE)).toBeUndefined();
    expect(refusal("::ffff:c0a8:101", 5000, false, NONE)).toStartWith("::ffff:c0a8:101 is an address on a private network.");
  });

  test("NAT64 is refused, even of a public address: it can hide any IPv4 address", () => {
    expect(refusal("64:ff9b::808:808", 5000, true, NONE)).toBe("64:ff9b::808:808 is a reserved, multicast or tunnel address");
  });
});
