/**
 * For a test that changes a server's config while honk runs: it writes the config file
 * and runs /reload, as you would by hand. Give the IrcManager a `configPath` first:
 *
 *   const configPath = testConfigPath();
 *   m = new IrcManager({ configPath });
 *   ...
 *   reloadWith(m, configPath, [{ ...server().config, realname: "new" }]);
 *   // -> "Reloaded .../config.json: reconnected alpha."
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir } from "../testTempDir.ts";
import type { ServerConfig } from "../types.ts";
import { type IrcManager, NO_CLIENT_CHANGES } from "./manager.ts";

/** A config file path in a new temp folder, deleted after the current test. */
export function testConfigPath(): string {
  return join(tempDir("reload"), "config.json");
}

/**
 * Writes `servers` as the config file and runs /reload. Returns the first line /reload says.
 * The file has no settings, so /reload puts each core setting back to its default.
 */
export function reloadWith(m: IrcManager, configPath: string, servers: ServerConfig[]): string | undefined {
  writeFileSync(configPath, JSON.stringify({ servers: servers.map(fileEntry) }, null, 2));
  return m.reloadConfig(NO_CLIENT_CHANGES).lines[0]?.text;
}

/** `config` as the file writes it: "channels" is a map, with each key inside its channel. */
export function fileEntry(config: ServerConfig): Record<string, unknown> {
  const { channels, channelKeys, ...rest } = config;
  if (channels === undefined) return rest;
  return { ...rest, channels: Object.fromEntries(channels.map((c) => [c, channelKeys?.[c] ? { key: channelKeys[c] } : {}])) };
}
