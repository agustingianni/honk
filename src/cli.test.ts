import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { cliAction, HELP, runArgs, unknownCommandText } from "./cli.ts";
import { tempDir } from "./testTempDir.ts";

describe("cliAction", () => {
  test.each([
    [[], { kind: "run" }],
    [["--demo"], { kind: "run" }],
    [["--server", "irc.libera.chat", "--channel", "#honk"], { kind: "run" }],
    [["--help"], { kind: "help" }],
    [["-h"], { kind: "help" }],
    [["upgrade", "--help"], { kind: "help" }],
    [["--version"], { kind: "version" }],
    [["-v"], { kind: "version" }],
    [["upgrade"], { kind: "upgrade" }],
    [["upgarde"], { kind: "unknown", word: "upgarde" }],
    [["irc.libera.chat"], { kind: "unknown", word: "irc.libera.chat" }],
    [["ircs://irc.libera.chat/#libera"], { kind: "run" }],
  ] as const)("%j", (args, expected) => {
    expect(cliAction([...args])).toEqual(expected);
  });
});

describe("open-link", () => {
  test("takes one irc:// or ircs:// link", () => {
    expect(cliAction(["open-link", "ircs://irc.libera.chat/#rust"])).toEqual({ kind: "openLink", url: "ircs://irc.libera.chat/#rust" });
    expect(cliAction(["open-link", "IRC://irc.libera.chat"])).toEqual({ kind: "openLink", url: "IRC://irc.libera.chat" });
  });

  test.each([
    [[], "no link"],
    [["ircs://a/#x", "ircs://b/#y"], "two links"],
    // A link handler that splits an unquoted link must not let a web page add a flag.
    [["ircs://a/", "--config", "/tmp/evil.json"], "a flag after the link"],
    [["--server", "evil.example"], "a flag"],
    [["--help"], "--help"],
    [["irc.libera.chat"], "a host, not a link"],
    [["https://example.com/"], "a web link"],
    [["ircs://"], "a link without a host"],
  ] as const)("refuses %j (%s)", (rest) => {
    expect(cliAction(["open-link", ...rest])).toEqual({ kind: "badOpenLink", text: expect.stringContaining("honk open-link") });
  });
});

describe("runArgs", () => {
  test("honk open-link runs with the link alone, as honk <url> does", () => {
    const argv = ["open-link", "ircs://irc.libera.chat/#rust"];
    expect(runArgs(cliAction(argv), argv)).toEqual(["ircs://irc.libera.chat/#rust"]);
  });

  test("other starts keep the command line", () => {
    const argv = ["--nick", "goose", "ircs://irc.libera.chat/#rust"];
    expect(runArgs(cliAction(argv), argv)).toEqual(argv);
  });
});

describe("honk open-link, run as a program", () => {
  test("refuses a flag after the link before reading it: exit 2, and the config is not read", () => {
    const dir = tempDir("open-link");
    // If honk read this --config, it would stop with a config error and exit 1.
    const evil = join(dir, "evil.json");
    writeFileSync(evil, "{ not json");
    const run = Bun.spawnSync([process.execPath, join(import.meta.dir, "index.tsx"), "open-link", "ircs://a/", "--config", evil], {
      env: { ...process.env, HOME: dir, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir, XDG_DATA_HOME: dir, HONK_NO_UPDATE_CHECK: "1" },
      stdin: "ignore",
    });
    const stderr = run.stderr.toString();
    expect(stderr).toBe("honk open-link: takes one irc:// or ircs:// link and no options, but got 3 words.\n");
    expect(stderr).not.toContain("evil.json");
    expect(run.stdout.toString()).toBe("");
    expect(run.exitCode).toBe(2);
  });
});

describe("help text", () => {
  test("lists every flag that config.ts reads", () => {
    for (const flag of ["--server", "--port", "--nick", "--channel", "--password", "--sasl", "--no-tls", "--config", "--timestamps", "--demo"]) {
      expect(HELP).toContain(flag);
    }
  });

  test("shows honk open-link", () => {
    expect(HELP).toContain("honk open-link url");
  });

  test("names the commands for an unknown word", () => {
    expect(unknownCommandText("upgarde")).toBe(
      'honk: unknown command "upgarde". The commands are: upgrade, open-link. Run honk --help for more.',
    );
  });
});
