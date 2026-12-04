import { describe, expect, test } from "bun:test";
import { linkOpener, safeLinkUrl } from "./openUrl.ts";

const DESKTOP = { DISPLAY: ":0" };

/** The opener for `platform` and `env`, and the commands it ran. */
function opener(
  platform: NodeJS.Platform,
  env: Record<string, string> = DESKTOP,
  command?: string[] | false,
) {
  const calls: string[][] = [];
  const open = linkOpener(command, {
    platform,
    env,
    spawn: async (cmd) => {
      calls.push(cmd);
      return 0;
    },
  });
  return { calls, open };
}

test("a link opens with open on macOS and xdg-open on Linux", () => {
  const mac = opener("darwin", {});
  mac.open!("https://example.com/a?b=1");
  expect(mac.calls).toEqual([["/usr/bin/open", "https://example.com/a?b=1"]]);

  const linux = opener("linux", { WAYLAND_DISPLAY: "wayland-0" });
  linux.open!("http://example.com");
  expect(linux.calls).toEqual([["xdg-open", "http://example.com/"]]);
});

test("only safe URLs reach the command", () => {
  const { calls, open } = opener("linux");
  open!("file:///etc/passwd");
  open!("https://example.com/?q\\040--proxy-server=evil.example:8080");
  expect(calls).toEqual([
    ["xdg-open", "https://example.com/?q%5C040--proxy-server=evil.example:8080"],
  ]);
});

test("there is no opener over SSH, without a display, or on an unknown platform", () => {
  expect(opener("linux", { ...DESKTOP, SSH_CONNECTION: "1.2.3.4 5 6.7.8.9 22" }).open).toBeUndefined();
  expect(opener("darwin", { SSH_TTY: "/dev/ttys001" }).open).toBeUndefined();
  expect(opener("linux", {}).open).toBeUndefined();
  expect(opener("win32").open).toBeUndefined();
});

test("a linkCommand runs with the safe URL as one more word, on any platform and over SSH", () => {
  const safari = ["/usr/bin/open", "-a", "Safari"];
  const mac = opener("darwin", {}, safari);
  mac.open!("https://example.com/a b");
  expect(mac.calls).toEqual([["/usr/bin/open", "-a", "Safari", "https://example.com/a%20b"]]);

  // You chose the command, so honk does not second-guess where it runs.
  for (const [platform, env] of [
    ["linux", { SSH_TTY: "/dev/pts/1" }],
    ["linux", {}],
    ["win32", {}],
  ] as const) {
    const { calls, open } = opener(platform, env, ["torsocks", "lynx"]);
    open!("http://example.com");
    open!("file:///etc/passwd");
    expect(calls).toEqual([["torsocks", "lynx", "http://example.com/"]]);
  }
});

test("linkCommand false opens nothing, like a platform without a browser", () => {
  expect(opener("darwin", {}, false).open).toBeUndefined();
  expect(opener("linux", DESKTOP, false).open).toBeUndefined();
});

test("a missing xdg-open is not an error, and says nothing", () => {
  const failed: string[] = [];
  const open = linkOpener(undefined, {
    platform: "linux",
    env: DESKTOP,
    spawn: () => {
      throw new Error("ENOENT: xdg-open");
    },
    onFail: (text) => failed.push(text),
  });
  expect(() => open!("https://example.com")).not.toThrow();
  expect(failed).toEqual([]);
});

test("a linkCommand that can't start or exits with an error says so", async () => {
  const failed: string[] = [];
  const missing = linkOpener(["opn", "-a", "Safari"], {
    spawn: () => {
      throw new Error("Executable not found in $PATH: \"opn\"");
    },
    onFail: (text) => failed.push(text),
  });
  missing!("https://example.com");
  const typo = linkOpener(["/usr/bin/open", "-a", "Safarii"], {
    spawn: async () => 1,
    onFail: (text) => failed.push(text),
  });
  typo!("https://example.com");
  await Bun.sleep(0);
  expect(failed).toEqual([
    'could not open the link: "linkCommand" ["opn","-a","Safari"] did not start: Executable not found in $PATH: "opn"',
    'could not open the link: "linkCommand" ["/usr/bin/open","-a","Safarii"] exited with code 1',
  ]);
});

describe("safeLinkUrl", () => {
  test("http and https URLs are kept, normalized", () => {
    expect(safeLinkUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(safeLinkUrl("http://Example.COM")).toBe("http://example.com/");
  });

  test("other schemes and text that is not a URL are not links", () => {
    for (const url of ["file:///etc/passwd", "javascript:alert(1)", "ssh://host", "not a url"]) {
      expect(safeLinkUrl(url)).toBeUndefined();
    }
  });

  test("a URL with a user name or password is not a link", () => {
    // Looks like github.com, opens evil.example.
    expect(safeLinkUrl("https://github.com@evil.example/")).toBeUndefined();
    expect(safeLinkUrl("https://user:pass@example.com/")).toBeUndefined();
  });

  test("the result is plain ASCII with no character a shell, awk, or a browser reads specially", () => {
    expect(safeLinkUrl("https://example.com/café")).toBe("https://example.com/caf%C3%A9");
    // xdg-open 1.3 passes the URL through `awk -v`, which turns "\040" into a
    // space, and then splits the URL on whitespace into browser arguments.
    expect(safeLinkUrl("https://example.com/?q\\040--incognito")).toBe(
      "https://example.com/?q%5C040--incognito",
    );
    // Raw whitespace splits the URL in xdg-open 1.3 too: the URL parser encodes
    // a space and drops tabs and newlines.
    expect(safeLinkUrl("https://a.com/?q --x")).toBe("https://a.com/?q%20--x");
    expect(safeLinkUrl("https://a.com/?q\t--x\n")).toBe("https://a.com/?q--x");
    expect(safeLinkUrl("https://a.com/x#a|b{c}^d")).toBe("https://a.com/x#a%7Cb%7Bc%7D%5Ed");
    expect(safeLinkUrl("https://a.com/\u202Emoc")).toBe("https://a.com/%E2%80%AEmoc");
  });

  test("every character that can reach the command is in the RFC 3986 set", () => {
    // Every BMP character (but the surrogates), in the path, the query, and the fragment.
    for (let code = 0x20; code <= 0xffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const c = String.fromCharCode(code);
      for (const url of [`https://a.com/x${c}y`, `https://a.com/?x${c}y`, `https://a.com/#x${c}y`]) {
        const safe = safeLinkUrl(url);
        if (safe !== undefined) expect(safe).toMatch(/^https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/);
      }
    }
  });
});
