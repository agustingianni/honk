import { expect, test } from "bun:test";
import { isPublicAddress } from "./address.ts";
import { HOME, NONE } from "../net/testInterfaces.ts";

test("public IPv4 and IPv6 unicast addresses are allowed", () => {
  for (const ip of ["93.184.215.14", "1.1.1.1", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001:80b::200e"]) {
    expect(isPublicAddress(ip, NONE), ip).toBe(true);
  }
});

test("loopback, private, link-local and other internal IPv4 addresses are refused", () => {
  for (const ip of [
    "127.0.0.1",
    "127.255.255.254",
    "0.0.0.0",
    "10.0.0.1",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "169.254.169.254", // cloud metadata
    "100.64.0.1", // carrier-grade NAT
    "192.0.2.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
  ]) {
    expect(isPublicAddress(ip, NONE), ip).toBe(false);
  }
});

test("IPv6 forms of internal addresses, and IPv6 outside global unicast, are refused", () => {
  for (const ip of [
    "::1",
    "::",
    "::ffff:127.0.0.1", // IPv4-mapped
    "::ffff:7f00:1",
    "::127.0.0.1", // IPv4-compatible
    "64:ff9b::a9fe:a9fe", // NAT64 of 169.254.169.254
    "64:ff9b::7f00:1", // NAT64 of 127.0.0.1
    "64:ff9b::10.0.0.1",
    "64:ff9b:1::808:808", // local-use NAT64: set up by a site for its own network
    "fe80::1",
    "fe80::1%en0",
    "64:ff9b::808:808%en0", // a zone: only link-local addresses have one
    "::ffff:808:808%en0",
    "fc00::1",
    "fd00:ec2::254", // AWS metadata over IPv6
    "ff02::1",
    "2001:db8::1", // documentation
    "2002:7f00:1::1", // 6to4 of 127.0.0.1
    "2001:0:4136:e378::1", // Teredo
  ]) {
    expect(isPublicAddress(ip, NONE), ip).toBe(false);
  }
});

test("anything that is not an IP address is refused", () => {
  for (const text of ["", "localhost", "example.com", "127.1", "0x7f.0.0.1", "2130706433"]) {
    expect(isPublicAddress(text, NONE), text).toBe(false);
  }
});

test("IPv4-mapped and NAT64 addresses are checked by the IPv4 address they carry", () => {
  // On an IPv6-only network with DNS64, an IPv4-only host resolves to 64:ff9b::a.b.c.d.
  for (const ip of ["64:ff9b::8.8.8.8", "64:ff9b::5db8:d70e", "::ffff:8.8.8.8", "::ffff:5db8:d70e"]) {
    expect(isPublicAddress(ip, NONE), ip).toBe(true);
  }
  for (const ip of ["64:ff9b::", "::ffff:0:0", "::ffff:192.168.1.1", "64:ff9b::c0a8:101"]) {
    expect(isPublicAddress(ip, NONE), ip).toBe(false);
  }
});

test("this computer's own addresses, and others in the subnets of its interfaces, are refused even when global", () => {
  for (const ip of ["2a02:1:2:3::99", "2a02:1:2:3::5", "203.0.114.7", "203.0.114.9", "::ffff:203.0.114.7", "64:ff9b::cb00:7209"]) {
    expect(isPublicAddress(ip, HOME), ip).toBe(false);
  }
  for (const ip of ["2a02:1:2:4::5", "203.0.115.9", "64:ff9b::cb00:7309"]) {
    expect(isPublicAddress(ip, HOME), ip).toBe(true);
  }
});
