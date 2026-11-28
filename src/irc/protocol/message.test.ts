import { describe, expect, test } from "bun:test";
import {
  formatMessage,
  parseMessage,
  parseServerTime,
  parseSource,
  parseTimestampParam,
  timestampParam,
  unescapeTagValue,
  type Message,
} from "./message.ts";

// The ircdocs parser test vectors (testdata/README.md).
async function vectors<T>(name: string): Promise<T[]> {
  const text = await Bun.file(new URL(`./testdata/${name}`, import.meta.url)).text();
  return (Bun.YAML.parse(text) as { tests: T[] }).tests;
}

interface Atoms {
  tags?: Record<string, string | null>;
  source?: string;
  verb: string;
  params?: string[];
}
const split = await vectors<{ input: string; atoms: Atoms }>("msg-split.yaml");
const join = await vectors<{ desc: string; atoms: Atoms; matches: string[] }>("msg-join.yaml");
const userhost = await vectors<{ source: string; atoms: { nick?: string; user?: string; host?: string } }>(
  "userhost-split.yaml",
);

const tagsOf = (t: Atoms["tags"]) => Object.fromEntries(Object.entries(t ?? {}).map(([k, v]) => [k, v ?? ""]));

function parsed(line: string): Message {
  const m = parseMessage(line);
  if (!m) throw new Error(`no message in ${JSON.stringify(line)}`);
  return m;
}

describe("parser-tests msg-split", () => {
  for (const t of split) {
    test(t.input, () => {
      const m = parsed(t.input);
      expect(Object.fromEntries(m.tags)).toEqual(tagsOf(t.atoms.tags));
      expect(m.source).toBe(t.atoms.source);
      // The vectors use lowercase verbs; honk uppercases every command.
      expect(m.command).toBe(t.atoms.verb.toUpperCase());
      expect(m.params).toEqual(t.atoms.params ?? []);
    });
  }
});

describe("parser-tests msg-join", () => {
  const same = (a: Message, b: Message) =>
    a.source === b.source &&
    a.command === b.command &&
    JSON.stringify(a.params) === JSON.stringify(b.params) &&
    JSON.stringify([...a.tags].sort()) === JSON.stringify([...b.tags].sort());
  for (const t of join) {
    test(t.desc, () => {
      const f = formatMessage(t.atoms.verb, t.atoms.params ?? [], tagsOf(t.atoms.tags));
      const sp = f.startsWith("@") ? f.indexOf(" ") + 1 : 0; // the source goes after the tags
      const line = t.atoms.source ? `${f.slice(0, sp)}:${t.atoms.source} ${f.slice(sp)}` : f;
      // honk must never build an ambiguous line. The vectors list the forms that mean the same.
      expect(t.matches.some((x) => same(parsed(x), parsed(line)))).toBe(true);
    });
  }
});

describe("parser-tests userhost-split", () => {
  for (const t of userhost) {
    test(t.source, () => {
      const s = parseSource(t.source);
      expect({ nick: s.name, user: s.user, host: s.host }).toEqual({
        nick: t.atoms.nick ?? "",
        user: t.atoms.user,
        host: t.atoms.host,
      });
    });
  }
});

describe("tags and params", () => {
  test("the escaping example of message-tags", () => {
    expect(unescapeTagValue("raw+:=,escaped\\:\\s\\\\")).toBe("raw+:=,escaped; \\");
  });
  test("a lone trailing backslash is dropped", () => {
    expect(parsed("@a=abc\\ PING x").tags.get("a")).toBe("abc");
  });
  test("an unknown escape loses its backslash", () => expect(unescapeTagValue("a\\bc")).toBe("abc"));
  test("params are never trimmed (#183)", () => {
    expect(parsed(":n PRIVMSG #c :  two leading, one trailing ").params[1]).toBe("  two leading, one trailing ");
  });
  test("numerics stay strings", () => expect(parsed(":s 005 me A :x").command).toBe("005"));
  test("__proto__ is just a tag", () => {
    expect([...parsed("@__proto__=x;constructor PING a").tags.keys()]).toEqual(["__proto__", "constructor"]);
  });
  test("a line with no command is undefined", () => expect(parseMessage("@a=b :src")).toBeUndefined());
  test("formatMessage refuses a middle param with a space", () => {
    expect(() => formatMessage("PRIVMSG", ["a b", "x"])).toThrow();
  });
  test("formatMessage refuses CR and LF", () => {
    expect(() => formatMessage("PRIVMSG", ["#a", "x\r\nQUIT"])).toThrow();
  });
  test("formatMessage escapes tag values", () => {
    expect(formatMessage("TAGMSG", ["#a"], { "+x": "a b;c" })).toBe("@+x=a\\sb\\:c TAGMSG #a");
  });
});

describe("server-time", () => {
  test("the format every lab server sends", () => {
    expect(parseServerTime("2026-11-28T10:00:00.123Z")).toBe(Date.UTC(2026, 10, 28, 10, 0, 0, 123));
  });
  test("no fraction", () => expect(parseServerTime("2026-11-28T10:00:00Z")).toBe(Date.UTC(2026, 10, 28, 10)));
  for (const bad of ["2026-11-28T10:00:00", "1", "2026-02-31T00:00:00.000Z", "2026-11-28T25:00:00Z", "2026-11-28 10:00:00Z"]) {
    test(`refuses ${bad}`, () => expect(parseServerTime(bad)).toBeUndefined());
  }
  test("timestamp parameters, both ways", () => {
    const ms = Date.UTC(2026, 10, 26, 22);
    expect(timestampParam(ms)).toBe("timestamp=2026-11-26T22:00:00.000Z");
    expect(parseTimestampParam(timestampParam(ms))).toBe(ms);
    expect(parseTimestampParam("*")).toBeUndefined();
  });
});
