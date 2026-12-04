import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { configSchema, configSchemaText, SCHEMA_URL } from "./configSchema.ts";
import { loadConfig } from "./config.ts";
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
      case "anyOf":
        if ((rule as Schema[]).every((s) => problems(s, value, at).length > 0)) out.push(`${here}: anyOf`);
        break;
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
      case "additionalProperties": {
        const known = (schema.properties ?? {}) as Record<string, Schema>;
        for (const key of Object.keys(value as object)) if (!(key in known)) out.push(`${at}/${key}: unknown key`);
        break;
      }
      default:
        throw new Error(`the test validator does not know the keyword "${keyword}"`);
    }
  }
  return out;
}

const check = (config: unknown) => problems(configSchema(), config);

describe("configSchema", () => {
  test("honk.schema.json is up to date: run `bun run schema` when this fails", () => {
    expect(readFileSync(join(root, "honk.schema.json"), "utf-8")).toBe(configSchemaText());
  });

  test("honk.example.json names the schema and matches it", () => {
    const example = JSON.parse(readFileSync(join(root, "honk.example.json"), "utf-8"));
    expect(example.$schema).toBe(SCHEMA_URL);
    expect(check(example)).toEqual([]);
  });

  test("every config and server entry in the README matches it", () => {
    const readme = readFileSync(join(root, "README.md"), "utf-8");
    const configs = [...readme.matchAll(/```json\n([\s\S]*?)```/g)]
      .map(([, block]) => {
        try {
          return JSON.parse(block!) as unknown;
        } catch {
          return undefined; // a part of a config, such as "keys": {...}
        }
      })
      .filter((c): c is Schema => typeof c === "object" && c !== null && !Array.isArray(c));
    expect(configs.length).toBeGreaterThan(5);
    const server = (configSchema() as { properties: { servers: { items: Schema } } }).properties.servers.items;
    for (const config of configs) {
      // A block with "host" is one entry of "servers".
      const found = "host" in config ? problems(server, config) : check(config);
      expect({ config, problems: found }).toEqual({ config, problems: [] });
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
          channels: ["#honk"],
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
    expect(check({ lagThreshold: true })).toEqual(["/lagThreshold: anyOf"]);
    expect(check({ timestamps: "HH:MM" })).toEqual(["/timestamps: enum"]);
    expect(check({ Theme: "nord" })).toEqual(["/Theme: unknown key"]);
    // honk refuses null for these two.
    expect(check({ servers: [{ host: "h", regainNick: null }] })).toEqual(["/servers/0/regainNick: type"]);
    expect(check({ dcc: { enabled: null } })).toEqual(["/dcc/enabled: type"]);
  });

  test("null is fine where honk reads it as left out", () => {
    const config = {
      mouse: null,
      joinPart: null,
      logs: null,
      lagThreshold: null,
      images: { preview: null },
      servers: [{ host: "h", altNicks: null, proxy: null, authMethod: null, images: { preview: null } }],
    };
    expect(check(config)).toEqual([]);
    const path = join(tempDir("schema"), "config.json");
    writeFileSync(path, JSON.stringify(config));
    expect(() => loadConfig(["--config", path])).not.toThrow();
  });

  test("the patterns take what honk takes", () => {
    const fingerprint = "6c ba 6d 22 7f 8c e5 31 e3 0c 5f 4a d0 47 89 39 83 1e 6b 58 63 4b a7 31 8d 43 ae 1b b3 f2 f2 a2 ";
    const config = { proxy: " socks5h://127.0.0.1:9050", servers: [{ host: "h", tlsFingerprint: fingerprint }] };
    expect(check(config)).toEqual([]);
    const path = join(tempDir("schema"), "config.json");
    writeFileSync(path, JSON.stringify(config));
    expect(() => loadConfig(["--config", path])).not.toThrow();
  });

  test("a theme from the themes folder matches too, so the list is only a suggestion", () => {
    expect(check({ theme: "my-own-theme" })).toEqual([]);
  });

  test("honk loads a config that names the schema", () => {
    const path = join(tempDir("schema"), "config.json");
    writeFileSync(path, JSON.stringify({ $schema: SCHEMA_URL, servers: [{ id: "libera", host: "irc.libera.chat", nick: "goose" }] }));
    expect(loadConfig(["--config", path]).servers.map((s) => s.id)).toEqual(["libera"]);
  });

  // A key readConfigFile reads but the schema left out would show as an error in the
  // editor, on a config honk takes. The reader's own source is the list of keys.
  test("the schema has every key the config reader reads", () => {
    const source = readFileSync(join(import.meta.dir, "config.ts"), "utf-8");
    const reader = source.slice(source.indexOf("function readConfigFile("), source.indexOf("/** A server the command line added"));
    const schema = configSchema() as { properties: Record<string, Schema> };
    const top = new Set([...reader.matchAll(/\bparsed\.(\w+)/g)].map((m) => m[1]!));
    const server = new Set([...reader.matchAll(/\bs\.(\w+)/g)].map((m) => m[1]!));
    // Set while loading from tlsCert and tlsKey, never read from the file.
    server.delete("clientCert");
    expect(top.size).toBeGreaterThan(20);
    expect(server.size).toBeGreaterThan(20);
    const serverKeys = (schema.properties.servers!.items as { properties: Schema }).properties;
    expect([...top].filter((k) => !(k in schema.properties))).toEqual([]);
    expect([...server].filter((k) => !(k in serverKeys))).toEqual([]);
  });

  test("the schema has every key of the logs, dcc and images objects", () => {
    const source = readFileSync(join(import.meta.dir, "config.ts"), "utf-8");
    const schema = configSchema() as { properties: Record<string, { properties: Schema }> };
    for (const [name, reader] of [["logs", "readLogSettings"], ["dcc", "readDccSettings"], ["images", "readImageSettings"]] as const) {
      const start = source.indexOf(`function ${reader}(`);
      const body = source.slice(start, source.indexOf("\n}\n", start));
      // Keys read as logs.enabled, and keys named in a loop: for (const key of ["enabled", "allowLan"]).
      const keys = new Set([...body.matchAll(new RegExp(`\\b${name}\\.(\\w+)`, "g"))].map((m) => m[1]!));
      for (const [, list] of body.matchAll(/for \(const key of \[([^\]]*)\]/g)) {
        for (const [, key] of list!.matchAll(/"(\w+)"/g)) keys.add(key!);
      }
      expect(keys.size).toBeGreaterThan(1);
      const known = schema.properties[name]!.properties;
      expect({ name, missing: [...keys].filter((k) => !(k in known)) }).toEqual({ name, missing: [] });
    }
  });
});
