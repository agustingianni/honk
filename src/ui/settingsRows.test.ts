import { expect, test } from "bun:test";
import type { Schema } from "../schemaParts.ts";
import { SETTINGS, type SettingKey } from "../settings.ts";
import { choiceList, controlOf, hintFor, parseFor, parseTyped, rowNote, settingTitle, settingsLines, shownValue, stepValue, typedHint, typedText } from "./settingsRows.ts";

const ctx = { themes: [{ id: "nord", name: "Nord" }, { id: "dracula", name: "Dracula" }] };

test("Left and Right go through a list and wrap; a number stops at its ends", () => {
  expect(stepValue("density", "compact", 1)).toEqual({ value: "auto" });
  expect(stepValue("bell", false, 1)).toEqual({ value: true });
  // The theme has no list here: Left and Right open the picker.
  expect(stepValue("theme", "dracula", 1)).toBeUndefined();
  expect(stepValue("ascii", undefined, 1)).toEqual({ value: true });
  expect(stepValue("ascii", false, 1)).toEqual({ value: undefined });
  expect(stepValue("nickColumnMax", 32, 1)).toBeUndefined();
  expect(stepValue("nickColumnMax", 16, -1)).toEqual({ value: 15 });
  expect(stepValue("pasteConfirmLines", 0, -1)).toBeUndefined();
  expect(stepValue("lagThreshold", 0, -1)).toEqual({ value: false });
  expect(stepValue("lagThreshold", false, 1)).toEqual({ value: 0 });
  expect(stepValue("highlights", [], 1)).toBeUndefined();
  expect(stepValue("lagThreshold", 1.5, 1)).toEqual({ value: 2 });
  expect(stepValue("lagThreshold", 1.5, -1)).toEqual({ value: 1 });
  // A format of your own is not in the list: Right goes to the first, Left to the last.
  expect(stepValue("timestamps", "HH:mm:ss.SSS", 1)).toEqual({ value: "HH:mm" });
  expect(stepValue("timestamps", "HH:mm:ss.SSS", -1)).toEqual({ value: "none" });
});

test("a row shows the value, or what honk does without the key", () => {
  const shown = (key: SettingKey, value: unknown) => shownValue(key, value, ctx);
  expect(shown("bell", undefined)).toBe("off");
  expect(shown("theme", "nord")).toBe("Nord");
  expect(shown("ascii", undefined)).toBe("auto (from TERM)");
  expect(shown("highlights", ["honk", "deploy failed"])).toBe("honk, deploy failed");
  expect(shown("linkCommand", undefined)).toBe("open or xdg-open");
  expect(shown("linkCommand", ["open", "-a", "Google Chrome"])).toBe('open -a "Google Chrome"');
  expect(shown("lagThreshold", 0)).toBe("always");
  expect(shown("notifications", "osc9")).toBe("on, with osc9");
});

test("a setting's own show wins over its control", () => {
  const shown = (key: SettingKey, value: unknown) => shownValue(key, value, ctx);
  expect(shown("nickColumnMax", undefined)).toBe("16 cells");
  expect(shown("pasteConfirmLines", 0)).toBe("never ask");
  expect(shown("pasteConfirmLines", 5)).toBe("more than 5 lines");
  expect(shown("lagThreshold", false)).toBe("never");
  expect(shown("lagThreshold", 1.5)).toBe("above 1.5 s");
  expect(shown("ascii", true)).toBe("on");
  expect(shown("notifications", false)).toBe("off");
  expect(shown("linkCommand", false)).toBe("off: a click opens nothing");
  // Without one, the control decides: a url left out is "none".
  expect(shown("proxy", undefined)).toBe("none");
  expect(shown("highlights", [])).toBe("none");
});

test("a field's hint and parse come from its control, so a new text setting needs no code of its own", () => {
  const url = { kind: "text", of: "url", example: "https://example.com" } as const;
  expect(hintFor(url)).toBe("a URL, such as https://example.com; empty: none");
  expect(parseFor(url, " https://example.com ")).toEqual({ value: "https://example.com" });
  const words = { kind: "text", of: "words", example: "a, b" } as const;
  expect(hintFor(words)).toBe("words, with commas between: a, b");
  expect(parseFor(words, "a,, b ")).toEqual({ value: ["a", "b"] });
  const command = { kind: "text", of: "command", example: "open -a Safari" } as const;
  expect(hintFor(command)).toBe("a command, such as open -a Safari; empty: the default");
  // Without orFalse, "false" is a command named false.
  expect(parseFor(command, "false")).toEqual({ value: ["false"] });
  expect(hintFor({ kind: "number", min: 0 })).toBe("a whole number");
  expect(parseFor({ kind: "number", min: 0, orFalse: true }, "1.5")).toEqual({ error: "a whole number, or false, not 1.5" });

  expect(typedHint("highlights")).toBe("words, with commas between: honk, deploy failed");
  expect(typedHint("linkCommand")).toBe("a command, such as open -a Safari; false: no command; empty: the default");
  expect(typedHint("proxy")).toBe("a URL, such as socks5h://127.0.0.1:9050; empty: none");
  expect(typedHint("lagThreshold")).toBe("seconds, such as 1.5; false: never");
  expect(typedHint("nickColumnMax")).toBe("a whole number");
});

test("the sections list each setting once, in the order of SETTINGS", () => {
  const help = () => "";
  const keys = settingsLines("", help).flatMap((l) => (l.kind === "setting" ? [l.key] : []));
  expect(keys).toEqual(Object.keys(SETTINGS) as SettingKey[]);
  const groups = settingsLines("", help).flatMap((l) => (l.kind === "group" ? [l.name] : []));
  expect(groups).toEqual(["Look", "Chat", "Alerts", "Network"]);
});

test("a typed value reads back as the text the field opens with", () => {
  for (const [key, value] of [
    ["highlights", ["honk", "deploy failed"]],
    ["linkCommand", ["/usr/bin/open", "-a", "Google Chrome"]],
    ["linkCommand", false],
    ["proxy", "socks5h://127.0.0.1:9050"],
    ["nickColumnMax", 20],
    ["lagThreshold", 1.5],
    ["lagThreshold", false],
  ] as [SettingKey, unknown][]) {
    expect(parseTyped(key, typedText(key, value))).toEqual({ value });
  }
  // A field opens with the value in effect, also for a key left out.
  expect(typedText("nickColumnMax", undefined)).toBe("16");
  expect(parseTyped("nickColumnMax", "  ")).toEqual({ value: undefined });
  expect(parseTyped("nickColumnMax", "wide")).toEqual({ error: "a whole number, not wide" });
  expect(parseTyped("highlights", "honk,, deploy ")).toEqual({ value: ["honk", "deploy"] });
});

test("typing finds a setting by its name or its help, with no sections", () => {
  const help = (key: SettingKey) => (SETTINGS[key].schema().description as string) ?? "";
  const all = settingsLines("", help);
  expect(all[0]).toEqual({ kind: "group", name: "Look" });
  expect(all.filter((l) => l.kind === "setting")).toHaveLength(Object.keys(SETTINGS).length);
  const found = settingsLines("join", help);
  // The matched letters, for the row to draw in orange.
  expect(found[0]).toEqual({ kind: "setting", key: "joinPart", positions: [0, 1, 2, 3] });
  expect(found.every((l) => l.kind === "setting")).toBe(true);
  // "tor" is only in proxy's help.
  expect(settingsLines("for Tor", help).map((l) => l.kind === "setting" && l.key)).toContain("proxy");
  // A value, or what it does, finds its setting too.
  const firstFor = (q: string) => {
    const [line] = settingsLines(q, help);
    return line?.kind === "setting" ? line.key : undefined;
  };
  expect(firstFor("comfortable")).toBe("density");
  expect(firstFor("osc777")).toBe("notifications");
  expect(firstFor("talked in the last")).toBe("joinPart");
});

test("a row says when a flag wins, or when a saved value waits for a restart", () => {
  expect(rowNote("theme", { theme: "nord" }, {}, ["theme"])).toBe("a flag on the command line sets this until honk restarts");
  expect(rowNote("title", { title: false }, {}, [])).toBe("after a restart");
  expect(rowNote("title", { title: true }, {}, [])).toBeUndefined();
  expect(rowNote("bell", { bell: true }, {}, [])).toBeUndefined();
});

test("Enter on a setting with a few values lists them, each with what it does", () => {
  expect(choiceList("joinPart", ctx)?.map((c) => c.value)).toEqual(["all", "smart", "none"]);
  expect(choiceList("joinPart", ctx)?.[1]?.help).toContain("10 minutes");
  // "auto" is the key left out of the file.
  expect(choiceList("ascii", ctx)?.[0]).toMatchObject({ value: undefined, label: "auto (from TERM)" });
  expect(choiceList("timestamps", ctx)?.map((c) => c.help)).toEqual(["14:05", "14:05:09", "2:05 PM", "no time on chat lines"]);
  // Every setting with a few values in the table lists them, each with a help line.
  const withChoices = (Object.keys(SETTINGS) as SettingKey[]).filter((key) => controlOf(key).kind === "list");
  expect(withChoices.length).toBeGreaterThanOrEqual(6);
  for (const key of withChoices) expect({ key, blank: choiceList(key, ctx)?.filter((c) => c.help.trim() === "") }).toEqual({ key, blank: [] });
  // A toggle, a number and text keep Left/Right or a field.
  expect(choiceList("bell", ctx)).toBeUndefined();
  expect(choiceList("nickColumnMax", ctx)).toBeUndefined();
});

test("a row shows a title made from the key, as VS Code does", () => {
  expect(settingTitle("joinPart")).toBe("Join part");
  expect(settingTitle("ctcpReplies")).toBe("CTCP replies");
  expect(settingTitle("ascii")).toBe("ASCII");
  expect(settingTitle("bell")).toBe("Bell");
  // Two settings with one title could not be told apart.
  const titles = (Object.keys(SETTINGS) as SettingKey[]).map(settingTitle);
  expect(new Set(titles).size).toBe(titles.length);
});


test("each setting says how the screen edits it, and its control agrees with its schema", () => {
  const kinds = Object.fromEntries((Object.keys(SETTINGS) as SettingKey[]).map((key) => [key, controlOf(key).kind]));
  expect(kinds).toEqual({
    theme: "picker",
    density: "list",
    timestamps: "list",
    hideTimeBelow: "number",
    nickColumnMax: "number",
    colorNamesInText: "checkbox",
    ascii: "list",
    lagThreshold: "number",
    joinPart: "list",
    highlights: "text",
    pasteConfirmLines: "number",
    countBotUnread: "checkbox",
    sendTyping: "checkbox",
    mouse: "checkbox",
    linkCommand: "text",
    notifications: "list",
    bell: "checkbox",
    title: "checkbox",
    programStatus: "checkbox",
    ctcpReplies: "checkbox",
    ctcpTime: "list",
    proxy: "text",
  });
  for (const key of Object.keys(SETTINGS) as SettingKey[]) {
    const control = controlOf(key);
    const schema: Schema = SETTINGS[key].schema();
    // A number may also take false, as "lagThreshold" does: its range is in an anyOf branch.
    const branches = (schema.anyOf as Schema[] | undefined) ?? [schema];
    if (control.kind === "checkbox") expect({ key, type: schema.type }).toEqual({ key, type: "boolean" });
    if (control.kind === "list") expect({ key, values: schema.enum }).toEqual({ key, values: control.choices.map((c) => c.value).filter((v) => v !== undefined) });
    if (control.kind === "number") {
      expect({ key, ranges: branches.filter((b) => b.minimum === control.min && b.maximum === control.max) }).not.toEqual({ key, ranges: [] });
      expect({ key, orFalse: branches.some((b) => b.const === false) }).toEqual({ key, orFalse: control.orFalse === true });
    }
    // Text you type has no list of values and is not true or false.
    if (control.kind === "text") expect({ key, enums: branches.filter((b) => b.enum !== undefined || b.type === "boolean") }).toEqual({ key, enums: [] });
    // The picker offers the built-in themes, and takes a name of your own too.
    if (control.kind === "picker") expect({ key, types: branches.map((b) => (b.enum ? "enum" : b.type)) }).toEqual({ key, types: ["enum", "string"] });
  }
});
