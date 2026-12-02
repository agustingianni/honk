import { describe, expect, test } from "bun:test";
import { hostPort, mergeChannels, parseConnectArgs, resolvePort } from "./connectTarget.ts";

const parse = (line: string) => parseConnectArgs(line.split(" "));

describe("parseConnectArgs", () => {
  test("a host alone", () => {
    expect(parse("ircs.overthewire.org")).toEqual({ host: "ircs.overthewire.org", channels: [] });
  });

  test("the old form: host, port, nick", () => {
    expect(parse("irc.libera.chat 6697 alex")).toEqual({
      host: "irc.libera.chat",
      port: 6697,
      nick: "alex",
      channels: [],
    });
    expect(parse("irc.libera.chat alex")).toEqual({ host: "irc.libera.chat", nick: "alex", channels: [] });
    expect(parse("irc.libera.chat:+7000 alex")).toEqual({
      host: "irc.libera.chat",
      port: 7000,
      tls: true,
      nick: "alex",
      channels: [],
    });
  });

  test("the irssi style that the OverTheWire page shows", () => {
    expect(parse("-ssl ircs.overthewire.org 6697")).toEqual({
      host: "ircs.overthewire.org",
      port: 6697,
      tls: true,
      channels: [],
    });
    expect(parse("-tls irc.example.org 7000")).toMatchObject({ port: 7000, tls: true });
    expect(parse("-notls irc.example.org")).toMatchObject({ tls: false });
  });

  test("host/port, the WeeChat and HexChat style", () => {
    expect(parse("irc.libera.chat/6697")).toMatchObject({ host: "irc.libera.chat", port: 6697 });
    expect(parse("irc.libera.chat/+7000")).toMatchObject({ port: 7000, tls: true });
  });

  test("channels anywhere after /connect", () => {
    expect(parse("ircs.overthewire.org #wargames")).toEqual({
      host: "ircs.overthewire.org",
      channels: ["#wargames"],
    });
    expect(parse("#a irc.example.org 6667 alex &b #a")).toEqual({
      host: "irc.example.org",
      port: 6667,
      nick: "alex",
      channels: ["#a", "&b"],
    });
  });

  test("URLs", () => {
    expect(parse("ircs://ircs.overthewire.org/#wargames")).toEqual({
      host: "ircs.overthewire.org",
      tls: true,
      channels: ["#wargames"],
    });
    expect(parse("ircs://alex@irc.oftc.net:9999/#oftc,asahi-dev")).toEqual({
      host: "irc.oftc.net",
      port: 9999,
      tls: true,
      nick: "alex",
      channels: ["#oftc", "#asahi-dev"],
    });
    expect(parse("irc://irc.example.org/%23honk,needkey?secret")).toEqual({
      host: "irc.example.org",
      plainIfNew: true,
      channels: ["#honk"],
      keys: { "#honk": "secret" },
    });
    expect(parse("ircs://irc.libera.chat:6697")).toEqual({
      host: "irc.libera.chat",
      port: 6697,
      tls: true,
      channels: [],
    });
    expect(parse("irc://irc.example.org/alice,isnick")).toMatchObject({ channels: [] });
    expect(parse("IRCS://irc.libera.chat/ alex #more")).toMatchObject({ nick: "alex", channels: ["#more"] });
  });

  test("the text after ? in a URL is the key of its first channel, as in JOIN #a,#b key", () => {
    expect(parse("irc://irc.example.org/#secret?key123")).toEqual({
      host: "irc.example.org",
      plainIfNew: true,
      channels: ["#secret"],
      keys: { "#secret": "key123" },
    });
    expect(parse("ircs://irc.example.org/secret,#open?k%40y")).toMatchObject({
      channels: ["#secret", "#open"],
      keys: { "#secret": "k@y" },
    });
    // No channel, or an empty key: no key.
    expect(parse("ircs://irc.example.org/?key123")).not.toHaveProperty("keys");
    expect(parse("ircs://irc.example.org/#honk?")).not.toHaveProperty("keys");
    expect(parse("irc://irc.example.org/alice,isnick?key123")).not.toHaveProperty("keys");
  });

  test("says what is wrong, never takes a flag or a bad port as the host", () => {
    expect(parse("-sssl ircs.overthewire.org")).toBe("Unknown option -sssl.");
    expect(parse("irc.example.org:99999")).toBe("Invalid port: 99999");
    expect(parse("irc.example.org 0")).toBe("Invalid port: 0");
    expect(parse("ircs://irc.example.org:abc")).toBe("Invalid port: abc");
    expect(parse("ircs:///#honk")).toBe("No host in ircs:///#honk.");
    expect(parse("#honk")).toBe("Which server? Give its host first.");
    expect(parse("+6697 irc.example.org")).toBe("Which server? Give its host first.");
    expect(parse("irc.example.org 6697 7000")).toBe("Did not expect 7000: the port is 6697.");
    expect(parse("irc.example.org:6697:x")).toBe("Invalid port: 6697:x");
    expect(parse("irc.example.org alex bob")).toBe("Did not expect bob.");
  });

  test("a link with a control or invisible character in its channel, key, nick or host is refused", () => {
    // ESC (an OSC 52 clipboard write), CR LF, DEL, a C1 control, U+202E RIGHT-TO-LEFT
    // OVERRIDE, and invisible ones that make a look-alike name: U+200B ZERO WIDTH SPACE,
    // U+2060 WORD JOINER, U+00AD SOFT HYPHEN, U+3164 HANGUL FILLER, and U+E0041, a tag
    // character that hides ASCII text.
    const bad = ["%1B%5D52%3Bc%3BaGk%3D%07x", "#ok,%23bad%0D%0AQUIT", "#a%7F", "#a%C2%9B", "#gpj%E2%80%AEexe"];
    bad.push("#li%E2%80%8Bbera", "#a%E2%81%A0b", "#a%C2%ADb", "#%E3%85%A4", "#a%F3%A0%81%81");
    for (const channels of bad) {
      expect(parse(`ircs://irc.libera.chat/${channels}`)).toBe("The link's channel has a control or invisible character.");
    }
    expect(parse("ircs://irc.libera.chat/#honk?k%1Bey")).toBe("The link's key has a control or invisible character.");
    expect(parse("ircs://al\x1bex@irc.libera.chat/#honk")).toBe("The link's nick has a control or invisible character.");
    expect(parse("ircs://irc.libera\u202e.chat/#honk")).toBe("The link's host has a control or invisible character.");
    // Other Unicode is fine.
    expect(parse("ircs://irc.libera.chat/#caf%C3%A9?cl%C3%A9")).toMatchObject({
      channels: ["#caf\u00e9"],
      keys: { "#caf\u00e9": "cl\u00e9" },
    });
  });

  test("a link with a space in its channel, key, nick or host is refused (#471)", () => {
    // No IRC name has a space (RFC 2812), so a link with one is a split or a made-up name.
    // One word each: a link handler passes the link as one argument, spaces and all.
    const one = (link: string) => parseConnectArgs([link]);
    expect(one("ircs://a/#x --config /tmp/evil.json")).toBe("The link's channel has a space.");
    expect(one("ircs://a/#x%20y")).toBe("The link's channel has a space.");
    expect(one("ircs://a/#ok,#x%20y")).toBe("The link's channel has a space.");
    // U+00A0 NO-BREAK SPACE and U+3000 IDEOGRAPHIC SPACE look like a space too.
    expect(one("ircs://a/#x%C2%A0y")).toBe("The link's channel has a space.");
    expect(one("ircs://a/#x%E3%80%80y")).toBe("The link's channel has a space.");
    expect(one("ircs://a/#honk?my%20key")).toBe("The link's key has a space.");
    expect(one("ircs://al ex@a/#honk")).toBe("The link's nick has a space.");
    expect(one("ircs://evil.example --config x/#y")).toBe("The link's host has a space.");
    // The nick and the host are %-encoded in a URL too.
    expect(one("ircs://al%20ex@a/#honk")).toBe("The link's nick has a space.");
    expect(one("ircs://evil%20x/#y")).toBe("The link's host has a space.");
  });

  test("a link with a comma in a channel or key is refused: JOIN would read two (#471)", () => {
    const one = (link: string) => parseConnectArgs([link]);
    // "JOIN #x,0" makes many servers part you from every channel.
    expect(one("ircs://a/#x%2C0")).toBe("The link's channel has a comma.");
    expect(one("ircs://a/#a%2C%23b")).toBe("The link's channel has a comma.");
    expect(one("ircs://a/#honk?k%2Cey")).toBe("The link's key has a comma.");
    // A comma between channels still lists them.
    expect(one("ircs://a/#a,#b")).toMatchObject({ channels: ["#a", "#b"] });
  });
});

describe("parseConnectArgs: IPv6 hosts (#320)", () => {
  test("a bare address with more than one colon is the host, with no port", () => {
    expect(parse("2001:db8::1")).toEqual({ host: "2001:db8::1", channels: [] });
    expect(parse("::1")).toEqual({ host: "::1", channels: [] });
  });

  test("a bracketed address can carry a port, in the forms a host name can", () => {
    expect(parse("[::1]:6697")).toEqual({ host: "::1", port: 6697, channels: [] });
    expect(parse("[2001:db8::1]/+7000 alex")).toEqual({ host: "2001:db8::1", port: 7000, tls: true, nick: "alex", channels: [] });
    expect(parse("[2001:db8::1]")).toEqual({ host: "2001:db8::1", channels: [] });
  });

  test("hostPort writes an endpoint that /connect reads back", () => {
    expect(hostPort("2001:db8::1", 7000)).toBe("[2001:db8::1]:7000");
    expect(hostPort("irc.example.org", 7000)).toBe("irc.example.org:7000");
    expect(parse(hostPort("2001:db8::1", 7000))).toEqual({ host: "2001:db8::1", port: 7000, channels: [] });
  });

  test("a URL names an IPv6 host in brackets", () => {
    expect(parse("ircs://[::1]:6697/")).toEqual({ host: "::1", port: 6697, tls: true, channels: [] });
    expect(parse("irc://alex@[2001:db8::1]/#honk")).toEqual({
      host: "2001:db8::1",
      plainIfNew: true,
      nick: "alex",
      channels: ["#honk"],
    });
    expect(parse("ircs://[2001:db8::1]")).toEqual({ host: "2001:db8::1", tls: true, channels: [] });
    // RFC 6874 writes the zone's "%" as "%25" in a URL.
    expect(parse("ircs://[fe80::1%25en0]/")).toEqual({ host: "fe80::1%en0", tls: true, channels: [] });
    // A number zone is not decoded as "%11", a control character (#471).
    expect(parse("ircs://[fe80::1%2511]/")).toEqual({ host: "fe80::1%11", tls: true, channels: [] });
  });

  test("says what is wrong with a bracketed host", () => {
    const notIPv6 = (w: string) => `${w} is not an IPv6 address in brackets, such as [2001:db8::1]:6697.`;
    expect(parse("[::1")).toBe(notIPv6("[::1"));
    expect(parse("[irc.example.org]:6697")).toBe(notIPv6("[irc.example.org]:6697"));
    expect(parse("[::1]x")).toBe(notIPv6("[::1]x"));
    expect(parse("[::1]:99999")).toBe("Invalid port: 99999");
    expect(parse("[::1]:")).toBe("Invalid port: ");
    expect(parse("ircs://[::1/")).toBe(notIPv6("[::1"));
    expect(parse("ircs://[irc.example.org]:6697/")).toBe(notIPv6("[irc.example.org]:6697"));
    expect(parse("ircs://[::1]6697/")).toBe(notIPv6("[::1]6697"));
    expect(parse("ircs://[::1]x")).toBe(notIPv6("[::1]x"));
  });
});

describe("parseConnectArgs: -fingerprint (#180)", () => {
  const pin = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";

  test("takes the next word, in the form openssl prints or as plain hex", () => {
    expect(parse(`bnc.home.example +6697 -fingerprint ${pin}`)).toEqual({
      host: "bnc.home.example",
      port: 6697,
      tls: true,
      fingerprint: pin,
      channels: [],
    });
    expect(parse(`-fingerprint ${pin.replaceAll(":", "").toLowerCase()} bnc.home.example`)).toMatchObject({ fingerprint: pin });
  });

  test("says what is wrong with a missing or bad value, or a pin without TLS", () => {
    expect(parse("bnc.home.example -fingerprint")).toBe("-fingerprint needs the server's SHA-256 fingerprint after it.");
    expect(parse("bnc.home.example -fingerprint abc")).toBe(
      'abc is not a SHA-256 fingerprint, such as "6C:BA:6D:...:F2:A2" (64 hex digits).',
    );
    const noTls = "-fingerprint needs TLS: leave out -notls, or give a TLS port such as +6697.";
    expect(parse(`-notls bnc.home.example -fingerprint ${pin}`)).toBe(noTls);
    expect(parse(`bnc.home.example 6667 -fingerprint ${pin}`)).toBe(noTls);
  });
});

describe("resolvePort", () => {
  test("TLS on any port but 6667, unless told otherwise; 6697 when no port is given", () => {
    expect(resolvePort({})).toEqual({ port: 6697, tls: true });
    expect(resolvePort({ port: 6697 })).toEqual({ port: 6697, tls: true });
    expect(resolvePort({ port: 7000 })).toEqual({ port: 7000, tls: true });
    expect(resolvePort({ port: 7000, tls: false })).toEqual({ port: 7000, tls: false });
    expect(resolvePort({ port: 6667 })).toEqual({ port: 6667, tls: false });
    expect(resolvePort({ port: 6667, tls: true })).toEqual({ port: 6667, tls: true });
    expect(resolvePort({ port: 7000, tls: true })).toEqual({ port: 7000, tls: true });
    expect(resolvePort({ tls: false })).toEqual({ port: 6667, tls: false });
    expect(resolvePort({ tls: true })).toEqual({ port: 6697, tls: true });
  });
});

describe("mergeChannels", () => {
  test("keeps the first spelling of a channel, ignoring case", () => {
    expect(mergeChannels(["#Rust", "#a"], ["#rust", "#b", "#B"])).toEqual(["#Rust", "#a", "#b"]);
    expect(mergeChannels(undefined, ["#a"])).toEqual(["#a"]);
  });
});
