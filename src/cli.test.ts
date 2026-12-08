import { describe, expect, test } from "bun:test";
import { cliAction, HELP, unknownCommandText } from "./cli.ts";

describe("cliAction", () => {
  test.each([
    [[], { kind: "run", args: [] }],
    [["--demo"], { kind: "run", args: ["--demo"] }],
    [["--server", "irc.libera.chat", "--channel", "#honk"], { kind: "run", args: ["--server", "irc.libera.chat", "--channel", "#honk"] }],
    [["--help"], { kind: "help" }],
    [["-h"], { kind: "help" }],
    [["upgrade", "--help"], { kind: "help" }],
    [["--version"], { kind: "version" }],
    [["-v"], { kind: "version" }],
    [["upgrade"], { kind: "upgrade" }],
    [["upgarde"], { kind: "unknown", word: "upgarde" }],
    [["irc.libera.chat"], { kind: "unknown", word: "irc.libera.chat" }],
    [["ircs://irc.libera.chat/#libera"], { kind: "run", args: ["ircs://irc.libera.chat/#libera"] }],
    // The link handler command is gone: its word is now a typo.
    [["open-link", "ircs://irc.libera.chat/#libera"], { kind: "unknown", word: "open-link" }],
  ] as const)("%j", (args, expected) => {
    // `expected` is readonly from "as const"; the action's args are not.
    expect<unknown>(cliAction([...args])).toEqual(expected);
  });
});

describe("help text", () => {
  test("lists every flag that config.ts reads", () => {
    for (const flag of ["--server", "--port", "--nick", "--channel", "--password", "--sasl", "--no-tls", "--config", "--timestamps", "--demo"]) {
      expect(HELP).toContain(flag);
    }
  });

  test("names the commands for an unknown word", () => {
    expect(unknownCommandText("upgarde")).toBe(
      'honk: unknown command "upgarde". The commands are: upgrade. Run honk --help for more.',
    );
  });
});
