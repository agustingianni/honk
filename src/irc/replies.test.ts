import { describe, expect, test } from "bun:test";
import { defaultStsPath } from "../state.ts";
import { parseLine } from "./ircLine.ts";
import { TLS_HANDSHAKE_TIMEOUT } from "./protocol/certErrors.ts";
import {
  describeEnd,
  describeErrorReply,
  connectedText,
  describeStandardReply,
  forgotText,
  linkText,
  rememberText,
  formatDuration,
  ERROR_NUMERICS,
  namesLine,
  whoisDetail,
  whoisLines,
  whoLines,
  whoQuery,
  whoRow,
  whoxRow,
  WHOX_TOKEN,
  whowasEntries,
  whowasLines,
} from "./replies.ts";

const at = { host: "irc.example.org", port: 6697 };

describe("ERROR_NUMERICS", () => {
  test("names the numerics honk words, including the ones the old library did not know", () => {
    expect(ERROR_NUMERICS["474"]).toBe("err_bannedfromchan");
    for (const n of ["437", "438", "470", "477", "484", "486", "489", "716", "717"]) {
      expect(ERROR_NUMERICS[n]).toBeDefined();
    }
  });

  test("every numeric is a three-digit code, and no name is used twice", () => {
    const names = Object.values(ERROR_NUMERICS);
    expect(new Set(names).size).toBe(names.length);
    for (const code of Object.keys(ERROR_NUMERICS)) expect(code).toMatch(/^\d{3}$/);
  });
});

describe("describeErrorReply", () => {
  test.each([
    [
      "err_bannedfromchan",
      ["#x"],
      "Cannot join channel (+b)",
      "Can't join #x: you are banned from it.",
    ],
    [
      "err_badchannelkey",
      ["#x"],
      "Cannot join channel (+k)",
      "Can't join #x: it needs a key. Type /join #x <key>.",
    ],
    [
      "err_inviteonlychan",
      ["#x"],
      "",
      "Can't join #x: it is invite-only. Someone in it must /invite you.",
    ],
    [
      "err_needreggednick",
      ["#x"],
      "",
      "Can't join #x: you must be logged in to a registered account (SASL).",
    ],
    ["err_nicknameinuse", ["alice"], "Nickname is already in use", "The nick alice is taken."],
    ["err_nosuchnick", ["zed"], "No such nick/channel", "zed is not on this server."],
    [
      "err_chanoprivsneeded",
      ["#x"],
      "You're not channel operator",
      "You must be a channel operator in #x to do that.",
    ],
    ["err_usernotinchannel", ["bob", "#x"], "They aren't on that channel", "bob is not in #x."],
    [
      "err_nicktoofast",
      ["new"],
      "Nick change too fast. Please wait 30 seconds.",
      "Nick change too fast. Please wait 30 seconds.",
    ],
  ])("%s", (name, subject, text, want) => {
    expect(describeErrorReply(name, subject, text)).toBe(want);
  });

  test("a bare 'Cannot send to channel' isn't repeated, a real reason is kept", () => {
    expect(describeErrorReply("err_cannotsendtochan", ["#x"], "Cannot send to channel")).toBe(
      "Your message was not sent to #x.",
    );
    expect(describeErrorReply("err_cannotsendtochan", ["#x"], "Cannot send to channel (+m)")).toBe(
      "Your message was not sent to #x: Cannot send to channel (+m).",
    );
  });

  test("an unknown user mode is named when the server says which", () => {
    // InspIRCd: ":server 501 goose x :is not a recognised user mode."
    expect(
      describeErrorReply("err_umodeunknownflag", ["x"], "is not a recognised user mode."),
    ).toBe("The server does not know the user mode x.");
    expect(describeErrorReply("err_umodeunknownflag", [], "Unknown MODE flag")).toBe(
      "The server does not know that user mode.",
    );
  });

  test("a missing MOTD shows nothing", () => {
    expect(describeErrorReply("err_nomotd", [], "MOTD File is missing")).toBeNull();
  });

  test("an error with no wording of its own shows the server's text, never its raw name", () => {
    expect(describeErrorReply("err_dontcheat", ["X"], "Don't cheat")).toBe("X: Don't cheat");
    expect(describeErrorReply("err_somethingnew", [], "Something broke")).toBe("Something broke");
  });
});

/** A message of several lines, as honk joins them. */
const lines = (...rows: string[]) => rows.join("\n");

describe("describeEnd", () => {
  /** A rejected certificate: its code, the names it is for, and its fingerprint. */
  const certEnd = (code: string, names?: string[], fingerprint?: string) =>
    ({ why: "x", code, fatal: { code: "tls-failed", text: "x", ...(names ? { names } : {}), ...(fingerprint ? { fingerprint } : {}) } }) as const;

  test.each([
    [
      { why: "connect ECONNREFUSED", code: "ECONNREFUSED" },
      "irc.example.org:6697 refused the connection. Check the host and port.",
    ],
    [
      { why: "getaddrinfo ENOTFOUND", code: "ENOTFOUND" },
      "Could not find the host irc.example.org. Check the name and your network.",
    ],
    [{ why: "x", code: "ENETUNREACH" }, "Can't reach irc.example.org:6697. Check your network."],
    [
      { why: "connect timed out after 30 s", code: TLS_HANDSHAKE_TIMEOUT },
      "irc.example.org:6697 took the connection but did not finish the TLS handshake. Check the port, and that the server uses TLS on it.",
    ],
    [{ why: "odd socket error.", code: "EODD" }, "Connection problem with irc.example.org:6697: odd socket error."],
    [{ why: "ping timeout after 120 s" }, "The server stopped answering (ping timeout)."],
    [
      { why: "server said: Closing Link: x (Quit)" },
      "The server closed the connection: Closing Link: x (Quit).",
    ],
    [{ why: "something odd" }, "Connection problem with irc.example.org:6697: something odd."],
    [{ why: "connection closed by the server" }, null],
  ])("%o", (end, want) => {
    expect(describeEnd(end, at)).toBe(want);
  });

  test("a fatal end says that honk stopped, and what to do", () => {
    expect(describeEnd({ why: "banned", fatal: { code: "banned", text: "Closing Link: x (K-Lined)" } }, at)).toBe(
      "You are banned from this server: Closing Link: x (K-Lined).\nhonk stopped reconnecting.\nTo try again, type:\n  /connect",
    );
    expect(describeEnd({ why: "sasl", fatal: { code: "sasl-failed", numeric: "904", text: "failed" } }, at)).toBe(
      lines(
        "Login failed: the server rejected the account name or password.",
        "honk stopped reconnecting.",
        "Check the account and password in your config, then start honk again.",
      ),
    );
  });

  test("a refused SCRAM login says the account may have no SCRAM key (#376)", () => {
    expect(describeEnd({ why: "x", fatal: { code: "sasl-failed", numeric: "904", text: "failed", plainMayWork: true } }, at)).toBe(
      lines(
        "Login failed: the server rejected the account name or password.",
        "honk stopped reconnecting.",
        "Check the account and password in your config.",
        "If they are right, the server may have no SCRAM key for the account. To try PLAIN after SCRAM, add this to the server in your config:",
        '  "authMethod": "sasl"',
        "Then start honk again.",
      ),
    );
  });

  test("an aborted SASL login says why, and that honk stopped (#376)", () => {
    const text = "The server's SCRAM proof is wrong: it does not know your password, so it may not be the real server.";
    expect(describeEnd({ why: "x", fatal: { code: "sasl-aborted", text } }, at)).toBe(
      `Login failed: ${text}\nhonk stopped reconnecting.\nTo try again, type:\n  /connect`,
    );
  });

  test("advice that needs a config change says to start honk again: honk reads the config only when it starts", () => {
    expect(describeEnd({ why: "x", fatal: { code: "sasl-unavailable" } }, at)).toBe(
      lines(
        "Login failed: this server does not offer SASL login.",
        "honk stopped reconnecting.",
        "Remove the password from your config, or set authMethod, then start honk again.",
      ),
    );
    expect(describeEnd({ why: "x", fatal: { code: "sasl-mech-unavailable", wanted: "PLAIN", offered: ["EXTERNAL"] } }, at)).toBe(
      lines(
        "Login failed: honk asked to log in with SASL PLAIN, but this server only allows EXTERNAL.",
        "honk stopped reconnecting.",
        'Check authMethod in your config: "sasl" is SCRAM or PLAIN, "scram" is SCRAM-SHA-512 or SCRAM-SHA-256, "saslExternal" is EXTERNAL.',
        "Then start honk again.",
      ),
    );
    expect(describeEnd({ why: "x", fatal: { code: "sasl-mech-unavailable", wanted: "PLAIN", offered: [] } }, at)).toStartWith(
      "Login failed: honk asked to log in with SASL PLAIN, but this server does not say which SASL methods it allows.",
    );
    expect(describeEnd({ why: "x", fatal: { code: "password-refused", text: "x" } }, at)).toBe(
      lines("The server password is wrong.", "honk stopped reconnecting.", "Check serverPassword in your config, then start honk again."),
    );
  });

  test("a refused nick says how to try another, with a command the user can type", () => {
    const end = { why: "nick", fatal: { code: "nick-refused", numeric: "432", nick: "goose", text: "" } } as const;
    expect(describeEnd(end, { host: "irc.example.org", port: 6697 })).toBe(
      lines("The server refused the nick goose.", "honk stopped reconnecting.", "To try another nick, type:", "  /connect irc.example.org <nick>"),
    );
    // /connect reads an IPv6 host too (#320).
    expect(describeEnd(end, { host: "2001:db8::1", port: 6697 })).toBe(
      lines("The server refused the nick goose.", "honk stopped reconnecting.", "To try another nick, type:", "  /connect 2001:db8::1 <nick>"),
    );
  });

  test("a port without TLS says the command for plain text, and what it costs", () => {
    expect(describeEnd({ why: "x", fatal: { code: "no-tls" } }, { host: "irc.example.org", port: 7000 })).toBe(
      lines(
        "irc.example.org:7000 does not offer TLS.",
        "honk stopped reconnecting.",
        "Without TLS, anyone on the network path can read your messages. To connect anyway, type:",
        "  /connect -notls irc.example.org 7000",
        "Or add this to the server in your config, then start honk again:",
        '  "tls": false',
      ),
    );
    // /connect reads an IPv6 host too (#320).
    expect(describeEnd({ why: "x", fatal: { code: "no-tls" } }, { host: "2001:db8::1", port: 7000 })).toBe(
      lines(
        "[2001:db8::1]:7000 does not offer TLS.",
        "honk stopped reconnecting.",
        "Without TLS, anyone on the network path can read your messages. To connect anyway, type:",
        "  /connect -notls 2001:db8::1 7000",
        "Or add this to the server in your config, then start honk again:",
        '  "tls": false',
      ),
    );
  });

  test("a certificate for another host name says which names it is for", () => {
    const end = (names?: string[]) => certEnd("ERR_TLS_CERT_ALTNAME_INVALID", names);
    const where = { host: "irc.overthewire.org", port: 6697 };
    expect(describeEnd(end(["ircs.overthewire.org"]), where)).toBe(
      lines(
        "The TLS certificate of irc.overthewire.org:6697 was rejected: it is for ircs.overthewire.org, not irc.overthewire.org.",
        "honk stopped reconnecting.",
        "Check the host and port, then type:",
        "  /connect",
      ),
    );
    expect(describeEnd(end(["a.test", "b.test"]), where)).toContain("it is for a.test or b.test, not");
    expect(describeEnd(end(["a.test", "b.test", "c.test", "d.test", "e.test"]), where)).toContain(
      "it is for a.test, b.test, c.test or 2 more, not",
    );
    expect(describeEnd(end(["x".repeat(5000)]), where)).toContain(`it is for ${"x".repeat(100)}..., not`);
    expect(describeEnd(end(), where)).toContain("it is for a different host name.\nhonk stopped");
  });

  test("a certificate for another host name on a loopback host says how to set up an SSH tunnel (#474, #489)", () => {
    const fp = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
    const altname = (names?: string[]) => certEnd("ERR_TLS_CERT_ALTNAME_INVALID", names);
    /** ssh -D first, as it keeps the tunnel out of the config; then tlsServerName for ssh -L. */
    const tunnel = (to: string, name: string) => [
      `If this is an SSH tunnel${to}, use this instead, which keeps the full certificate check:`,
      "  ssh -D 1080 <your SSH host>",
      "Then add this to the server in your config:",
      `  "host": "${name}", "proxy": "socks5h://127.0.0.1:1080"`,
      "Or keep the tunnel, and add this to the server in your config, then start honk again:",
      `  "tlsServerName": "${name}"`,
    ];
    const check = ["honk stopped reconnecting.", "Check the host and port, then type:", "  /connect"];
    const loopback = { host: "127.0.0.1", port: 6697 };
    // The chain passed, so the certificate is the real one for the names it lists.
    expect(describeEnd(altname(["irc.libera.chat"]), loopback)).toBe(
      lines(
        "The TLS certificate of 127.0.0.1:6697 was rejected: it is for irc.libera.chat, not 127.0.0.1.",
        ...check,
        ...tunnel(" to irc.libera.chat", "irc.libera.chat"),
      ),
    );
    // The name is one it lists, not a wildcard: "*.libera.chat" can't be a host.
    expect(describeEnd(altname(["*.libera.chat", "libera.chat"]), { host: "::1", port: 6697 })).toEndWith(
      lines(...tunnel(" to *.libera.chat or libera.chat", "libera.chat")),
    );
    expect(describeEnd(altname(["*.libera.chat"]), loopback)).toEndWith(lines(...tunnel(" to *.libera.chat", "<the server's name>")));
    expect(describeEnd(altname(), { host: "localhost", port: 6697 })).toBe(
      lines(
        "The TLS certificate of localhost:6697 was rejected: it is for a different host name.",
        ...check,
        ...tunnel("", "<the server's name>"),
      ),
    );
    // No pin: a tunnel needs none, and a pin would skip the name check.
    const withFingerprint = describeEnd(certEnd("ERR_TLS_CERT_ALTNAME_INVALID", ["irc.libera.chat"], fp), loopback);
    expect(withFingerprint).not.toContain("/trust");
    expect(withFingerprint).not.toContain("tlsFingerprint");
    expect(withFingerprint).not.toContain(fp);
    // Through a proxy, a loopback host is the proxy's own machine, not a tunnel: today's message.
    const today = lines("The TLS certificate of 127.0.0.1:6697 was rejected: it is for irc.libera.chat, not 127.0.0.1.", ...check);
    expect(describeEnd(altname(["irc.libera.chat"]), loopback, { proxyHost: "127.0.0.1" })).toBe(today);
    // Other hosts, and other certificate errors, keep today's message.
    expect(describeEnd(altname(["irc.libera.chat"]), { host: "irc.example.org", port: 6697 })).toBe(
      lines("The TLS certificate of irc.example.org:6697 was rejected: it is for irc.libera.chat, not irc.example.org.", ...check),
    );
    expect(describeEnd(certEnd("CERT_HAS_EXPIRED"), loopback)).not.toContain("SSH");
  });

  test("a certificate for another name than tlsServerName names it, and offers no pin and no tunnel (#489)", () => {
    const loopback = { host: "127.0.0.1", port: 6697 };
    const o = { serverName: "irc.libera.chat" };
    const fix = ["honk stopped reconnecting.", 'Check "tlsServerName" in your config, then start honk again.'];
    expect(describeEnd(certEnd("ERR_TLS_CERT_ALTNAME_INVALID", ["evil.example"]), loopback, o)).toBe(
      lines("The TLS certificate of 127.0.0.1:6697 was rejected: it is for evil.example, not irc.libera.chat (tlsServerName).", ...fix),
    );
    expect(describeEnd(certEnd("ERR_TLS_CERT_ALTNAME_INVALID"), loopback, o)).toBe(
      lines("The TLS certificate of 127.0.0.1:6697 was rejected: it is not for irc.libera.chat (tlsServerName).", ...fix),
    );
    // Other errors are not about the name: a self-signed certificate still gets its /trust offer (#180).
    const selfSigned = { why: "x", code: "DEPTH_ZERO_SELF_SIGNED_CERT", fatal: { code: "tls-failed", text: "x", pinnable: true } } as const;
    expect(describeEnd(selfSigned, loopback, o)).toBe(describeEnd(selfSigned, loopback));
    expect(describeEnd(selfSigned, loopback, o)).toContain("/trust <fingerprint>");
  });

  test("a password without TLS says what to set (#153)", () => {
    expect(describeEnd({ why: "x", fatal: { code: "plaintext-password", address: "203.0.113.5" } }, at)).toBe(
      lines(
        "Not logging in to irc.example.org:6697 (203.0.113.5): without TLS, your password would go out in plain text.",
        "Turn TLS on, or add this to the server in your config, then start honk again:",
        '  "allowPlaintextPassword": true',
      ),
    );
    // A host that is the address already is not named twice.
    expect(describeEnd({ why: "x", fatal: { code: "plaintext-password", address: "203.0.113.5" } }, { host: "203.0.113.5", port: 6667 })).toStartWith(
      "Not logging in to 203.0.113.5:6667: without TLS",
    );
    // A server that never answered CAP (ircd 2.11): honk could not ask it about TLS.
    expect(describeEnd({ why: "x", fatal: { code: "plaintext-password", address: "203.0.113.5", noCap: true } }, at)).toBe(
      lines(
        "Not logging in to irc.example.org:6697 (203.0.113.5): the server did not answer CAP, so honk can't tell if it offers TLS, and without TLS your password would go out in plain text.",
        "Turn TLS on, or add this to the server in your config, then start honk again:",
        '  "allowPlaintextPassword": true',
      ),
    );
  });

  describe("a password held behind a proxy on this machine, to a loopback host (#475)", () => {
    const held = { why: "x", fatal: { code: "plaintext-password", address: "" } } as const;
    const sshD = (host: string) =>
      lines(
        `Not logging in to ${host}:6667: without TLS, your password would go out in plain text.`,
        `Through a proxy on this machine, such as ssh -D, ${host} is the far machine's own loopback, so the password stays inside the tunnel unless the proxy sends it on in plain text.`,
        "Turn TLS on, or, if it does not, add this to the server in your config, then start honk again:",
        '  "allowPlaintextPassword": true',
      );
    const today = (host: string) =>
      lines(
        `Not logging in to ${host}:6667: without TLS, your password would go out in plain text.`,
        "Turn TLS on, or add this to the server in your config, then start honk again:",
        '  "allowPlaintextPassword": true',
      );

    test.each([
      ["127.0.0.1", "localhost", sshD],
      ["::1", "127.0.0.1", sshD],
      ["127.0.0.1", "irc.example.org", today],
      ["10.0.0.1", "localhost", today],
      [undefined, "localhost", today],
    ])("proxy %p, server %p", (proxyHost, host, text) => {
      expect(describeEnd(held, { host, port: 6667 }, { proxyHost })).toBe(text(host));
    });
  });

  test("the STS advice names the host as the file keeps it", () => {
    const end = { why: "tls", code: "CERT_HAS_EXPIRED", fatal: { code: "tls-failed" as const, text: "x", stsUntil: Date.UTC(2026, 11, 7) } };
    expect(describeEnd(end, { host: "IRC.Example.Org.", port: 6697 })).toContain(`remove "irc.example.org" from`);
  });

  test("a rejected certificate on a host with an STS policy says why honk used TLS, and how to stop it", () => {
    const end = { why: "tls", code: "CERT_HAS_EXPIRED", fatal: { code: "tls-failed" as const, text: "x", stsUntil: Date.UTC(2026, 11, 7) } };
    expect(describeEnd(end, at)).toBe(
      lines(
        "The TLS certificate of irc.example.org:6697 was rejected: it has expired.",
        "honk stopped reconnecting.",
        "honk uses TLS for irc.example.org because the server asked for it (STS) until 2026-12-07, and won't fall back to plain text.",
        `To stop that, remove "irc.example.org" from ${defaultStsPath()}, then type:`,
        "  /connect",
      ),
    );
  });

  test("a server's text never makes a new line in honk's message: a fake command line can't hide in it", () => {
    const fake = "irc.libera.chat\n  /trust 00:11\r\nthere";
    const names = describeEnd(certEnd("ERR_TLS_CERT_ALTNAME_INVALID", [fake]), at)!;
    expect(names.split("\n")[0]).toBe(
      "The TLS certificate of irc.example.org:6697 was rejected: it is for irc.libera.chat   /trust 00:11 there, not irc.example.org.",
    );
    expect(describeEnd({ why: "banned", fatal: { code: "banned", text: "K-lined\nfor spam" } }, at)!.split("\n")[0]).toBe(
      "You are banned from this server: K-lined for spam.",
    );
    expect(describeEnd({ why: "server said: bye\r\nnow" }, at)).toBe("The server closed the connection: bye now.");
    expect(describeErrorReply("err_unknown", ["#honk"], "no\nway")).toBe("#honk: no way");
  });

  test("a rejected certificate names the reason in words, and an unknown code is still shown", () => {
    const cert = (code: string) => describeEnd({ why: "tls", code, fatal: { code: "tls-failed", text: code } }, at);
    expect(cert("CERT_HAS_EXPIRED")).toBe(
      lines(
        "The TLS certificate of irc.example.org:6697 was rejected: it has expired.",
        "honk stopped reconnecting.",
        "Check the host and port, then type:",
        "  /connect",
      ),
    );
    expect(cert("ODD_CODE")).toContain("rejected: the check failed (ODD_CODE).");
  });

  test.each([
    ["INVALID_PURPOSE", "it is not made for a server"],
    ["PATH_LENGTH_EXCEEDED", "its chain has more authorities than its root allows"],
    ["CERT_SIGNATURE_FAILURE", "its signature does not match its content"],
  ])("a %s certificate is built wrong: only the server's operator can fix it", (code, reason) => {
    expect(describeEnd(certEnd(code), at)).toBe(
      lines(
        `The TLS certificate of irc.example.org:6697 was rejected: ${reason}.`,
        "honk stopped reconnecting.",
        "The certificate is built wrong, and only whoever runs the server can fix it. To try again, type:",
        "  /connect",
      ),
    );
  });
});

describe("connectedText", () => {
  test("puts an IPv6 host in brackets, so host and port read apart (#320)", () => {
    expect(connectedText({ host: "2001:db8::1", port: 6697, how: "TLS", nick: "goose", refused: undefined })).toBe(
      "Connected to [2001:db8::1]:6697 (TLS) as goose.",
    );
    expect(connectedText({ host: "irc.example.org", port: 6697, how: "TLS", nick: "goose", refused: undefined })).toBe(
      "Connected to irc.example.org:6697 (TLS) as goose.",
    );
  });
});

describe("forgotText", () => {
  test("says how to add the server again, an IPv6 host too (#320)", () => {
    expect(forgotText("irc.example.org")).toBe(lines("honk forgot irc.example.org.", "To add it again, type:", "  /connect irc.example.org"));
    expect(forgotText("2001:db8::1")).toBe(lines("honk forgot 2001:db8::1.", "To add it again, type:", "  /connect 2001:db8::1"));
  });
});

describe("rememberText and linkText", () => {
  test("put /save and /close on lines of their own", () => {
    expect(rememberText("irc.example.org")).toBe(
      lines("honk will remember irc.example.org and connect to it at the next start.", "To keep it in your config file, type:", "  /save", "To forget it, type this here:", "  /close"),
    );
    expect(linkText("irc.example.org")).toBe(
      lines("honk will not open irc.example.org at the next start: it came from a link.", "To keep it in your config file, type:", "  /save"),
    );
  });
});

describe("whoisLines", () => {
  test("one fact per line", () => {
    expect(
      whoisLines({
        nick: "alice",
        username: "~alice",
        host: "example.org",
        realname: "Alice Liddell",
        channels: ["@#honk", "#rust"],
        server: "irc.example.org",
        serverInfo: "Example",
        idle: 300,
        away: "Gone fishing",
      }),
    ).toEqual([
      "alice is ~alice@example.org (Alice Liddell)",
      "alice is in @#honk #rust",
      "alice is on irc.example.org (Example)",
      "alice has been idle 5 minutes",
      "alice is away: Gone fishing",
    ]);
  });

  test("a real name equal to the nick is not repeated", () => {
    expect(whoisLines({ nick: "bob", username: "bob", host: "h", realname: "bob" })).toEqual([
      "bob is bob@h",
    ]);
  });
});

describe("WHO, WHOWAS and NAMES (#365)", () => {
  test("a 352 gives the nick, its channel mode, away and IRC operator", () => {
    const row = (flags: string, last = "0 Alice Liddell") =>
      whoRow(["#honk", "~a", "a.example.org", "irc.example.org", "alice", flags, last], "~&@%+");
    expect(row("H@")).toEqual({
      channel: "#honk",
      nick: "alice",
      username: "~a",
      host: "a.example.org",
      realname: "Alice Liddell",
      prefix: "@",
      away: false,
      operator: false,
      bot: false,
    });
    expect(row("G*+")).toMatchObject({ prefix: "+", away: true, operator: true });
    // multi-prefix gives all the modes: the highest shows, as in the user list.
    expect(row("H+@")).toMatchObject({ prefix: "@" });
    // "B" (a bot, on some servers) is not a channel mode.
    expect(row("HB")).toMatchObject({ prefix: "", away: false, bot: false });
    expect(row("H", "0")).toMatchObject({ realname: "" });
  });

  test("with BOT=B in ISUPPORT, a B in the flags marks a bot (#189)", () => {
    const row = (flags: string) => whoRow(["#honk", "~c", "c.host", "s", "ci", flags, "0 CI"], "@+", "B");
    expect(row("HB")).toMatchObject({ bot: true, away: false });
    expect(row("GB@")).toMatchObject({ bot: true, away: true, prefix: "@" });
    expect(row("H@")).toMatchObject({ bot: false });
  });

  test("a 354 with honk's token gives the same row as a 352; another token gives none (#189)", () => {
    expect(whoQuery("#honk", true)).toEqual(["#honk", `%tcuhnfar,${WHOX_TOKEN}`]);
    expect(whoQuery("#honk", false)).toEqual(["#honk"]);
    const args = [WHOX_TOKEN, "#honk", "~a", "a.host", "alice", "G@B", "aliceacct", "Alice Liddell"];
    expect(whoxRow(args, "@+", "B")).toEqual({
      channel: "#honk",
      nick: "alice",
      username: "~a",
      host: "a.host",
      realname: "Alice Liddell",
      prefix: "@",
      away: true,
      operator: false,
      bot: true,
    });
    expect(whoxRow(["7", ...args.slice(1)], "@+")).toBeUndefined();
  });

  test("a WHO reply counts the people, then one line each", () => {
    const rows = [
      whoRow(["#honk", "~a", "a.host", "s", "alice", "H@", "0 Alice"], "@+"),
      whoRow(["#honk", "bob", "b.host", "s", "bob", "G*", "0 bob"], "@+"),
    ];
    expect(whoLines("#honk", rows)).toEqual([
      "#honk: 2 people",
      "@alice is ~a@a.host (Alice)",
      "bob is bob@b.host, away, an IRC operator",
    ]);
    expect(whoLines("bob", rows.slice(1))[0]).toBe("bob: 1 person");
    // "/who alice": the row names one of her channels, so her mode there does not show.
    expect(whoLines("alice", rows.slice(0, 1))[1]).toBe("alice is ~a@a.host (Alice)");
    expect(whoLines("*.example.org", [])).toEqual(["No one matches *.example.org."]);
  });

  test("a WHOWAS reply is a line per time the nick was seen", () => {
    const bob = { nick: "bob", username: "~bob", host: "example.org", realname: "Bob Smith" };
    expect(
      whowasLines("bob", [
        { ...bob, server: "irc.libera.chat", serverInfo: "Mon Dec 1 10:00:00 2025", account: "bobby" },
        { ...bob, realname: "bob", server: "irc.example.org", serverInfo: "Example network" },
      ]),
    ).toEqual([
      "bob was ~bob@example.org (Bob Smith) on irc.libera.chat (2025-12-01 10:00, server time)",
      "bob was logged in as bobby",
      // Not a time honk knows: the server's text as it is.
      "bob was ~bob@example.org on irc.example.org (Example network)",
    ]);
    expect(whowasLines("bob", [])).toEqual(["The server has no record of bob."]);
  });

  test("a WHOWAS reply's 312 and 330 add to the 314 before them", () => {
    expect(
      whowasEntries([
        ["314", "bob", "~bob", "example.org", "*", "Bob Smith"],
        ["312", "bob", "irc.libera.chat", "Mon Dec 1 2025"],
        ["330", "bob", "bobby", "was logged in as"],
        ["314", "bob", "~b", "old.example.org", "*", "Bob"],
      ]),
    ).toEqual([
      { nick: "bob", username: "~bob", host: "example.org", realname: "Bob Smith", server: "irc.libera.chat", serverInfo: "Mon Dec 1 2025", account: "bobby" },
      { nick: "bob", username: "~b", host: "old.example.org", realname: "Bob" },
    ]);
    // A 312 with no 314 before it has no entry to go to.
    expect(whowasEntries([["312", "bob", "irc.libera.chat", "x"]])).toEqual([]);
  });

  test("a NAMES reply is one line with the count", () => {
    expect(namesLine("#honk", [{ prefix: "@", nick: "alice" }, { prefix: "", nick: "bob" }])).toBe("#honk (2): @alice bob");
    expect(namesLine("#honk", [])).toBe("The server shows no one in #honk.");
  });
});

describe("whoisDetail", () => {
  // The params after your nick, from a real line. Captured from the dev/lab servers
  // (Solanum, InspIRCd 4, UnrealIRCd 6, Ergo 2.19), or written from their sources.
  const detail = (line: string) => {
    const { command, params } = parseLine(line);
    return whoisDetail(command, params);
  };

  test("Solanum", () => {
    expect(detail("330 bob bobacct :is logged in as")).toBe("bob is logged in as bobacct");
    expect(detail("671 bob :is using a secure connection [TLSv1.3, TLS_AES_256_GCM_SHA384]")).toBe(
      "bob uses a secure connection",
    );
    expect(detail("276 bob :has client certificate fingerprint SPKI:SHA2-256:370ed63c")).toBe(
      "bob's certificate fingerprint: SPKI:SHA2-256:370ed63c",
    );
    expect(detail("338 bob 172.18.0.1 :actually using host")).toBe("bob connects from 172.18.0.1");
    // Only the text: it shows as it came, not as an address.
    expect(detail("338 bob :is actually using host 192.0.2.1")).toBe("bob is actually using host 192.0.2.1");
  });

  test("InspIRCd", () => {
    expect(detail("338 bob bob@172.18.0.1 172.18.0.1 :is connecting from")).toBe(
      "bob connects from bob@172.18.0.1",
    );
    expect(detail("671 bob :is using a secure connection")).toBe("bob uses a secure connection");
    expect(detail("276 bob :has client certificate fingerprint 340b8a73")).toBe(
      "bob's certificate fingerprint: 340b8a73",
    );
    expect(detail("335 bob :is a bot")).toBe("bob is a bot");
    expect(detail("320 bob :is a Network Service")).toBe("bob is a Network Service");
  });

  test("UnrealIRCd", () => {
    expect(detail("378 bob :is connecting from *@172.18.0.1 172.18.0.1")).toBe("bob connects from 172.18.0.1");
    expect(detail("671 bob :is using a Secure Connection [TLSv1.3/X25519/TLS_CHACHA20_POLY1305_SHA256]")).toBe(
      "bob uses a secure connection",
    );
    expect(detail("276 bob :has client certificate fingerprint 340b8a73")).toBe(
      "bob's certificate fingerprint: 340b8a73",
    );
    expect(detail("335 bob :is a \x02Bot\x02 on Unreal Lab")).toBe("bob is a bot");
    expect(detail("307 bob :is identified for this nick")).toBe("bob has identified for this nick");
    expect(detail("379 bob :is using modes +iwxzB")).toBe("bob is using modes +iwxzB");
  });

  test("Ergo", () => {
    expect(detail("330 bob bobacct :is logged in as")).toBe("bob is logged in as bobacct");
    expect(detail("338 bob ~u@172.18.0.1 172.18.0.1 :Actual user@host, Actual IP")).toBe(
      "bob connects from ~u@172.18.0.1",
    );
    expect(detail("338 bob ~u@host.example 172.18.0.1 :Actual user@host, Actual IP")).toBe(
      "bob connects from ~u@host.example 172.18.0.1",
    );
    expect(detail("335 bob :is a Bot on HonkLab")).toBe("bob is a bot");
    expect(detail("276 bob :has client certificate fingerprint 340b8a73")).toBe(
      "bob's certificate fingerprint: 340b8a73",
    );
  });
});

test("formatDuration", () => {
  expect([1, 59, 60, 3_600, 7_200, 86_400 * 3].map(formatDuration)).toEqual([
    "1 second",
    "59 seconds",
    "1 minute",
    "1 hour",
    "2 hours",
    "3 days",
  ]);
});

test("describeStandardReply", () => {
  expect(describeStandardReply("CHATHISTORY", "Messages could not be retrieved")).toBe(
    "Could not load history: Messages could not be retrieved.",
  );
  expect(describeStandardReply("MARKREAD", "Internal error")).toBe(
    "Could not save your read position: Internal error.",
  );
  expect(describeStandardReply("SOMETHING", "It went wrong.")).toBe("It went wrong.");
});
