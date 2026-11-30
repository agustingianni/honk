import { describe, expect, test } from "bun:test";
import { mergeChannels, parseConnectArgs, resolvePort } from "./connectTarget.ts";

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
      tls: false,
      channels: ["#honk"],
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
