// Checks that each source file imports only from the layers its own layer
// may use. The layers are the future packages from ADR 0008: the IRC protocol,
// the Core, and the Clients (today only the TUI).
//
//   app       index.tsx and the other wiring; may import anything
//   tui       the terminal Client
//   core      connections, the Log, state, config
//   protocol  the IRC protocol layer
//   shared    small helpers that know nothing of the Core or a Client
//
// A layer may import its own layer and the layers listed in ALLOWED.

import { expect, test } from "bun:test";
import { dirname, relative, resolve } from "node:path";
import { Glob } from "bun";

type Layer = "app" | "tui" | "core" | "protocol" | "shared";

// The first matching entry decides a file's layer. A folder ends with "/".
const LAYERS: [string, Layer][] = [
  ["src/irc/protocol/", "protocol"],

  ["src/irc/", "core"],
  ["src/log/", "core"],
  ["src/images/", "core"],
  ["src/config.ts", "core"],
  ["src/configServers.ts", "core"],
  ["src/configValues.ts", "core"],
  ["src/connectTarget.ts", "core"],
  ["src/notify.ts", "core"],
  ["src/settings.ts", "core"],
  ["src/settingsFile.ts", "core"],
  ["src/state.ts", "core"],
  ["src/types.ts", "core"],

  ["src/ui/", "tui"],
  ["src/themes/", "tui"],
  ["src/App.tsx", "tui"],
  ["src/bell.ts", "tui"],
  ["src/clientSettings.ts", "tui"],
  ["src/clipboard.ts", "tui"],
  ["src/keyConfig.ts", "tui"],
  ["src/keys.ts", "tui"],
  ["src/notifyProtocol.ts", "tui"],
  ["src/openUrl.ts", "tui"],
  ["src/optionKeyHint.ts", "tui"],
  ["src/programStatus.ts", "tui"],
  ["src/terminalInput.ts", "tui"],
  ["src/terminalTitle.ts", "tui"],
  ["src/theme.ts", "tui"],

  ["src/net/", "shared"],
  ["src/clock.ts", "shared"],
  ["src/docsPages.ts", "shared"],
  ["src/docsUrl.ts", "shared"],
  ["src/passwordCommand.ts", "shared"],
  ["src/safeText.ts", "shared"],
  ["src/schemaParts.ts", "shared"],
  ["src/shownPath.ts", "shared"],
  ["src/version.ts", "shared"],
  ["src/writeFileAtomic.ts", "shared"],

  ["src/index.tsx", "app"],
  ["src/cli.ts", "app"],
  ["src/configSchema.ts", "app"],
  ["src/updateCheck.ts", "app"],
  ["src/upgrade.ts", "app"],
];

const ALLOWED: Record<Layer, Layer[]> = {
  app: ["tui", "core", "protocol", "shared"],
  tui: ["core", "protocol", "shared"],
  core: ["protocol", "shared"],
  protocol: ["shared"],
  shared: [],
};

// Breaks that exist today, sorted. Each fix removes its line here; the test
// fails when a line is fixed but still listed, so this list only shrinks.
const KNOWN: string[] = [
  "src/App.tsx (tui) imports src/updateCheck.ts (app)",
  "src/config.ts (core) imports src/keyConfig.ts (tui)",
  "src/images/protocol.ts (core) imports src/notifyProtocol.ts (tui)",
  "src/irc/commands.ts (core) imports src/keys.ts (tui)",
  "src/irc/slashCommands.ts (core) imports src/keys.ts (tui)",
  "src/settings.ts (core) imports src/notifyProtocol.ts (tui)",
  "src/settings.ts (core) imports src/themes/index.ts (tui)",
  "src/settings.ts (core) imports src/ui/timeFormat.ts (tui)",
  "src/types.ts (core) imports src/keys.ts (tui)",
];

// Tests and fakes may import anything: they are not part of a package.
const isTestSupport = (path: string) => /\.test\.tsx?$|\/testing\.ts$|\/test[A-Z]\w*\.tsx?$|\/fake[A-Z]\w*\.tsx?$/.test(path);

const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;

function layerOf(path: string): Layer | undefined {
  return LAYERS.find(([prefix]) => (prefix.endsWith("/") ? path.startsWith(prefix) : path === prefix))?.[1];
}

// Paths are relative to the repo root, wherever bun test runs from.
const ROOT = resolve(import.meta.dir, "..");

async function findBreaks() {
  const breaks: string[] = [];
  const unplaced: string[] = [];
  for await (const file of new Glob("src/**/*.{ts,tsx}").scan(ROOT)) {
    if (isTestSupport(file)) continue;
    const from = layerOf(file);
    if (!from) {
      unplaced.push(file);
      continue;
    }
    for (const [, spec] of (await Bun.file(resolve(ROOT, file)).text()).matchAll(IMPORT)) {
      if (!spec?.startsWith(".")) continue; // a package, such as react
      const target = relative(ROOT, resolve(ROOT, dirname(file), spec));
      if (!target.startsWith("src/")) {
        breaks.push(`${file} (${from}) imports ${target} (outside src)`);
        continue;
      }
      const to = layerOf(target);
      // A file with no layer is reported by the first test, unless it is test support.
      if (!to && isTestSupport(target)) breaks.push(`${file} (${from}) imports ${target} (test support)`);
      if (to && to !== from && !ALLOWED[from].includes(to)) breaks.push(`${file} (${from}) imports ${target} (${to})`);
    }
  }
  return { breaks: [...new Set(breaks)].sort(), unplaced: unplaced.sort() };
}

const { breaks, unplaced } = await findBreaks();

test("every source file has a layer", () => {
  expect(unplaced).toEqual([]);
});

test("no import crosses a layer boundary the wrong way", () => {
  // A new break shows as an added line, a fixed one still in KNOWN as a removed line.
  expect(breaks).toEqual(KNOWN);
});
