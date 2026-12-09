import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { allDocs } from "./docsPages.ts";
import { configSchema, configSchemaText, SCHEMA_URL } from "./configSchema.ts";
import { ConfigError } from "./configValues.ts";
import { startClientSettings } from "./clientSettings.ts";
import { loadConfig, readConfig } from "./config.ts";
import { SETTINGS } from "./settings.ts";
import { tempDir } from "./testTempDir.ts";

const root = join(import.meta.dir, "..");

type Schema = Record<string, unknown>;

/**
 * The places where `value` breaks `schema`, as "/servers/0/port" paths. It knows only
 * the keywords configSchema uses; an unknown keyword is an error, so the schema can't
 * grow one this check skips.
 *
 *   problems({ type: "integer" }, "6697") -> ["/: type"]
 */
function problems(schema: Schema, value: unknown, at = ""): string[] {
  const here = at || "/";
  const out: string[] = [];
  for (const [keyword, rule] of Object.entries(schema)) {
    switch (keyword) {
      case "$schema":
      case "$id":
      case "title":
      case "description":
      case "enumDescriptions":
      // A test below checks that each default passes its own schema.
      case "default":
        break;
      case "type": {
        const isType = (type: unknown) =>
          type === "integer" ? Number.isInteger(value)
          : type === "array" ? Array.isArray(value)
          : type === "null" ? value === null
          : type === "object" ? typeof value === "object" && value !== null && !Array.isArray(value)
          : typeof value === type;
        if (!(Array.isArray(rule) ? rule : [rule]).some(isType)) return [`${here}: type`];
        // The other keywords say nothing about null.
        if (value === null) return [];
        break;
      }
      case "enum":
        if (!(rule as unknown[]).includes(value)) out.push(`${here}: enum`);
        break;
      case "const":
        if (value !== rule) out.push(`${here}: const`);
        break;
      case "anyOf": {
        const found = (rule as Schema[]).map((s) => problems(s, value, at));
        if (found.some((p) => p.length === 0)) break;
        // Like VS Code: when one branch has the value's type, its problems are the ones to show.
        const typed = found.filter((p) => !(p.length === 1 && p[0] === `${here}: type`));
        out.push(...(typed.length === 1 ? typed[0]! : [`${here}: anyOf`]));
        break;
      }
      case "minimum":
        if (typeof value === "number" && value < (rule as number)) out.push(`${here}: minimum`);
        break;
      case "maximum":
        if (typeof value === "number" && value > (rule as number)) out.push(`${here}: maximum`);
        break;
      case "minLength":
        if (typeof value === "string" && value.length < (rule as number)) out.push(`${here}: minLength`);
        break;
      case "pattern":
        if (typeof value === "string" && !new RegExp(rule as string, "u").test(value)) out.push(`${here}: pattern`);
        break;
      case "minItems":
        if (Array.isArray(value) && value.length < (rule as number)) out.push(`${here}: minItems`);
        break;
      case "maxItems":
        if (Array.isArray(value) && value.length > (rule as number)) out.push(`${here}: maxItems`);
        break;
      case "items":
        if (Array.isArray(value)) value.forEach((v, i) => out.push(...problems(rule as Schema, v, `${at}/${i}`)));
        break;
      case "prefixItems":
        if (Array.isArray(value)) (rule as Schema[]).forEach((s, i) => i < value.length && out.push(...problems(s, value[i], `${at}/${i}`)));
        break;
      case "required":
        for (const key of rule as string[]) if (!(key in (value as object))) out.push(`${at}/${key}: required`);
        break;
      case "properties":
        for (const [key, v] of Object.entries(value as object)) {
          const s = (rule as Record<string, Schema>)[key];
          if (s) out.push(...problems(s, v, `${at}/${key}`));
        }
        break;
      case "propertyNames":
        for (const key of Object.keys(value as object)) out.push(...problems(rule as Schema, key, `${at}/${key}`));
        break;
      case "additionalProperties": {
        const known = (schema.properties ?? {}) as Record<string, Schema>;
        for (const [key, v] of Object.entries(value as object)) {
          if (key in known) continue;
          // false: no other key. A schema: each other key's value follows it (a map, such as "channels").
          if (rule === false) out.push(`${at}/${key}: unknown key`);
          else out.push(...problems(rule as Schema, v, `${at}/${key}`));
        }
        break;
      }
      default:
        throw new Error(`the test validator does not know the keyword "${keyword}"`);
    }
  }
  return out;
}

type ObjectSchema = Schema & { properties: Record<string, Schema> };

/** The schema of a key without the null that orNull adds: { anyOf: [s, { type: "null" }] } -> s. */
function unwrap(s: Schema): ObjectSchema {
  const branches = (s.anyOf as Schema[] | undefined)?.filter((b) => b.type !== "null");
  return (branches?.length === 1 ? branches[0]! : s) as ObjectSchema;
}

// Built once: builtinThemes() checks every bundled theme, about 8 ms a build.
const schema = configSchema() as ObjectSchema;
const check = (config: unknown) => problems(schema, config);
/** The schema of one entry of "servers". */
const serverSchema = unwrap(unwrap(schema.properties.servers!).items as Schema);

const host = "irc.libera.chat";

/**
 * Each object in the config: its schema, the keys it needs at least, and the config
 * that holds `value` as that object, such as { "logs": value }.
 */
const OBJECTS: Record<string, { schema: ObjectSchema; base: object; wrap: (value: object) => object }> = {
  top: { schema, base: {}, wrap: (v) => v },
  server: { schema: serverSchema, base: { host }, wrap: (v) => ({ servers: [v] }) },
  logs: { schema: unwrap(schema.properties.logs!), base: {}, wrap: (v) => ({ logs: v }) },
  dcc: { schema: unwrap(schema.properties.dcc!), base: {}, wrap: (v) => ({ dcc: v }) },
  images: { schema: unwrap(schema.properties.images!), base: {}, wrap: (v) => ({ images: v }) },
  serverImages: { schema: unwrap(serverSchema.properties.images!), base: {}, wrap: (v) => ({ servers: [{ host, images: v }] }) },
};

/** A config file that holds `config`, read and checked as honk starts: the Client's "keys" too. */
function load(config: unknown) {
  const path = join(tempDir("schema"), "config.json");
  writeFileSync(path, JSON.stringify(config));
  const loaded = loadConfig(["--config", path]);
  startClientSettings(loaded, {});
  return loaded;
}

/** `target` behind a Proxy that adds to `read` each key the code reads or tests with "in". */
function recording<T extends object>(target: T, read: Set<string>): T {
  const note = (key: PropertyKey) => typeof key === "string" && read.add(key);
  return new Proxy(target, {
    get(t, key, receiver) {
      note(key);
      return Reflect.get(t, key, receiver);
    },
    has(t, key) {
      note(key);
      return Reflect.has(t, key);
    },
  });
}

describe("configSchema", () => {
  test("honk.schema.json is up to date: run `bun run schema` when this fails", () => {
    expect(readFileSync(join(root, "honk.schema.json"), "utf-8")).toBe(configSchemaText());
  });

  test("honk.example.json names the schema and matches it", () => {
    const example = JSON.parse(readFileSync(join(root, "honk.example.json"), "utf-8"));
    expect(example.$schema).toBe(SCHEMA_URL);
    expect(check(example)).toEqual([]);
  });

  test("every config and server entry in the docs matches it", () => {
    const configs = [...allDocs().matchAll(/```json\n([\s\S]*?)```/g)]
      .map(([, block]) => {
        try {
          return JSON.parse(block!) as unknown;
        } catch {
          return undefined; // a part of a config, such as "keys": {...}
        }
      })
      .filter((c): c is Schema => typeof c === "object" && c !== null && !Array.isArray(c));
    expect(configs.length).toBeGreaterThan(5);
    for (const config of configs) {
      // A block with "host" is one entry of "servers".
      const found = "host" in config ? problems(serverSchema, config) : check(config);
      expect({ config, problems: found }).toEqual({ config, problems: [] });
    }
  });

  test("each setting's default matches its schema, and readConfig takes it", () => {
    for (const [key, setting] of Object.entries(SETTINGS)) {
      if (setting.default === undefined) continue;
      const config = { [key]: setting.default };
      expect({ key, problems: check(config) }).toEqual({ key, problems: [] });
      expect(Object.entries(readConfig("honk.json", config)).find(([k]) => k === key)?.[1]).toEqual(setting.default);
    }
  });

  test("a config that sets every key matches it", () => {
    const config = {
      $schema: SCHEMA_URL,
      notifications: "osc99",
      theme: "nord",
      mouse: false,
      ascii: true,
      nickColumnMax: 20,
      pasteConfirmLines: 0,
      colorNamesInText: false,
      joinPart: "smart",
      density: "compact",
      timestamps: "HH:mm:ss",
      logs: { enabled: true, retentionDays: 0, eventRetentionDays: 30, exclude: ["nickserv"] },
      keys: { closeBuffer: ["ctrl+g"], nextBuffer: "alt+down,ctrl+n", pin1: "none", preview: false },
      highlights: ["honk", "deploy failed"],
      ctcpReplies: false,
      countBotUnread: false,
      title: false,
      ctcpTime: "local",
      linkCommand: ["/usr/bin/open", "-a", "Safari"],
      sendTyping: true,
      lagThreshold: false,
      dcc: { enabled: true, downloads: "~/Downloads/honk", maxSizeMB: 100, allowLan: false, publicAddress: "203.0.113.5", ports: [5000, 5010], passive: "auto" },
      proxy: "SOCKS5H://127.0.0.1:9050",
      images: { preview: "off", protocol: "blocks" },
      servers: [
        {
          id: "libera",
          name: "libera.chat",
          via: "soju",
          host: "irc.libera.chat",
          port: 6697,
          tls: true,
          nick: "goose",
          altNicks: ["goose_"],
          regainNick: false,
          username: "goose/libera",
          realname: "Goose",
          passwordCommand: ["pass", "show", "libera"],
          serverPasswordCommand: ["pass", "show", "soju"],
          authMethod: "scram",
          allowPlaintextPassword: false,
          channels: { "#honk": {}, "#locked": { key: "sekrit" } },
          autoConnect: false,
          logExclude: ["#secret"],
          highlights: ["deploy"],
          ignore: ["spambot", "*!*@1.2.3.4 ctcp"],
          onConnect: ["/mode goose +x", "/delay 2"],
          tlsFingerprint: "6C:BA:6D:22:7F:8C:E5:31:E3:0C:5F:4A:D0:47:89:39:83:1E:6B:58:63:4B:A7:31:8D:43:AE:1B:B3:F2:F2:A2",
          tlsServerName: "irc.libera.chat",
          tlsCert: "client.pem",
          tlsKey: "client.key",
          proxy: "https://proxy.example",
          images: { preview: "off" },
        },
      ],
    };
    expect(check(config)).toEqual([]);
  });

  test("it finds the mistakes an editor should underline", () => {
    expect(check({ servers: [{ host: "irc.libera.chat", autoconect: false }] })).toEqual(["/servers/0/autoconect: unknown key"]);
    expect(check({ servers: [{ nick: "goose" }] })).toEqual(["/servers/0/host: required"]);
    expect(check({ servers: [{ host: "h", port: "6697" }] })).toEqual(["/servers/0/port: type"]);
    expect(check({ servers: [{ host: "h", authMethod: "SASL" }] })).toEqual(["/servers/0/authMethod: enum"]);
    expect(check({ servers: [{ host: "h", onConnect: ["mode goose +x"] }] })).toEqual(["/servers/0/onConnect/0: pattern"]);
    expect(check({ servers: [{ host: "h", passwordCommand: ["", "show"] }] })).toEqual(["/servers/0/passwordCommand/0: minLength"]);
    expect(check({ servers: [{ host: "h", images: { protocol: "kitty" } }] })).toEqual(["/servers/0/images/protocol: unknown key"]);
    expect(check({ servers: [{ host: "h", tlsFingerprint: "6C:BA" }] })).toEqual(["/servers/0/tlsFingerprint: pattern"]);
    expect(check({ joinPart: "some" })).toEqual(["/joinPart: enum"]);
    expect(check({ nickColumnMax: 40 })).toEqual(["/nickColumnMax: maximum"]);
    expect(check({ keys: { closeBufer: [] } })).toEqual(["/keys/closeBufer: unknown key"]);
    expect(check({ proxy: "ftp://proxy.example" })).toEqual(["/proxy: pattern"]);
    expect(check({ dcc: { ports: [5000] } })).toEqual(["/dcc/ports: minItems"]);
    expect(check({ lagThreshold: true })).toEqual(["/lagThreshold: const"]);
    expect(check({ timestamps: "HH:MM" })).toEqual(["/timestamps: enum"]);
    expect(check({ Theme: "nord" })).toEqual(["/Theme: unknown key"]);
    // honk refuses null for these two.
    expect(check({ servers: [{ host: "h", regainNick: null }] })).toEqual(["/servers/0/regainNick: type"]);
    expect(check({ dcc: { enabled: null } })).toEqual(["/dcc/enabled: type"]);
  });

  // Where the schema takes null and honk refuses it, the editor shows nothing and honk does
  // not start. The other way is fine: honk lets null through on some server keys it does
  // not check, such as "username", and the schema refuses it there.
  test("a key takes null in the schema only when honk takes it", () => {
    const configs = Object.values(OBJECTS).flatMap(({ schema: s, base, wrap }) =>
      Object.keys(s.properties).map((key) => wrap({ ...base, [key]: null })),
    );
    const takesNull = configs.filter((config) => check(config).length === 0);
    expect(takesNull.length).toBeGreaterThan(30);
    const refused = takesNull.filter((config) => {
      try {
        load(config);
        return false;
      } catch {
        return true;
      }
    });
    expect(refused.map((c) => JSON.stringify(c))).toEqual([]);
  });

  // The other way round: a server value of the wrong type that the schema refuses must be
  // a ConfigError, not a stack trace or a failure at connect (#665).
  test("a server key of the wrong type is a ConfigError when the schema refuses it", () => {
    const wrong: Record<string, unknown> = { string: 5, boolean: "yes", integer: "6697" };
    const configs = Object.entries(serverSchema.properties).flatMap(([key, s]) => {
      const type = unwrap(s).type as string;
      return type in wrong ? [{ servers: [{ host, [key]: wrong[type] }] }] : [];
    });
    expect(configs.length).toBeGreaterThan(15);
    const notRefused = configs.filter((config) => {
      expect(check(config)).not.toEqual([]);
      try {
        load(config);
        return true;
      } catch (err) {
        return !(err instanceof ConfigError);
      }
    });
    expect(notRefused.map((c) => JSON.stringify(c))).toEqual([]);
  });

  test("the patterns take what honk takes", () => {
    const fingerprint = "6c ba 6d 22 7f 8c e5 31 e3 0c 5f 4a d0 47 89 39 83 1e 6b 58 63 4b a7 31 8d 43 ae 1b b3 f2 f2 a2 ";
    const config = { proxy: " socks5h://127.0.0.1:9050", servers: [{ host: "h", tlsFingerprint: fingerprint }] };
    expect(check(config)).toEqual([]);
    expect(() => load(config)).not.toThrow();
  });

  test("a theme from the themes folder matches too, so the list is only a suggestion", () => {
    expect(check({ theme: "my-own-theme" })).toEqual([]);
  });

  test("honk loads a config that names the schema", () => {
    const config = load({ $schema: SCHEMA_URL, servers: [{ id: "libera", host: "irc.libera.chat", nick: "goose" }] });
    expect(config.servers.map((s) => s.id)).toEqual(["libera"]);
  });

  // The keys honk reads and the keys the schema has must be the same. A key honk reads but
  // the schema lacks shows as an error on a config honk takes; a key the schema has but
  // honk never reads does nothing. readConfig runs once for each object, which records
  // the keys honk reads from it.
  test("the schema has exactly the keys honk reads", () => {
    const entries = Object.entries(OBJECTS);
    const read = Object.fromEntries(entries.map(([name, { base, wrap }]) => {
      const keys = new Set<string>();
      readConfig("config.json", wrap(recording({ ...base }, keys)) as Parameters<typeof readConfig>[1]);
      return [name, keys];
    }));
    // honk reads a server's "images.protocol" only to refuse it: it belongs at the top level.
    read.serverImages!.delete("protocol");
    const sorted = (keys: Iterable<string>) => [...keys].filter((k) => k !== "$schema").sort();
    expect(Object.fromEntries(entries.map(([name]) => [name, sorted(read[name]!)]))).toEqual(
      Object.fromEntries(entries.map(([name, { schema: s }]) => [name, sorted(Object.keys(s.properties))])),
    );
  });

  test("readConfig never changes the object it checks", () => {
    const parsed = { servers: [{ host, tlsFingerprint: "6c ba 6d 22 7f 8c e5 31 e3 0c 5f 4a d0 47 89 39 83 1e 6b 58 63 4b a7 31 8d 43 ae 1b b3 f2 f2 a2", tlsServerName: "IRC.Libera.Chat", authMethod: null, clientCert: { cert: "x", key: "y" } }] };
    const before = structuredClone(parsed);
    const config = readConfig("config.json", parsed as unknown as Parameters<typeof readConfig>[1]);
    expect(parsed).toEqual(before);
    // The checked values are in what it returns.
    expect(config.servers[0]).toMatchObject({ tlsFingerprint: "6C:BA:6D:22:7F:8C:E5:31:E3:0C:5F:4A:D0:47:89:39:83:1E:6B:58:63:4B:A7:31:8D:43:AE:1B:B3:F2:F2:A2", tlsServerName: "irc.libera.chat" });
    expect(config.servers[0]!.clientCert).toBeUndefined();
  });

  test("an editor shows what each value of a setting with a few values does", () => {
    for (const key of ["joinPart", "density", "timestamps", "ascii", "notifications", "ctcpTime"]) {
      const s = unwrap(schema.properties[key]!);
      expect({ key, enumDescriptions: (s.enumDescriptions as unknown[] | undefined)?.length }).toEqual({ key, enumDescriptions: (s.enum as unknown[]).length });
    }
    const joinPart = unwrap(schema.properties.joinPart!);
    expect(joinPart.enum).toEqual(["all", "smart", "none"]);
    expect(joinPart.enumDescriptions).toEqual(["every join, part and quit line", "only of people who talked in the last 10 minutes", "no join, part or quit lines"]);
    // Left out is not a value to type: "auto" of "ascii" is in its description.
    expect(unwrap(schema.properties.ascii!).enum).toEqual([true, false]);
    expect(unwrap(schema.properties.timestamps!).enumDescriptions).toEqual(["14:05", "14:05:09", "2:05 PM", "no time on chat lines"]);
  });

  test("no enum holds null, so the editor never offers null as a value", () => {
    const enums: unknown[][] = [];
    JSON.stringify(schema, (key, value) => {
      if (key === "enum") enums.push(value);
      return value;
    });
    expect(enums.length).toBeGreaterThan(5);
    expect(enums.filter((values) => values.includes(null))).toEqual([]);
  });
});

test("the schema refuses a channel name honk refuses", () => {
  const schema = configSchema();
  expect(problems(schema, { servers: [{ host: "h", channels: { "#a,#b": {} } }] }).length).toBeGreaterThan(0);
  expect(problems(schema, { servers: [{ host: "h", channels: { "#ok": { key: "k" } } }] })).toEqual([]);
});
