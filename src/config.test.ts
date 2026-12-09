import { beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { configNotice, flaggedSettings, loadConfig, readChannels } from "./config.ts";
import { ConfigError } from "./configValues.ts";
import { appDisplay, DEFAULT_APP_DISPLAY, SETTINGS, type SettingKey } from "./settings.ts";
import { makeSelfSignedCert } from "../dev/fakeircd/testing.ts";
import { tempDir } from "./testTempDir.ts";
import { JOIN_PART_MODES } from "./types.ts";

/**
 * Runs loadConfig with --config pointing at honk.json in a new temp directory,
 * holding `text`, or missing when `text` is null. More flags go after --config.
 */
function load(text: string | null, ...flags: string[]) {
  const dir = tempDir("config");
  const path = join(dir, "honk.json");
  if (text !== null) writeFileSync(path, text);
  return loadConfig(["--config", path, ...flags]);
}

/** Runs load on a config file holding `text`, and returns what it throws. */
function loadError(text: string): unknown {
  try {
    load(text);
    return undefined;
  } catch (err) {
    return err;
  }
}

describe("loadConfig with a broken file", () => {
  test("broken JSON is a ConfigError that names the file, not a stack trace", () => {
    const err = loadError('{"servers": [ {"host": "x",, } ]}');
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toMatch(/honk\.json is not valid JSON: \S/);
  });

  test("JSON that is not an object is a ConfigError", () => {
    const err = loadError("[1, 2]");
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toEndWith('must hold a JSON object, such as {"servers": [...]}');
  });
});

describe("a wrong server entry", () => {
  /** The message of the ConfigError that loading `config` throws. */
  function configError(config: unknown): string {
    const err = loadError(JSON.stringify(config));
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message;
  }

  test("\"servers\" that is not a list is a ConfigError, and null is no servers", () => {
    expect(configError({ servers: { host: "irc.libera.chat" } })).toEndWith(
      'honk.json: "servers" must be a list of servers, such as [{"host": "irc.libera.chat"}]',
    );
    expect(load(JSON.stringify({ servers: null })).servers).toEqual([]);
  });

  test("an entry that is not an object is a ConfigError that names it", () => {
    expect(configError({ servers: [{ host: "irc.libera.chat" }, null] })).toEndWith(
      'honk.json: server 2 must be an object, such as {"host": "irc.libera.chat"}, not null',
    );
  });

  test("a value of the wrong type is a ConfigError that names the key and the server", () => {
    const host = "irc.libera.chat";
    expect(configError({ servers: [{ host, channels: "#honk" }] })).toEndWith(
      'honk.json: "channels" of irc.libera.chat must be a map of channels, such as {"#honk": {}, "#locked": {"key": "sekrit"}}',
    );
    expect(configError({ servers: [{ host, nick: 5 }] })).toEndWith('honk.json: "nick" of irc.libera.chat must be a string, not 5');
    expect(configError({ servers: [{ host, port: "6697" }] })).toEndWith(
      'honk.json: "port" of irc.libera.chat must be a whole number from 1 to 65535, not "6697"',
    );
    expect(configError({ servers: [{ host, port: 0 }] })).toContain('"port" of irc.libera.chat must be');
    expect(configError({ servers: [{ host, tls: "yes" }] })).toEndWith('honk.json: "tls" of irc.libera.chat must be true or false, not "yes"');
    expect(configError({ servers: [{ host, autoConnect: 1 }] })).toContain('"autoConnect" of irc.libera.chat must be true or false');
  });

  test("a password of the wrong type is not shown in the error", () => {
    const message = configError({ servers: [{ host: "irc.libera.chat", password: 123456, serverPassword: "x" }] });
    expect(message).toEndWith('honk.json: "password" of irc.libera.chat must be a string');
    expect(configError({ servers: [{ host: "irc.libera.chat", serverPassword: ["hunter2"] }] })).not.toContain("hunter2");
  });

  test("an entry with no host names its place in the list", () => {
    expect(configError({ servers: [{ host: "irc.libera.chat" }, { nick: "goose" }] })).toEndWith(
      'honk.json: server 2 needs a "host", such as "irc.libera.chat"',
    );
    expect(configError({ servers: [{ host: 123 }] })).toEndWith('honk.json: "host" of server 1 must be a string, not 123');
  });

  test("two entries with the same name are a ConfigError that names both (#659)", () => {
    const servers = [
      { name: "Libera", host: "irc.libera.chat", nick: "alice" },
      { name: "Libera", host: "irc.libera.chat", nick: "alice-bot" },
    ];
    expect(configError({ servers })).toEndWith(
      'honk.json: servers 1 and 2 both get the id "Libera": give each one its own "id", such as "id": "Libera-2"',
    );
  });

  test("a name equal to another entry's host is the same id, and an \"id\" on each fixes it", () => {
    const servers = [
      { host: "irc.example.org", nick: "a" },
      { name: "irc.example.org", host: "bnc.example.org", nick: "b" },
    ];
    expect(configError({ servers })).toContain('honk.json: servers 1 and 2 both get the id "irc.example.org"');
    const fixed = servers.map((s, idx) => ({ ...s, id: `example-${idx + 1}` }));
    expect(load(JSON.stringify({ servers: fixed })).servers.map((s) => s.id)).toEqual(["example-1", "example-2"]);
  });

  test("null is the same as leaving the key out", () => {
    const [server] = load(JSON.stringify({ servers: [{ host: "irc.libera.chat", nick: null, port: null, tls: null, channels: null }] })).servers;
    expect(server).toMatchObject({ host: "irc.libera.chat", port: 6697, tls: true, channels: [] });
    expect(server!.nick).toBeString();
  });
});

describe("the mouse setting", () => {
  test("is on when the key is missing, and with no config file", () => {
    expect(load('{ "servers": [] }').mouse).toBe(true);
    expect(load("{}").mouse).toBe(true);
    // JSON null counts as missing, as it does for "notifications".
    expect(load('{ "mouse": null }').mouse).toBe(true);
    expect(load(null).mouse).toBe(true);
  });

  test("follows true and false in the file", () => {
    expect(load('{ "mouse": true, "servers": [] }').mouse).toBe(true);
    expect(load('{ "mouse": false, "servers": [] }').mouse).toBe(false);
    expect(load('{ "mouse": false }').mouse).toBe(false);
  });

  test("--no-mouse turns it off for one run", () => {
    expect(load('{ "servers": [] }', "--no-mouse").mouse).toBe(false);
    expect(load(null, "--no-mouse").mouse).toBe(false);
  });

  test("a value that is not a boolean is a ConfigError", () => {
    for (const value of ['"false"', "0", "[]"]) {
      const err = loadError(`{ "mouse": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(`honk.json: "mouse" must be true or false, not ${value}`);
    }
  });
});

describe("the colorNamesInText setting", () => {
  test("comes from the file, and is true when the key is missing", () => {
    expect(load('{ "colorNamesInText": false, "servers": [] }').display.colorNamesInText).toBe(false);
    expect(load('{ "servers": [] }').display.colorNamesInText).toBe(true);
  });

  test("a value that is not a boolean is a ConfigError", () => {
    const err = loadError('{ "colorNamesInText": "no", "servers": [] }');
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toEndWith('honk.json: "colorNamesInText" must be true or false, not "no"');
  });
});

describe("the countBotUnread setting", () => {
  test("comes from the file, and is unset when the key is missing or null", () => {
    expect(load('{ "countBotUnread": false, "servers": [] }').countBotUnread).toBe(false);
    expect(load('{ "countBotUnread": true }').countBotUnread).toBe(true);
    expect(load('{ "servers": [] }').countBotUnread).toBeUndefined();
    expect(load('{ "countBotUnread": null }').countBotUnread).toBeUndefined();
  });

  test("a value that is not a boolean is a ConfigError", () => {
    const err = loadError('{ "countBotUnread": "no", "servers": [] }');
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toEndWith('honk.json: "countBotUnread" must be true or false, not "no"');
  });
});

describe("the programStatus setting", () => {
  test("comes from the file, and is unset when the key is missing or null", () => {
    expect(load('{ "programStatus": false, "servers": [] }').programStatus).toBe(false);
    expect(load('{ "programStatus": true }').programStatus).toBe(true);
    expect(load('{ "servers": [] }').programStatus).toBeUndefined();
    expect(load('{ "programStatus": null }').programStatus).toBeUndefined();
  });

  test("a value that is not a boolean is a ConfigError", () => {
    const err = loadError('{ "programStatus": "no", "servers": [] }');
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toEndWith('honk.json: "programStatus" must be true or false, not "no"');
  });
});

describe("the bell setting", () => {
  test("comes from the file, and is unset when the key is missing or null", () => {
    expect(load('{ "bell": true, "servers": [] }').bell).toBe(true);
    expect(load('{ "bell": false }').bell).toBe(false);
    expect(load('{ "servers": [] }').bell).toBeUndefined();
    expect(load('{ "bell": null }').bell).toBeUndefined();
  });

  test("a value that is not a boolean is a ConfigError", () => {
    const err = loadError('{ "bell": "yes", "servers": [] }');
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toEndWith('honk.json: "bell" must be true or false, not "yes"');
  });
});

describe("the title setting", () => {
  test("comes from the file, and is unset when the key is missing or null", () => {
    expect(load('{ "title": false, "servers": [] }').title).toBe(false);
    expect(load('{ "title": true }').title).toBe(true);
    expect(load('{ "servers": [] }').title).toBeUndefined();
    expect(load('{ "title": null }').title).toBeUndefined();
  });

  test("a value that is not a boolean is a ConfigError", () => {
    const err = loadError('{ "title": "no", "servers": [] }');
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toEndWith('honk.json: "title" must be true or false, not "no"');
  });
});

describe("the linkCommand setting", () => {
  test("comes from the file as a command or false, and is unset when the key is missing or null", () => {
    expect(load('{ "linkCommand": ["/usr/bin/open", "-a", "Safari"] }').linkCommand).toEqual(["/usr/bin/open", "-a", "Safari"]);
    expect(load('{ "linkCommand": false }').linkCommand).toBe(false);
    expect(load('{ "servers": [] }').linkCommand).toBeUndefined();
    expect(load('{ "linkCommand": null }').linkCommand).toBeUndefined();
  });

  test("anything else is a ConfigError", () => {
    for (const value of ['"open"', "true", "[]", '[""]', '["open", 1]']) {
      const err = loadError(`{ "linkCommand": ${value} }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(
        `honk.json: "linkCommand" must be a command as a list of words, such as ["/usr/bin/open", "-a", "Safari"], or false, not ${JSON.stringify(JSON.parse(value))}`,
      );
    }
  });
});

describe("the sendTyping setting", () => {
  test("comes from the file, and is unset (off) when the key is missing or null", () => {
    expect(load('{ "sendTyping": true, "servers": [] }').sendTyping).toBe(true);
    expect(load('{ "sendTyping": false }').sendTyping).toBe(false);
    expect(load('{ "servers": [] }').sendTyping).toBeUndefined();
    expect(load('{ "sendTyping": null }').sendTyping).toBeUndefined();
  });

  test("a value that is not a boolean is a ConfigError", () => {
    const err = loadError('{ "sendTyping": "yes", "servers": [] }');
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as Error).message).toEndWith('honk.json: "sendTyping" must be true or false, not "yes"');
  });
});

describe("the ctcpReplies setting", () => {
  test("comes from the file, and is unset when the key is missing or null", () => {
    expect(load('{ "ctcpReplies": false, "servers": [] }').ctcpReplies).toBe(false);
    expect(load('{ "ctcpReplies": true }').ctcpReplies).toBe(true);
    expect(load('{ "servers": [] }').ctcpReplies).toBeUndefined();
    expect(load('{ "ctcpReplies": null }').ctcpReplies).toBeUndefined();
  });

  test("a value that is not a boolean is a ConfigError", () => {
    for (const value of ['"false"', "0"]) {
      const err = loadError(`{ "ctcpReplies": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(`honk.json: "ctcpReplies" must be true or false, not ${value}`);
    }
  });
});

describe("the ctcpTime setting", () => {
  test("is \"utc\" or \"local\", and unset when the key is missing or null", () => {
    expect(load('{ "ctcpTime": "local", "servers": [] }').ctcpTime).toBe("local");
    expect(load('{ "ctcpTime": "utc" }').ctcpTime).toBe("utc");
    expect(load('{ "servers": [] }').ctcpTime).toBeUndefined();
    expect(load('{ "ctcpTime": null }').ctcpTime).toBeUndefined();
  });

  test("any other value is a ConfigError", () => {
    for (const value of ['"Local"', '"UTC+1"', "true"]) {
      const err = loadError(`{ "ctcpTime": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(`honk.json: "ctcpTime" must be one of "utc", "local", not ${value}`);
    }
  });
});

describe("the lagThreshold setting", () => {
  test("is a number of seconds from 0 up, or false; 1 when the key is missing or null", () => {
    expect(load('{ "lagThreshold": 3 }').display.lagThreshold).toBe(3);
    expect(load('{ "lagThreshold": 0.5 }').display.lagThreshold).toBe(0.5);
    expect(load('{ "lagThreshold": 0 }').display.lagThreshold).toBe(0);
    expect(load('{ "lagThreshold": false }').display.lagThreshold).toBe(false);
    expect(load('{ "servers": [] }').display.lagThreshold).toBe(1);
    expect(load('{ "lagThreshold": null }').display.lagThreshold).toBe(1);
    expect(load(null).display.lagThreshold).toBe(1);
  });

  test("any other value is a ConfigError", () => {
    for (const value of ["-1", "true", '"1s"', "[1]"]) {
      const err = loadError(`{ "lagThreshold": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(
        `honk.json: "lagThreshold" must be a number of seconds, such as 1, or false, not ${value}`,
      );
    }
  });
});

describe("the dcc setting", () => {
  test("is unset when missing, and fills in the defaults for keys it leaves out", () => {
    expect(load('{ "servers": [] }').dcc).toBeUndefined();
    const dcc = load('{ "dcc": { "enabled": true } }').dcc!;
    expect(dcc).toMatchObject({ enabled: true, maxSizeMB: 100, allowLan: false, ports: [5000, 5010], passive: "auto" });
    expect(dcc.publicAddress).toBeUndefined();
    expect(dcc.downloads).toBe(join(homedir(), "Downloads", "honk"));
  });

  test("reads the keys for sending", () => {
    const dcc = load('{ "dcc": { "publicAddress": " 2001:DB8::5 ", "ports": [6000, 6000], "passive": "never" } }').dcc!;
    expect(dcc).toMatchObject({ publicAddress: "2001:db8::5", ports: [6000, 6000], passive: "never" });
    expect(load('{ "dcc": { "publicAddress": "::ffff:8.8.4.4" } }').dcc!.publicAddress).toBe("8.8.4.4");
  });

  test("a relative downloads folder starts at the config file's folder, and ~/ at home", () => {
    const relative = load('{ "dcc": { "downloads": "files" } }');
    expect(relative.dcc!.downloads).toBe(join(dirname(relative.path!), "files"));
    expect(load('{ "dcc": { "downloads": "~/x" } }').dcc!.downloads).toBe(join(homedir(), "x"));
  });

  test("a wrong value is a ConfigError", () => {
    for (const [text, message] of [
      ['"yes"', '"dcc" must be an object'],
      ['{ "enabled": "yes" }', '"dcc.enabled" must be true or false'],
      ['{ "allowLan": 1 }', '"dcc.allowLan" must be true or false'],
      ['{ "downloads": "" }', '"dcc.downloads" must be a folder'],
      ['{ "maxSizeMB": 0 }', '"dcc.maxSizeMB" must be a whole number of MB'],
      ['{ "maxSizeMB": 1.5 }', '"dcc.maxSizeMB" must be a whole number of MB'],
      ['{ "publicAddress": "example.org" }', '"dcc.publicAddress" must be an IP address'],
      ['{ "publicAddress": "3232235777" }', '"dcc.publicAddress" must be an IP address'],
      ['{ "publicAddress": "fe80::1%en0" }', '"dcc.publicAddress" must be an IP address'],
      ['{ "publicAddress": "::ffff:1.2.3.4%en0" }', '"dcc.publicAddress" must be an IP address'],
      ['{ "publicAddress": "0.0.0.0" }', '"dcc.publicAddress" must be an address others can reach, not 0.0.0.0'],
      ['{ "publicAddress": "127.0.0.1" }', '"dcc.publicAddress" must be an address others can reach'],
      ['{ "publicAddress": "169.254.1.1" }', '"dcc.publicAddress" must be an address others can reach'],
      ['{ "ports": [80, 90] }', '"dcc.ports" must be the first and last port'],
      ['{ "ports": [5010, 5000] }', '"dcc.ports" must be the first and last port'],
      ['{ "ports": 5000 }', '"dcc.ports" must be the first and last port'],
      ['{ "passive": "yes" }', '"dcc.passive" must be one of "auto", "always", "never", not "yes"'],
      ['{ "passive": null }', '"dcc.passive" must be one of "auto", "always", "never", not null'],
    ]) {
      const err = loadError(`{ "dcc": ${text} }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toContain(message!);
    }
  });
});

describe("the ascii setting", () => {
  test("comes from the file, and --ascii or --no-ascii wins for one run", () => {
    expect(load('{ "ascii": true, "servers": [] }').ascii).toBe(true);
    expect(load('{ "ascii": true, "servers": [] }', "--no-ascii").ascii).toBe(false);
    expect(load('{ "servers": [] }').ascii).toBeUndefined();
    expect(load('{ "ascii": null }').ascii).toBeUndefined();
    expect(load('{ "servers": [] }', "--ascii").ascii).toBe(true);
    expect(load(null, "--ascii").ascii).toBe(true);
  });

  test("a value that is not a boolean is a ConfigError", () => {
    for (const value of ['"true"', "1"]) {
      const err = loadError(`{ "ascii": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(`honk.json: "ascii" must be true or false, not ${value}`);
    }
  });
});

describe("the timestamps setting", () => {
  test("comes from the file, and --timestamps wins for one run", () => {
    for (const value of ["HH:mm", "HH:mm:ss", "h:mm a", "none"]) {
      expect(load(`{ "timestamps": "${value}", "servers": [] }`).timestamps).toBe(value);
    }
    expect(load('{ "timestamps": "none" }', "--timestamps", "HH:mm:ss").timestamps).toBe("HH:mm:ss");
    expect(load(null, "--timestamps", "h:mm a").timestamps).toBe("h:mm a");
  });

  test("is unset when the key is missing or null", () => {
    expect(load('{ "servers": [] }').timestamps).toBeUndefined();
    expect(load('{ "timestamps": null }').timestamps).toBeUndefined();
    expect(load(null).timestamps).toBeUndefined();
  });

  test("an unknown format is kept, so honk can say so in *status", () => {
    expect(load('{ "timestamps": "hh:mm" }').timestamps).toBe("hh:mm");
  });

  test("a value that is not a string is a ConfigError", () => {
    for (const value of ["true", "24", '["HH:mm"]']) {
      const err = loadError(`{ "timestamps": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(
        `honk.json: "timestamps" must be a format such as "HH:mm", not ${value}`,
      );
    }
  });
});

describe("the nickColumnMax setting", () => {
  test("comes from the file, and is 16 when missing", () => {
    expect(load('{ "nickColumnMax": 20, "servers": [] }').display.nickColumnMax).toBe(20);
    expect(load('{ "servers": [] }').display.nickColumnMax).toBe(16);
    expect(load(null).display.nickColumnMax).toBe(16);
  });

  test("a value that is not a whole number from 8 to 32 is a ConfigError", () => {
    for (const value of ['"20"', "7", "12.5", "33"]) {
      const err = loadError(`{ "nickColumnMax": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(
        `honk.json: "nickColumnMax" must be a whole number from 8 to 32, not ${value}`,
      );
    }
  });
});

describe("the pasteConfirmLines setting", () => {
  test("comes from the file, and is 5 when missing; 0 turns the question off", () => {
    expect(load('{ "pasteConfirmLines": 20, "servers": [] }').display.pasteConfirmLines).toBe(20);
    expect(load('{ "pasteConfirmLines": 0, "servers": [] }').display.pasteConfirmLines).toBe(0);
    expect(load('{ "servers": [] }').display.pasteConfirmLines).toBe(5);
    expect(load(null).display.pasteConfirmLines).toBe(5);
  });

  test("a value that is not a whole number from 0 up is a ConfigError", () => {
    for (const value of ['"5"', "-1", "2.5", "true"]) {
      const err = loadError(`{ "pasteConfirmLines": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(
        `honk.json: "pasteConfirmLines" must be a whole number from 0 up (0: never ask), not ${value}`,
      );
    }
  });
});

describe("the joinPart setting", () => {
  test("comes from the file, and is \"all\" when missing", () => {
    for (const mode of JOIN_PART_MODES) {
      expect(load(`{ "joinPart": "${mode}", "servers": [] }`).display.joinPart).toBe(mode);
    }
    expect(load('{ "servers": [] }').display.joinPart).toBe("all");
    expect(load(null).display.joinPart).toBe("all");
  });

  test("any other value is a ConfigError", () => {
    for (const value of ['"some"', "true", '"SMART"']) {
      const err = loadError(`{ "joinPart": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(
        `honk.json: "joinPart" must be one of "all", "smart", "none", not ${value}`,
      );
    }
  });
});

test("null is the same as leaving out joinPart, density, images.preview and a server's authMethod", () => {
  const config = load(
    '{ "joinPart": null, "density": null, "images": { "preview": null }, "servers": [{ "host": "irc.example", "authMethod": null }] }',
  );
  expect([config.display.joinPart, config.display.density, config.images.preview]).toEqual(["all", "auto", "click"]);
  expect(config.servers[0]!.authMethod).toBeUndefined();
});

describe("the display keys App takes", () => {
  test("come together in one object, with the defaults for the keys the file leaves out", () => {
    expect(load('{ "density": "compact", "servers": [] }').display).toEqual({ ...DEFAULT_APP_DISPLAY, density: "compact" });
  });

  test("are read from any object that has some of them, and its other fields are left out", () => {
    // The keys at the top level, one of them unset, next to a field that is not one of them.
    const from = { servers: [], nickColumnMax: 24, joinPart: "smart" as const, density: undefined };
    expect(appDisplay(from)).toEqual({ ...DEFAULT_APP_DISPLAY, nickColumnMax: 24, joinPart: "smart" });
  });
});

describe("the density setting", () => {
  test("comes from the file, and is \"auto\" when missing", () => {
    expect(load('{ "density": "compact", "servers": [] }').display.density).toBe("compact");
    expect(load('{ "density": "comfortable", "servers": [] }').display.density).toBe("comfortable");
    expect(load('{ "servers": [] }').display.density).toBe("auto");
    expect(load(null).display.density).toBe("auto");
  });

  test("any other value is a ConfigError", () => {
    for (const value of ['"dense"', "true", '"Compact"']) {
      const err = loadError(`{ "density": ${value}, "servers": [] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(
        `honk.json: "density" must be one of "auto", "comfortable", "compact", not ${value}`,
      );
    }
  });
});

describe("the images settings", () => {
  test("missing keys take the defaults: a placeholder, nothing loaded until you ask", () => {
    expect(load('{ "servers": [] }').images).toEqual({ preview: "click", protocol: "auto" });
    expect(load(null).images).toEqual({ preview: "click", protocol: "auto" });
    expect(load('{ "images": { "preview": "off" }, "servers": [] }').images).toEqual({ preview: "off", protocol: "auto" });
    expect(load('{ "images": { "protocol": "blocks" }, "servers": [] }').images).toEqual({ preview: "click", protocol: "blocks" });
  });

  test("any other value is a ConfigError", () => {
    const cases: [string, string][] = [
      ['{ "images": "off" }', '"images" must be an object, such as {"preview": "off"}'],
      ['{ "images": { "preview": "auto" } }', '"images.preview" must be one of "click", "off", not "auto"'],
      ['{ "images": { "preview": false } }', '"images.preview" must be one of "click", "off", not false'],
      ['{ "images": { "protocol": "iterm2" } }', '"images.protocol" must be one of "auto", "kitty", "sixel", "blocks", not "iterm2"'],
    ];
    for (const [json, message] of cases) {
      const err = loadError(json);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(`honk.json: ${message}`);
    }
  });
});

describe("the logs settings", () => {
  test("missing keys take the defaults", () => {
    expect(load('{ "servers": [] }').logs).toEqual({
      enabled: true,
      retentionDays: 0,
      eventRetentionDays: 30,
      exclude: [],
    });
    expect(load('{ "logs": { "eventRetentionDays": 3 } }').logs?.eventRetentionDays).toBe(3);
  });

  test("a server keeps its logExclude", () => {
    const config = load('{ "servers": [ { "id": "libera", "host": "h", "logExclude": ["#secret"] } ] }');
    expect(config.servers[0]?.logExclude).toEqual(["#secret"]);
  });

  test("wrong values are a ConfigError that names the key", () => {
    expect(String(loadError('{ "logs": { "retentionDays": -1 } }'))).toContain("logs.retentionDays");
    expect(String(loadError('{ "logs": { "enabled": "yes" } }'))).toContain("logs.enabled");
    expect(String(loadError('{ "logs": { "exclude": "nickserv" } }'))).toContain("logs.exclude");
    expect(String(loadError('{ "logs": [] }'))).toContain('"logs"');
    expect(String(loadError('{ "servers": [ { "host": "h", "logExclude": "#a" } ] }'))).toContain(
      "logExclude",
    );
  });
});

describe("the highlights setting", () => {
  test("the top level and each server keep their words", () => {
    const config = load(
      '{ "highlights": ["honk"], "servers": [ { "id": "work", "host": "h", "highlights": ["deploy failed"] }, { "host": "g" } ] }',
    );
    expect(config.highlights).toEqual(["honk"]);
    expect(config.servers.map((s) => s.highlights)).toEqual([["deploy failed"], undefined]);
  });

  test("spaces at the ends of a word are dropped", () => {
    expect(load('{ "highlights": [" honk "], "servers": [] }').highlights).toEqual(["honk"]);
  });

  test("an empty word, a word that is not text, or no list is an error", () => {
    for (const highlights of ['[""]', '["honk", "  "]', "[1]", '"honk"']) {
      expect(String(loadError(`{ "highlights": ${highlights}, "servers": [] }`))).toContain('"highlights" must be a list of words');
      expect(String(loadError(`{ "servers": [ { "host": "h", "highlights": ${highlights} } ] }`))).toContain(
        '"highlights" must be a list of words',
      );
    }
  });
});

describe("the altNicks setting (#364)", () => {
  test("a server keeps its nicks in order", () => {
    const config = load('{ "servers": [ { "host": "h", "nick": "goose", "altNicks": ["goose_", "gooseirc"] }, { "host": "g" } ] }');
    expect(config.servers.map((s) => s.altNicks)).toEqual([["goose_", "gooseirc"], undefined]);
  });

  test("an empty list is the same as no list", () => {
    expect(load('{ "servers": [ { "host": "h", "altNicks": [] } ] }').servers[0]!.altNicks).toBeUndefined();
  });

  test("an empty nick, a nick with a space, a nick that is not text, or no list is an error", () => {
    for (const altNicks of ['[""]', '["goose irc"]', "[1]", '"goose_"']) {
      expect(String(loadError(`{ "servers": [ { "host": "h", "altNicks": ${altNicks} } ] }`))).toContain(
        '"altNicks" must be a list of nicks, such as ["goose_", "gooseirc"]',
      );
    }
  });
});

describe("the bridges setting (#769)", () => {
  test("a server keeps its Bridge bots", () => {
    expect(load('{ "servers": [ { "host": "h", "bridges": [" d "] } ] }').servers[0]!.bridges).toEqual(["d"]);
  });

  test("a mask, an empty nick, a nick with a space, or no list is an error", () => {
    for (const bridges of ['["d!*@bridge.example.org"]', '["d*"]', '[""]', '["d d"]', '"d"']) {
      expect(String(loadError(`{ "servers": [ { "host": "h", "bridges": ${bridges} } ] }`))).toContain(
        '"bridges" must be a list of nicks, such as ["d"]',
      );
    }
  });
});

describe("the proxy setting (#377)", () => {
  test("the top level and each server keep their proxy URL", () => {
    const config = load(
      '{ "proxy": "socks5h://127.0.0.1:9050", "servers": [ { "host": "h", "proxy": "socks5://10.0.0.2:1080" }, { "host": "g" } ] }',
    );
    expect(config.proxy).toBe("socks5h://127.0.0.1:9050");
    expect(config.servers.map((s) => s.proxy)).toEqual(["socks5://10.0.0.2:1080", undefined]);
  });

  test("an HTTP proxy is kept too, and an onion through it is no error: the proxy gets the name (#516)", () => {
    const config = load('{ "proxy": "http://proxy.example:3128", "servers": [ { "host": "abc.onion" }, { "host": "h", "proxy": "http://alice:pw@10.0.0.2:8080" } ] }');
    expect(config.proxy).toBe("http://proxy.example:3128");
    expect(config.servers.map((s) => s.proxy)).toEqual([undefined, "http://alice:pw@10.0.0.2:8080"]);
  });

  test("an https:// proxy is kept (#541)", () => {
    expect(load('{ "proxy": "https://proxy.example", "servers": [] }').proxy).toBe("https://proxy.example");
  });

  test("a URL honk can't use is an error that says why", () => {
    expect(String(loadError('{ "proxy": "ftp://127.0.0.1:8080", "servers": [] }'))).toContain(
      '"proxy" must start with "socks5://", "socks5h://", "http://" or "https://", such as "socks5h://127.0.0.1:9050", not "ftp://127.0.0.1:8080"',
    );
    expect(String(loadError('{ "servers": [ { "host": "h", "proxy": 9050 } ] }'))).toContain(
      '"proxy" of h must be a URL, such as "socks5h://127.0.0.1:9050", not 9050',
    );
  });

  test("an onion through a socks5:// proxy is an error, from the top level or its own proxy", () => {
    expect(String(loadError('{ "proxy": "socks5://127.0.0.1:9050", "servers": [ { "host": "abc.onion" } ] }'))).toContain(
      'only the proxy can look up the onion abc.onion, so "proxy" must start with "socks5h://", not "socks5://", such as "socks5h://127.0.0.1:9050"',
    );
    expect(String(loadError('{ "proxy": "socks5h://127.0.0.1:9050", "servers": [ { "host": "abc.onion", "proxy": "socks5://127.0.0.1:9150" } ] }'))).toContain(
      'such as "socks5h://127.0.0.1:9150"',
    );
    // socks5h, or a server's own socks5h over a top-level socks5, is fine.
    expect(load('{ "proxy": "socks5://127.0.0.1:1080", "servers": [ { "host": "abc.onion", "proxy": "socks5h://127.0.0.1:9050" }, { "host": "h" } ] }').servers).toHaveLength(2);
  });
});

describe("a server's own images setting (#545)", () => {
  test("a server keeps its images.preview; left out or null, it has none", () => {
    const config = load(
      '{ "servers": [ { "host": "h", "images": { "preview": "off" } }, { "host": "g", "images": { "preview": "click" } }, { "host": "f" }, { "host": "e", "images": { "preview": null } } ] }',
    );
    expect(config.servers.map((s) => s.images)).toEqual([{ preview: "off" }, { preview: "click" }, undefined, undefined]);
    // null is left out, as everywhere else.
    expect(load('{ "servers": [ { "host": "h", "images": { "preview": "off", "protocol": null } } ] }').servers[0]?.images).toEqual({ preview: "off" });
  });

  test("a wrong value, or the top-level-only protocol, is an error that names the server", () => {
    const cases: [string, string][] = [
      ['{ "host": "bnc.home.example", "images": { "preview": "auto" } }', '"images.preview" of bnc.home.example must be "click" or "off", not "auto"'],
      ['{ "host": "h", "images": "off" }', '"images" of h must be an object, such as {"preview": "off"}'],
      ['{ "host": "h", "images": { "Preview": "off" } }', '"images" of h has an unknown key "Preview": a server takes only "preview"'],
      ['{ "host": "h", "images": { "protocol": "kitty" } }', '"images.protocol" of h can\'t be set on a server, only at the top level: it depends on the terminal, not on the server'],
    ];
    for (const [server, message] of cases) {
      const err = loadError(`{ "servers": [ ${server} ] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect((err as Error).message).toEndWith(`honk.json: ${message}`);
    }
  });
});

describe("the regainNick setting (#469)", () => {
  test("is on unless false", () => {
    const config = load('{ "servers": [ { "host": "h" }, { "host": "g", "regainNick": false }, { "host": "f", "regainNick": true } ] }');
    expect(config.servers.map((s) => s.regainNick)).toEqual([undefined, false, undefined]);
  });

  test("a value that is not true or false is an error", () => {
    for (const value of ['"no"', "0", "null", "[]"]) {
      expect(String(loadError(`{ "servers": [ { "host": "h", "regainNick": ${value} } ] }`))).toContain(
        '"regainNick" must be true or false',
      );
    }
  });
});

describe("the onConnect setting (#363)", () => {
  test("a server keeps its commands in order", () => {
    const config = load('{ "servers": [ { "host": "h", "onConnect": ["/mode goose +x", "/msg bot hi"] }, { "host": "g" } ] }');
    expect(config.servers.map((s) => s.onConnect)).toEqual([["/mode goose +x", "/msg bot hi"], undefined]);
  });

  test("a line that is not a slash command is an error that names it", () => {
    expect(String(loadError('{ "servers": [ { "host": "h", "onConnect": ["/mode goose +x", "hello"] } ] }'))).toContain(
      '"onConnect" line 2 is not a slash command: it must start with "/", such as "/mode goose +x"',
    );
  });

  test("the error names the line by its number only: the line may be a password", () => {
    for (const line of ["msg NickServ IDENTIFY goose hunter2", "hunter2"]) {
      const error = String(loadError(`{ "servers": [ { "host": "h", "onConnect": ["${line}"] } ] }`));
      expect(error).toContain('"onConnect" line 1 is not a slash command');
      expect(error).not.toContain("hunter2");
    }
  });

  test("/delay takes seconds, more than 0 and at most 60", () => {
    const config = load('{ "servers": [ { "host": "h", "onConnect": ["/msg bot hi", "/delay 2", "/DELAY 0.5", "/raw MODE goose +x"] } ] }');
    expect(config.servers[0]!.onConnect).toEqual(["/msg bot hi", "/delay 2", "/DELAY 0.5", "/raw MODE goose +x"]);
    for (const line of ["/delay", "/delay abc", "/delay 0", "/delay -1", "/delay 61", "/delay 2 3", "/delay 1e1", "/delay Infinity"]) {
      expect(String(loadError(`{ "servers": [ { "host": "h", "onConnect": ["/msg bot hi", "${line}"] } ] }`))).toContain(
        '"onConnect" line 2: /delay takes the seconds to wait, more than 0 and at most 60, such as "/delay 2"',
      );
    }
  });

  test("an entry that is not text, or no list, is an error", () => {
    for (const onConnect of ["[1]", '"/mode goose +x"']) {
      expect(String(loadError(`{ "servers": [ { "host": "h", "onConnect": ${onConnect} } ] }`))).toContain(
        '"onConnect" must be a list of slash commands, such as ["/mode goose +x"]',
      );
    }
  });
});

describe("the ignore setting (#361)", () => {
  test("a server keeps its entries", () => {
    const config = load('{ "servers": [ { "id": "lab", "host": "h", "ignore": ["spambot", "*!*@1.2.3.4 ctcp"] }, { "host": "g" } ] }');
    expect(config.servers.map((s) => s.ignore)).toEqual([["spambot", "*!*@1.2.3.4 ctcp"], undefined]);
  });

  test("an unknown type, an empty entry, or no list is an error", () => {
    expect(String(loadError('{ "servers": [ { "host": "h", "ignore": ["bob shouts"] } ] }'))).toContain(
      '"ignore" has a wrong entry "bob shouts": Unknown type "shouts". The types are: msgs, notices, ctcp, joins, invites.',
    );
    expect(String(loadError('{ "servers": [ { "host": "h", "ignore": [" "] } ] }'))).toContain("An entry needs a nick or a mask.");
    expect(String(loadError('{ "servers": [ { "host": "h", "ignore": "bob" } ] }'))).toContain('"ignore" must be a list of masks');
  });
});

describe("tlsFingerprint", () => {
  const pin = "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2";
  const server = (value: unknown) =>
    `{ "servers": [ { "id": "bnc", "host": "h", "tlsFingerprint": ${JSON.stringify(value)} } ] }`;

  test("is kept in the form openssl prints", () => {
    expect(load(server(pin)).servers[0]?.tlsFingerprint).toBe(pin);
  });

  test("lowercase hex without colons means the same certificate", () => {
    const plain = "6cba6dcde5abd0547f7aa8648d847676ec531f4ac70b76ce340305b82de5f2a2";
    expect(load(server(plain)).servers[0]?.tlsFingerprint).toBe(pin);
  });

  test("a server without it has none", () => {
    expect(load('{ "servers": [ { "host": "h" } ] }').servers[0]?.tlsFingerprint).toBeUndefined();
  });

  test("a server without TLS can't have one: honk would never check it", () => {
    for (const plain of ['"tls": false', '"port": 6667']) {
      const text = `{ "servers": [ { "host": "h", ${plain}, "tlsFingerprint": ${JSON.stringify(pin)} } ] }`;
      expect(String(loadError(text))).toContain('"tlsFingerprint" needs TLS');
    }
  });

  test("a value that is not a SHA-256 fingerprint is a ConfigError", () => {
    for (const bad of ["abc", pin.slice(0, -3), `${pin}:00`, 42, "ZZ" + pin.slice(2)]) {
      expect(String(loadError(server(bad)))).toContain('"tlsFingerprint" must be a SHA-256 fingerprint');
    }
  });
});

describe("tlsServerName (#489)", () => {
  const server = (value: unknown, more = "") =>
    `{ "servers": [ { "id": "tunnel", "host": "127.0.0.1"${more}, "tlsServerName": ${JSON.stringify(value)} } ] }`;

  test("is kept, without a trailing dot", () => {
    expect(load(server("irc.libera.chat")).servers[0]?.tlsServerName).toBe("irc.libera.chat");
    expect(load(server("irc.libera.chat.")).servers[0]?.tlsServerName).toBe("irc.libera.chat");
    expect(load(server("IRC.Libera.Chat")).servers[0]?.tlsServerName).toBe("irc.libera.chat");
    expect(load(server("bnc_1.home")).servers[0]?.tlsServerName).toBe("bnc_1.home");
    expect(load(server("irc.bücher.example")).servers[0]?.tlsServerName).toBe("irc.xn--bcher-kva.example");
  });

  test("a server without it has none", () => {
    expect(load('{ "servers": [ { "host": "h" } ] }').servers[0]?.tlsServerName).toBeUndefined();
  });

  test("an IP address, an empty name, a space or a control character is a ConfigError", () => {
    const notNames = ["irc.libera.chat:6697", "ircs://irc.libera.chat", "*.libera.chat", "[::1]", "a..b", "-a.test"];
    for (const bad of ["192.0.2.5", "::1", "", ".", "irc libera.chat", "irc.libera.chat\n", "a\u0000b", 42, ...notNames]) {
      expect(String(loadError(server(bad)))).toContain('"tlsServerName" must be a host name, such as "irc.libera.chat"');
    }
  });

  test("a server without TLS can't have one: honk would never send it", () => {
    for (const plain of [', "tls": false', ', "port": 6667']) {
      expect(String(loadError(server("irc.libera.chat", plain)))).toContain('"tlsServerName" needs TLS');
    }
  });
});

describe("authMethod", () => {
  test("an unknown value is a ConfigError that names the allowed ones (#157)", () => {
    const err = String(loadError('{ "servers": [ { "host": "h", "password": "p", "authMethod": "external" } ] }'));
    expect(err).toContain('"authMethod" must be one of "sasl", "scram", "saslExternal", "NickServ", not "external"');
  });

  test("scram with a password is accepted (#376)", () => {
    expect(load('{ "servers": [ { "host": "h", "password": "p", "authMethod": "scram" } ] }').servers[0]).toMatchObject({ authMethod: "scram", password: "p" });
  });

  test("saslExternal without tlsCert is a ConfigError: the server would answer 904", () => {
    const err = String(loadError('{ "servers": [ { "host": "h", "authMethod": "saslExternal" } ] }'));
    expect(err).toContain('"authMethod": "saslExternal" logs in with a client certificate: set "tlsCert" and "tlsKey" for h');
  });
});

describe("a server set to log in without a password", () => {
  test("is a ConfigError for sasl and NickServ, naming the server and both ways out", () => {
    for (const method of ["sasl", "scram", "NickServ"]) {
      const err = loadError(`{ "servers": [ { "id": "libera", "host": "irc.libera.chat", "authMethod": "${method}" } ] }`);
      expect(err).toBeInstanceOf(ConfigError);
      expect(String(err)).toContain(
        `server "libera" uses authMethod "${method}" but has no password. Add "password" or "passwordCommand" (or start honk with --server irc.libera.chat --password <password>), or remove "authMethod" to connect without logging in.`,
      );
    }
  });

  test("is fine when --password gives the password", () => {
    for (const method of ["sasl", "NickServ"]) {
      const text = `{ "servers": [ { "id": "libera", "host": "irc.libera.chat", "authMethod": "${method}" } ] }`;
      expect(load(text, "--server", "irc.libera.chat", "--password", "hunter2").servers[0]).toMatchObject({ id: "libera", authMethod: method, password: "hunter2" });
    }
  });

  test("a server with no authMethod and no password connects without logging in, as before", () => {
    expect(load('{ "servers": [ { "host": "h" } ] }').servers[0]?.authMethod).toBeUndefined();
  });
});

describe("passwordCommand (#429)", () => {
  test("a server with passwordCommand logs in with SASL, as with a password", () => {
    const text = '{ "servers": [ { "host": "h", "passwordCommand": ["pass", "show", "libera"] } ] }';
    expect(load(text).servers[0]).toMatchObject({ passwordCommand: ["pass", "show", "libera"], authMethod: "sasl" });
  });

  test("password and passwordCommand on the same server is a ConfigError", () => {
    const err = loadError('{ "servers": [ { "host": "h", "password": "p", "passwordCommand": ["pass", "show", "h"] } ] }');
    expect(err).toBeInstanceOf(ConfigError);
    expect(String(err)).toContain('h has both "password" and "passwordCommand": keep one');
  });

  test("--password comes next to passwordCommand, which stays so /save knows the file has it, and --sasl takes passwordCommand as the password", () => {
    const text = '{ "servers": [ { "id": "libera", "host": "irc.libera.chat", "passwordCommand": ["pass", "show", "libera"] } ] }';
    const typed = load(text, "--server", "irc.libera.chat", "--password", "hunter2").servers[0]!;
    expect(typed).toMatchObject({ password: "hunter2", passwordCommand: ["pass", "show", "libera"] });
    expect(load(text, "--server", "irc.libera.chat", "--sasl").servers[0]).toMatchObject({ passwordCommand: ["pass", "show", "libera"], authMethod: "sasl" });
  });

  test("a command that is not a list of words is a ConfigError, also for serverPasswordCommand", () => {
    for (const bad of ['"pass show h"', "[]", '[""]', '["pass", 3]']) {
      for (const key of ["passwordCommand", "serverPasswordCommand"]) {
        const err = loadError(`{ "servers": [ { "host": "h", "${key}": ${bad} } ] }`);
        expect(err).toBeInstanceOf(ConfigError);
        expect(String(err)).toContain(`"${key}" must be a command as a list of words, such as ["pass", "show", "libera"], not ${JSON.stringify(JSON.parse(bad))}`);
      }
    }
  });
});

describe("tlsCert and tlsKey", () => {
  // Made once, as text: openssl takes a while, and each test's temp folder goes away.
  let mine: { cert: string; key: string };
  let otherKey: string;
  beforeAll(() => {
    const made = makeSelfSignedCert(tempDir("config"), "goose");
    mine = { cert: readFileSync(made.certPath, "utf-8"), key: readFileSync(made.keyPath, "utf-8") };
    otherKey = readFileSync(makeSelfSignedCert(tempDir("config"), "someone-else").keyPath, "utf-8");
  });

  /** A config folder with cert.pem and key.pem, and the config file in it holding `server`. */
  function loadIn(server: Record<string, unknown>) {
    const dir = tempDir("config");
    writeFileSync(join(dir, "cert.pem"), mine.cert);
    writeFileSync(join(dir, "key.pem"), mine.key);
    const path = join(dir, "honk.json");
    writeFileSync(path, JSON.stringify({ servers: [{ host: "h", ...server }] }));
    return { dir, load: (...argv: string[]) => loadConfig(["--config", path, ...argv]) };
  }

  test("the files are read when the config loads; a relative path starts at the config file's folder", () => {
    const { load } = loadIn({ authMethod: "saslExternal", tlsCert: "cert.pem", tlsKey: "key.pem" });
    expect(load().servers[0]?.clientCert).toEqual(mine);
  });

  test("an absolute path is used as it is, and one file can hold both", () => {
    const both = join(tempDir("config"), "both.pem");
    writeFileSync(both, mine.cert + mine.key);
    const { load } = loadIn({ tlsCert: both, tlsKey: both });
    expect(load().servers[0]?.clientCert).toEqual({ cert: mine.cert + mine.key, key: mine.cert + mine.key });
  });

  test("a server without them has no certificate, even with a clientCert written in the file", () => {
    expect(load('{ "servers": [ { "host": "h" } ] }').servers[0]?.clientCert).toBeUndefined();
    expect(load('{ "servers": [ { "host": "h", "clientCert": { "cert": "x", "key": "y" } } ] }').servers[0]?.clientCert).toBeUndefined();
  });

  test("a key that is not the certificate's, or a file that is not PEM, is a ConfigError", () => {
    const { dir, load } = loadIn({ tlsCert: "cert.pem", tlsKey: "other.pem" });
    writeFileSync(join(dir, "other.pem"), otherKey);
    expect(() => load()).toThrow(`the key in "tlsKey" ${join(dir, "other.pem")} does not belong to the certificate`);
    expect(() => loadIn({ tlsCert: "key.pem", tlsKey: "cert.pem" }).load()).toThrow("must be a certificate and its private key, as PEM files");
  });

  test("one without the other is a ConfigError", () => {
    for (const server of [{ tlsCert: "cert.pem" }, { tlsKey: "key.pem" }, { tlsCert: 1, tlsKey: "key.pem" }]) {
      expect(() => loadIn(server).load()).toThrow('"tlsCert" and "tlsKey" go together');
    }
  });

  test("a file honk can't read is a ConfigError that names it", () => {
    const { dir, load } = loadIn({ tlsCert: "missing.pem", tlsKey: "key.pem" });
    expect(() => load()).toThrow(`can't read "tlsCert" ${join(dir, "missing.pem")}: ENOENT`);
  });

  test("a server without TLS can't show a certificate, in the file or with --no-tls", () => {
    const pair = { tlsCert: "cert.pem", tlsKey: "key.pem" };
    expect(() => loadIn({ tls: false, ...pair }).load()).toThrow('"tlsCert" needs TLS, but h is set to plain text');
    // With the port, --no-tls picks the TLS server (matchesTarget).
    expect(() => loadIn(pair).load("--server", "h", "--port", "6697", "--no-tls")).toThrow('"tlsCert" needs TLS');
  });
});

describe("a server on the command line", () => {
  /** loadConfig with an empty config file, so ~/.config does not count. */
  function load(args: string[], file = "{}") {
    const path = join(tempDir("config"), "config.json");
    writeFileSync(path, file);
    return loadConfig(["--config", path, ...args]);
  }

  test("an ircs URL gives the host, port and nick, and its channels wait for Enter", () => {
    const config = load(["ircs://alex@irc.oftc.net:9999/#oftc,asahi-dev"]);
    expect(config.servers).toMatchObject([{ host: "irc.oftc.net", port: 9999, tls: true, nick: "alex", channels: [] }]);
    expect(config.link).toEqual({ serverId: "irc.oftc.net", channels: ["#oftc", "#asahi-dev"] });
  });

  test("--sasl without a password is an error: honk would connect without logging in (#157)", () => {
    expect(() => load(["--server", "irc.example.org", "--sasl"])).toThrow(new ConfigError("--sasl needs --password, unless the server in your config has a password, a passwordCommand, or uses saslExternal"));
    expect(load(["--server", "irc.example.org", "--sasl", "--password", "p"]).servers[0]).toMatchObject({ password: "p", authMethod: "sasl" });
    // A configured server's own password counts.
    const file = JSON.stringify({ servers: [{ id: "ex", host: "irc.example.org", password: "p" }] });
    expect(load(["--server", "irc.example.org", "--sasl"], file).servers[0]).toMatchObject({ id: "ex", password: "p" });
  });

  test("--sasl switches a configured NickServ server to SASL PLAIN, and keeps saslExternal and scram", () => {
    const nickserv = JSON.stringify({ servers: [{ id: "ex", host: "irc.example.org", password: "p", authMethod: "NickServ" }] });
    const scram = JSON.stringify({ servers: [{ id: "ex", host: "irc.example.org", password: "p", authMethod: "scram" }] });
    expect(load(["--server", "irc.example.org", "--sasl"], scram).servers[0]).toMatchObject({ authMethod: "scram" });
    expect(load(["--server", "irc.example.org", "--sasl"], nickserv).servers[0]).toMatchObject({ authMethod: "sasl", password: "p" });
    expect(load(["--server", "irc.example.org", "--sasl", "--password", "x"], nickserv).servers[0]).toMatchObject({ authMethod: "sasl", password: "x" });
    const dir = tempDir("config");
    makeSelfSignedCert(dir, "goose");
    const external = JSON.stringify({ servers: [{ id: "ex", host: "irc.example.org", authMethod: "saslExternal", tlsCert: join(dir, "cert.pem"), tlsKey: join(dir, "key.pem") }] });
    expect(load(["--server", "irc.example.org", "--sasl"], external).servers[0]).toMatchObject({ authMethod: "saslExternal" });
    // --password alone keeps the configured method.
    expect(load(["--server", "irc.example.org", "--password", "x"], nickserv).servers[0]).toMatchObject({ authMethod: "NickServ", password: "x" });
    expect(load(["--server", "irc.example.org", "--password", "x"], external).servers[0]).toMatchObject({ authMethod: "saslExternal" });
    // Without a password, --sasl on a configured server is still the --sasl error.
    const bare = JSON.stringify({ servers: [{ id: "ex", host: "irc.example.org" }] });
    expect(() => load(["--server", "irc.example.org", "--sasl"], bare)).toThrow("--sasl needs --password");
  });

  test("a link does not add its channels to a configured server's, which join as before", () => {
    const file = JSON.stringify({ servers: [{ id: "libera", host: "irc.libera.chat", channels: { "#honk": {} } }] });
    const config = load(["ircs://irc.libera.chat/#trap,#honk"], file);
    expect(config.servers[0]?.channels).toEqual(["#honk"]);
    expect(config.link).toEqual({ serverId: "libera", channels: ["#trap", "#honk"] });
  });

  test("a server the config file does not have is marked as added, and whether a link added it", () => {
    expect(load(["--server", "irc.example.org"]).addedServer).toEqual({ id: "irc.example.org", nickGiven: false, link: false });
    expect(load(["ircs://irc.example.org"]).addedServer).toEqual({ id: "irc.example.org", nickGiven: false, link: true });
    expect(load(["ircs://alex@irc.example.org"]).addedServer).toEqual({ id: "irc.example.org", nickGiven: true, link: true, linkNick: true });
    // A --nick you type is yours, not the link's.
    expect(load(["ircs://alex@irc.example.org", "--nick", "bob"]).addedServer).toEqual({ id: "irc.example.org", nickGiven: true, link: true });
    const file = JSON.stringify({ servers: [{ id: "ex", host: "irc.example.org" }] });
    expect(load(["ircs://irc.example.org/#more"], file).addedServer).toBeUndefined();
    expect(load([], file).addedServer).toBeUndefined();
  });

  test("the key in a URL is for this run only, not in the server's config (#319)", () => {
    const config = load(["ircs://irc.example.org/#secret?key123"]);
    expect(config.link).toEqual({ serverId: "irc.example.org", channels: ["#secret"], keys: { "#secret": "key123" } });
    expect(JSON.stringify(config.servers)).not.toContain("key123");
    const file = JSON.stringify({ servers: [{ id: "ex", host: "irc.example.org" }] });
    expect(load(["ircs://irc.example.org/#secret?key123"], file).link).toEqual({
      serverId: "ex",
      channels: ["#secret"],
      keys: { "#secret": "key123" },
    });
    expect(load(["ircs://irc.example.org/#secret"]).link?.keys).toBeUndefined();
    expect(load(["ircs://irc.example.org"]).link).toBeUndefined();
  });

  test("a URL after a flag that takes no value is still the server; a typed --channel joins at once", () => {
    const config = load(["--ascii", "irc://irc.example.org/honk", "--channel", "#more"]);
    expect(config.ascii).toBe(true);
    expect(config.servers).toMatchObject([{ host: "irc.example.org", port: 6667, tls: false, channels: ["#more"] }]);
    expect(config.link?.channels).toEqual(["#honk"]);
  });

  test("--server and the config file use the /connect rule: TLS on any port but 6667", () => {
    expect(load(["--server", "irc.example.org:7000"]).servers).toMatchObject([{ port: 7000, tls: true }]);
    expect(load(["--server", "irc.example.org:6667"]).servers).toMatchObject([{ port: 6667, tls: false }]);
    expect(load(["--server", "irc.example.org:6667", "--tls"]).servers).toMatchObject([{ port: 6667, tls: true }]);
    const file = JSON.stringify({ servers: [{ host: "a.example.org", port: 6667 }, { host: "b.example.org" }] });
    expect(load([], file).servers).toMatchObject([
      { port: 6667, tls: false },
      { port: 6697, tls: true },
    ]);
    expect(load(["--server", "irc.example.org", "--no-tls"]).servers).toMatchObject([{ port: 6667, tls: false }]);
  });

  test("an ircs URL never takes over a plain-text server on the same host", () => {
    const file = JSON.stringify({ servers: [{ id: "irc.libera.chat", host: "irc.libera.chat", port: 6667, tls: false }] });
    expect(load(["ircs://irc.libera.chat/"], file).servers).toMatchObject([
      { id: "irc.libera.chat:6697", port: 6697, tls: true },
      { id: "irc.libera.chat", port: 6667, tls: false },
    ]);
  });

  describe("an irc:// link to a config server keeps its TLS and port", () => {
    const file = JSON.stringify({
      servers: [{ id: "libera", host: "irc.libera.chat", port: 6697, tls: true, nick: "alex", password: "hunter2" }],
    });

    test("with the server's port: still TLS, and the password stays on that TLS server", () => {
      expect(load(["irc://irc.libera.chat:6697/"], file).servers).toEqual([
        expect.objectContaining({ id: "libera", port: 6697, tls: true, password: "hunter2" }),
      ]);
    });

    test("with no port: the config server, not a new plain-text one", () => {
      const config = load(["irc://irc.libera.chat/#honk"], file);
      expect(config.servers).toEqual([expect.objectContaining({ id: "libera", port: 6697, tls: true, nick: "alex" })]);
      expect(config.link).toEqual({ serverId: "libera", channels: ["#honk"] });
      expect(config.addedServer).toBeUndefined();
    });

    test("--no-tls, typed by the user, still switches it to plain text", () => {
      expect(load(["irc://irc.libera.chat:6697/", "--no-tls"], file).servers).toEqual([
        expect.objectContaining({ id: "libera", port: 6697, tls: false }),
      ]);
    });

    test("a link to a host honk does not know is plain text on 6667, as before", () => {
      expect(load(["irc://irc.oftc.net/"], file).servers[0]).toMatchObject({ host: "irc.oftc.net", port: 6667, tls: false });
    });

    test("with no port, a plain-text server on 6667 of that host is the one it names", () => {
      const two = JSON.stringify({
        servers: [
          { id: "tls", host: "irc.libera.chat", port: 6697 },
          { id: "plain", host: "irc.libera.chat", port: 6667 },
        ],
      });
      expect(load(["irc://irc.libera.chat/#honk"], two).link).toEqual({ serverId: "plain", channels: ["#honk"] });
    });

    test("a link to a host not in the config says so, so that a remembered server keeps its TLS too", () => {
      expect(load(["irc://irc.oftc.net/"]).addedServer).toEqual({ id: "irc.oftc.net", nickGiven: false, link: true, plainLink: {} });
      expect(load(["irc://irc.oftc.net:7000/"]).addedServer?.plainLink).toEqual({ port: 7000 });
      expect(load(["irc://irc.oftc.net/", "--no-tls"]).addedServer?.plainLink).toBeUndefined();
      expect(load(["ircs://irc.oftc.net/"]).addedServer?.plainLink).toBeUndefined();
    });
  });

  test("--server and a URL together is an error", () => {
    expect(() => load(["--server", "irc.libera.chat", "ircs://irc.oftc.net/"])).toThrow("not both");
  });

  test("a bad URL says what is wrong", () => {
    expect(() => load(["ircs://irc.example.org:abc"])).toThrow("Invalid port: abc");
  });

  test("a link with a control or invisible character is a ConfigError, so honk does not start", () => {
    const start = () => load(["ircs://irc.libera.chat/%1B%5D52%3Bc%3BaGk%3D%07x"]);
    expect(start).toThrow(ConfigError);
    expect(start).toThrow("The link's channel has a control or invisible character.");
  });

  test("a link with a space is a ConfigError too (#471)", () => {
    const start = () => load(["ircs://irc.libera.chat/#x%20y"]);
    expect(start).toThrow(ConfigError);
    expect(start).toThrow("The link's channel has a space.");
  });
});

describe("which config file honk reads", () => {
  /**
   * Runs loadConfig(argv) in a new process started in `cwd`, with HOME set to `home`, and
   * returns the theme and path it read. A process of its own, so the test changes
   * neither this process's folder nor its HOME.
   */
  function loadFrom(cwd: string, home: string, argv: string[] = []): { theme?: string; path?: string } {
    const script = `import { loadConfig } from ${JSON.stringify(join(import.meta.dir, "config.ts"))};
const c = loadConfig(${JSON.stringify(argv)}); console.log(JSON.stringify({ theme: c.theme, path: c.path }));`;
    const run = Bun.spawnSync([process.execPath, "-e", script], { cwd, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config") } });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
    return JSON.parse(run.stdout.toString());
  }

  test("without --config, the file in the home folder, never ./honk.json; with --config, that file", () => {
    const home = tempDir("home");
    const folder = tempDir("cloned");
    writeFileSync(join(folder, "honk.json"), '{ "theme": "dracula" }');
    expect(loadFrom(folder, home)).toEqual({});
    const path = join(home, ".config", "honk", "config.json");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '{ "theme": "nord" }');
    expect(loadFrom(folder, home)).toEqual({ theme: "nord", path });
    expect(loadFrom(folder, home, ["--config", "honk.json"]).theme).toBe("dracula");
  });
});

describe("configNotice", () => {
  const home = "/home/goose";

  test("names the file honk read, with ~ for the home folder", () => {
    expect(configNotice({ path: `${home}/.config/honk/config.json`, read: true }, home)).toBe(
      "Read the config from ~/.config/honk/config.json.",
    );
    expect(configNotice({ path: "/etc/honk.json", read: true }, home)).toBe("Read the config from /etc/honk.json.");
  });

  test("says when there is no config file", () => {
    expect(configNotice({ path: `${home}/.config/honk/config.json`, read: false }, home)).toBe(
      "No config file at ~/.config/honk/config.json.",
    );
  });
});

test("flaggedSettings: the settings a flag sets for this run", () => {
  expect(flaggedSettings(["--theme", "nord", "--no-mouse", "--server", "irc.libera.chat"])).toEqual(["theme", "mouse"]);
  expect(flaggedSettings(["--ascii", "--timestamps", "HH:mm:ss"])).toEqual(["timestamps", "ascii"]);
  expect(flaggedSettings([])).toEqual([]);
});

test("flaggedSettings: each setting with a flag takes it, and a boolean flag takes no value", () => {
  for (const key of Object.keys(SETTINGS) as SettingKey[]) {
    const flag = SETTINGS[key].flag;
    if (flag === "string") expect(flaggedSettings([`--${key}`, "x"])).toEqual([key]);
    // The URL after a boolean flag stays the server, as with --ascii ircs://irc.libera.chat.
    if (flag === "boolean") expect(flaggedSettings([`--${key}`, "ircs://irc.libera.chat"])).toEqual([key]);
  }
});

describe("channels: a map of each channel to its settings", () => {
  const read = (channels: unknown) => readChannels("honk.json", "irc.example.org", channels);
  const fails = (channels: unknown) => {
    try {
      read(channels);
    } catch (err) {
      return (err as Error).message;
    }
    return "no error";
  };

  test("keeps the order, and gives the keys", () => {
    expect(read({ "#honk": {}, "#locked": { key: "sekrit" } })).toEqual({
      channels: ["#honk", "#locked"],
      channelKeys: { "#locked": "sekrit" },
    });
    expect(read({ "#honk": {} })).toEqual({ channels: ["#honk"] });
    expect(read(undefined)).toEqual({ channels: [] });
  });

  test("the list of honk 0.3 shows the map to write", () => {
    expect(fails(["#honk", "#rust"])).toBe(
      'honk.json: "channels" of irc.example.org is a list. Write it as a map of channels: "channels": { "#honk": {}, "#rust": {} }',
    );
  });

  test("a wrong channel, setting or key says what is wrong, and never shows the key", () => {
    expect(fails({ "#a b": {} })).toContain("can't be a channel");
    expect(fails({ "#honk": "sekrit" })).toBe('honk.json: "#honk" in "channels" of irc.example.org must be {} or {"key": "..."}');
    expect(fails({ "#honk": { kye: "sekrit" } })).toContain('has "kye": a channel takes only "key"');
    const bad = fails({ "#locked": { key: "sek rit" } });
    expect(bad).toContain('the "key" of "#locked"');
    expect(bad).not.toContain("sek rit");
    expect(fails({ "#locked": { key: "" } })).toContain('the "key" of "#locked"');
  });
});

test("two names of one channel, by case, are an error", () => {
  expect(() => readChannels("honk.json", "h", { "#Honk": { key: "a" }, "#honk": {} })).toThrow(
    'honk.json: "channels" of h has "#Honk" and "#honk", one channel to the server: keep one',
  );
});
