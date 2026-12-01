import { describe, expect, test } from "bun:test";
import { fitCommandHint } from "../ui/CommandHint.tsx";
import { commandHint, cursorArg, isSecretLine, SLASH_COMMANDS, syntax } from "./commands.ts";

const args = (line: string) => commandHint(line)?.args;

describe("commandHint", () => {
  test("every command and alias has a hint right after its name: its arguments, what it does, its example", () => {
    for (const cmd of SLASH_COMMANDS) {
      for (const name of [cmd.name, ...(cmd.aliases ?? [])]) {
        const hint = commandHint(`/${name} `);
        // The flags show only while you type one, so the rest of the syntax.
        const rest = (cmd.args ?? []).map((a) => a.syntax).join(" ");
        expect(hint, name).toEqual({ args: rest, does: cmd.summary, ...(cmd.example ? { example: cmd.example } : {}) });
      }
    }
  });

  test("each example runs its own command, and each syntax starts with its name", () => {
    for (const cmd of SLASH_COMMANDS) {
      if (cmd.example) expect(cmd.example).toStartWith(`/${cmd.name}`);
      expect(syntax(cmd)).toStartWith(`/${cmd.name}`);
    }
  });

  test("the arguments still to type follow what you type", () => {
    expect(args("/connect irc.libera.chat")).toBe("[port] [nick] [#channel...]");
    expect(args("/connect irc.libera.chat ")).toBe("[port] [nick] [#channel...]");
    expect(args("/connect irc.libera.chat 6697 ")).toBe("[nick] [#channel...]");
    expect(args("/kick troll")).toBe("[reason]");
  });

  test("the example shows only before any argument", () => {
    expect(commandHint("/join ")?.example).toBe("/join #rust");
    expect(commandHint("/join #r")?.example).toBeUndefined();
  });

  test("flags show while you type one, and a flag's value comes next", () => {
    expect(args("/connect -")).toBe("[-notls] [-fingerprint <sha256>]");
    expect(args("/connect -no")).toBe("[-notls]");
    expect(args("/connect -notls -")).toBe("[-fingerprint <sha256>]");
    expect(args("/connect -fingerprint ")).toBe("<sha256> <host|ircs://url> [port] [nick] [#channel...]");
    expect(args("/connect -fingerprint ab12 ")).toBe("<host|ircs://url> [port] [nick] [#channel...]");
    expect(args("/connect -notls irc.libera.chat ")).toBe("[port] [nick] [#channel...]");
  });

  test("an argument that takes the rest of the line ends the hint once started", () => {
    expect(args("/msg alice ")).toBe("[text]");
    expect(commandHint("/msg alice hi")).toBeUndefined();
    expect(commandHint("/op alice ")).toBeUndefined();
    expect(commandHint("/connect host 6697 goose #a ")).toBeUndefined();
    // /topic has no flags: "-delete" is its text.
    expect(commandHint("/topic -delete ")).toBeUndefined();
  });

  test("an optional first argument a word does not fit is skipped, as the command does", () => {
    expect(args("/part #rust ")).toBe("[reason]");
    expect(commandHint("/part bye ")).toBeUndefined(); // "bye" is the reason
    expect(commandHint("/part b")).toBeUndefined();
    expect(args("/mode #rust ")).toBe("[modes]");
    expect(commandHint("/mode +m ")).toBeUndefined(); // "+m" is the modes
  });

  test("/connect tells its port, nick and channels apart by their look", () => {
    expect(args("/connect irc.libera.chat goose ")).toBe("[#channel...]");
    expect(commandHint("/connect irc.libera.chat #rust ")).toBeUndefined();
  });

  test("an alias hints as its command", () => {
    expect(commandHint("/j ")?.does).toBe("Join channels");
    expect(commandHint("/leave ")?.args).toBe("[#channel] [reason]");
  });

  test("no hint before the space, for an unknown command, or for plain text", () => {
    expect(commandHint("/join")).toBeUndefined();
    expect(commandHint("/frobnicate ")).toBeUndefined();
    expect(commandHint("hello /join ")).toBeUndefined();
  });
});

describe("fitCommandHint", () => {
  const hint = { args: "<#channel>[,#more] [key]", does: "Join channels", example: "/join #rust" };

  test("with room, all of it", () => {
    expect(fitCommandHint(hint, 80)).toEqual({ args: hint.args, extras: ["  - Join channels", "  e.g. /join #rust"] });
  });

  test("what it does and the example come only whole, in that order", () => {
    expect(fitCommandHint(hint, 41)).toEqual({ args: hint.args, extras: ["  - Join channels"] });
    expect(fitCommandHint(hint, 30)).toEqual({ args: hint.args, extras: [] });
  });

  test("the arguments are cut when they do not fit", () => {
    expect(fitCommandHint(hint, 10).args).toHaveLength(10);
    expect(fitCommandHint(hint, 10).extras).toEqual([]);
  });

  test("a command with no arguments shows what it does alone", () => {
    expect(fitCommandHint({ args: "", does: "Quit the app" }, 40)).toEqual({ args: "", extras: ["- Quit the app"] });
  });
});

describe("cursorArg", () => {
  test("says which argument, flag or flag value the cursor is on", () => {
    expect(cursorArg("/kick ")?.slot).toEqual({ kind: "arg", index: 0 });
    expect(cursorArg("/kick troll sp")?.slot).toEqual({ kind: "arg", index: 1 });
    expect(cursorArg("/connect -no")?.slot).toEqual({ kind: "flag" });
    expect(cursorArg("/connect -fingerprint ")?.slot).toMatchObject({ kind: "flagValue", index: 0 });
    // "#r" fits neither the port nor the nick: it is the channels.
    expect(cursorArg("/connect irc.libera.chat #r")?.slot).toEqual({ kind: "arg", index: 3 });
    expect(cursorArg("/j #rust ")?.cmd.name).toBe("join");
    expect(cursorArg("/join")).toBeUndefined();
  });
});

test("isSecretLine: /register, /verify and a raw REGISTER or VERIFY stay out of the input history (#380)", () => {
  for (const line of ["/register * hunter2", "/VERIFY goose 1", "/raw REGISTER * * hunter2", "/raw verify goose 1"]) {
    expect(isSecretLine(line), line).toBe(true);
  }
  for (const line of ["/raw WHO #rust", "/msg alice register", "register * hunter2"]) expect(isSecretLine(line), line).toBe(false);
});
