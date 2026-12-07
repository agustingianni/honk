import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CHECK_INTERVAL_MS,
  checkForUpdate,
  checkForUpdateNow,
  defaultCachePath,
  noticeLines,
  readCache,
  updateCheckDisabled,
  type UpdateCheckOptions,
} from "./updateCheck.ts";
import type { UpdateNotice } from "./types.ts";
import { REPO } from "./version.ts";
import { tempDir } from "./testTempDir.ts";

// A fake github.com. `mode` picks how it answers the releases/latest page.
let mode: "ok" | "error" | "hang" = "ok";
let latestTag = "v0.3.0";
let requests = 0;

const server = Bun.serve({
  port: 0,
  async fetch(req): Promise<Response> {
    requests++;
    const { origin, pathname } = new URL(req.url);
    if (pathname !== `/${REPO}/releases/latest`) return new Response("not found", { status: 404 });
    if (mode === "error") return new Response("unavailable", { status: 503 });
    // Until honk gives up and closes the request: never on its own.
    if (mode === "hang") await new Promise((done) => req.signal.addEventListener("abort", done));
    const location = `${origin}/${REPO}/releases/tag/${latestTag}`;
    return new Response(null, { status: 302, headers: { location } });
  },
});

const NOW = 1_800_000_000_000;
let cachePath: string;
let notices: string[];
let updates: UpdateNotice[];

function options(overrides: Partial<UpdateCheckOptions> = {}): UpdateCheckOptions {
  return {
    version: "v0.2.0",
    cachePath,
    githubUrl: server.url.origin,
    now: () => NOW,
    timeoutMs: 2000,
    upgradeable: () => true,
    upgradeHint: undefined,
    // Records the first line, the sentence. The link line is tested below.
    notify: (update, lines) => {
      updates.push(update);
      notices.push(lines[0]!);
    },
    ...overrides,
  };
}

function writeCache(checkedAt: number, latest: string) {
  mkdirSync(join(cachePath, ".."), { recursive: true });
  writeFileSync(cachePath, JSON.stringify({ checkedAt, latest }));
}

beforeEach(() => {
  mode = "ok";
  latestTag = "v0.3.0";
  requests = 0;
  notices = [];
  updates = [];
  cachePath = join(tempDir("update-check"), "honk", "update-check.json");
});

afterAll(() => {
  server.stop(true);
});

const NOTICE = "honk v0.3.0 is available (you have v0.2.0). Run: honk upgrade";

describe("checkForUpdate", () => {
  test("with no cache, asks GitHub, saves the answer and shows the notice", async () => {
    await checkForUpdate(options());
    expect(notices).toEqual([NOTICE]);
    expect(updates).toEqual([{ latest: "v0.3.0", upgradeable: true }]);
    expect(requests).toBe(1);
    expect(readCache(cachePath)).toEqual({ checkedAt: NOW, latest: "v0.3.0" });
  });

  test("shows nothing when this is the latest release", async () => {
    await checkForUpdate(options({ version: "v0.3.0" }));
    expect(notices).toEqual([]);
    expect(readCache(cachePath)?.latest).toBe("v0.3.0");
  });

  test("shows nothing when this is newer than the latest release", async () => {
    await checkForUpdate(options({ version: "v0.4.0" }));
    expect(notices).toEqual([]);
  });

  test("a cache younger than a day answers without a request", async () => {
    writeCache(NOW - CHECK_INTERVAL_MS + 60_000, "v0.3.0");
    await checkForUpdate(options());
    expect(notices).toEqual([NOTICE]);
    expect(requests).toBe(0);
  });

  test("an old cache is checked again, and the new answer wins", async () => {
    writeCache(NOW - CHECK_INTERVAL_MS, "v0.3.0");
    latestTag = "v0.4.0";
    await checkForUpdate(options());
    expect(requests).toBe(1);
    expect(notices).toEqual(["honk v0.4.0 is available (you have v0.2.0). Run: honk upgrade"]);
    expect(readCache(cachePath)).toEqual({ checkedAt: NOW, latest: "v0.4.0" });
  });

  test("when GitHub fails, uses the old cache and keeps it for the next start", async () => {
    writeCache(NOW - 2 * CHECK_INTERVAL_MS, "v0.3.0");
    mode = "error";
    await checkForUpdate(options());
    expect(notices).toEqual([NOTICE]);
    expect(readCache(cachePath)).toEqual({ checkedAt: NOW - 2 * CHECK_INTERVAL_MS, latest: "v0.3.0" });
  });

  test("when GitHub fails and there is no cache, shows nothing and writes nothing", async () => {
    mode = "error";
    await checkForUpdate(options());
    expect(notices).toEqual([]);
    expect(readCache(cachePath)).toBeUndefined();
  });

  test("gives up after the timeout", async () => {
    mode = "hang";
    const started = Date.now();
    await checkForUpdate(options({ timeoutMs: 100 }));
    expect(Date.now() - started).toBeLessThan(5000);
    expect(notices).toEqual([]);
  });

  test("checks again when the cache is from the future (the clock went back)", async () => {
    writeCache(NOW + 60_000, "v0.3.0");
    await checkForUpdate(options());
    expect(requests).toBe(1);
  });

  test("a broken cache counts as no cache", async () => {
    mkdirSync(join(cachePath, ".."), { recursive: true });
    writeFileSync(cachePath, "{not json");
    await checkForUpdate(options());
    expect(requests).toBe(1);
    expect(readCache(cachePath)?.latest).toBe("v0.3.0");
  });

  test("a tag it cannot compare shows nothing", async () => {
    latestTag = "nightly";
    await checkForUpdate(options());
    expect(notices).toEqual([]);
  });

  test("does not suggest honk upgrade for a copy it cannot replace", async () => {
    await checkForUpdate(options({ upgradeable: () => false }));
    expect(notices).toEqual(["honk v0.3.0 is available (you have v0.2.0). Update it the way you installed it."]);
    expect(updates).toEqual([{ latest: "v0.3.0", upgradeable: false }]);
  });

  test("names the HONK_UPGRADE_HINT command for a copy honk upgrade cannot replace", async () => {
    await checkForUpdate(
      options({ upgradeable: () => false, upgradeHint: "docker pull ghcr.io/agustingianni/honk:latest" }),
    );
    expect(notices).toEqual([
      "honk v0.3.0 is available (you have v0.2.0). To upgrade, run: docker pull ghcr.io/agustingianni/honk:latest",
    ]);
  });

  test("a cache it cannot write does not stop the notice", async () => {
    const blocked = join(tempDir("update-check"), "a-file");
    writeFileSync(blocked, "");
    await checkForUpdate(options({ cachePath: join(blocked, "honk", "update-check.json") }));
    expect(notices).toEqual([NOTICE]);
  });
});

describe("checkForUpdateNow (/update)", () => {
  test("asks GitHub even with a fresh cache, and saves the answer", async () => {
    writeCache(NOW - 60_000, "v0.2.0");
    latestTag = "v0.4.0";
    const answer = await checkForUpdateNow(options());
    expect(requests).toBe(1);
    expect(answer).toEqual({
      kind: "newer",
      update: { latest: "v0.4.0", upgradeable: true },
      lines: [
        "honk v0.4.0 is available (you have v0.2.0). Run: honk upgrade",
        "What's new in v0.4.0: https://github.com/agustingianni/honk/releases/tag/v0.4.0",
      ],
    });
    expect(readCache(cachePath)).toEqual({ checkedAt: NOW, latest: "v0.4.0" });
  });

  test("says so when you have the latest release", async () => {
    expect(await checkForUpdateNow(options({ version: "v0.3.0" }))).toEqual({
      kind: "current",
      text: "honk v0.3.0 is the latest release.",
    });
  });

  test("a build newer than the latest release names both", async () => {
    expect(await checkForUpdateNow(options({ version: "v0.4.0-rc.1" }))).toEqual({
      kind: "current",
      text: "You have honk v0.4.0-rc.1. The latest release is v0.3.0.",
    });
  });

  test("says why when GitHub does not answer, and does not fall back to the cache", async () => {
    writeCache(NOW - 60_000, "v0.3.0");
    mode = "error";
    expect(await checkForUpdateNow(options())).toEqual({
      kind: "failed",
      text: expect.stringMatching(/^Could not check for updates: could not find the latest release \(.* answered 503\)$/),
    });
  });
});

describe("updateCheckDisabled", () => {
  test("checks a release build by default", () => {
    expect(updateCheckDisabled({}, "v0.2.0", [])).toBeUndefined();
  });
  test.each([
    ["a source build", {}, "dev", []],
    ["HONK_NO_UPDATE_CHECK", { HONK_NO_UPDATE_CHECK: "1" }, "v0.2.0", []],
    ["CI", { CI: "true" }, "v0.2.0", []],
    ["the demo", {}, "v0.2.0", ["--demo"]],
  ] as const)("skips %s", (_, env, version, args) => {
    expect(updateCheckDisabled(env, version, [...args])).toBeString();
  });
  test("skips it when a proxy is set: a request straight to GitHub would show your address (#377)", () => {
    expect(updateCheckDisabled({}, "v0.2.0", [], { proxied: true })).toBe("a proxy is set, and the check would not go through it");
  });
  test("a check you ask for (/update) ignores HONK_NO_UPDATE_CHECK and CI", () => {
    expect(updateCheckDisabled({ HONK_NO_UPDATE_CHECK: "1", CI: "true" }, "v0.2.0", [], { asked: true })).toBeUndefined();
  });
  test.each([
    ["a source build", "dev", [], false],
    ["the demo", "v0.2.0", ["--demo"], false],
    ["a proxy", "v0.2.0", [], true],
  ] as const)("a check you ask for still skips %s", (_, version, args, proxied) => {
    expect(updateCheckDisabled({}, version, [...args], { proxied, asked: true })).toBeString();
  });
});

describe("paths and text", () => {
  test("defaultCachePath uses XDG_CACHE_HOME, and treats an empty value as unset", () => {
    expect(defaultCachePath({ XDG_CACHE_HOME: "/c" })).toBe("/c/honk/update-check.json");
    expect(defaultCachePath({ XDG_CACHE_HOME: "" })).toMatch(/\.cache\/honk\/update-check\.json$/);
  });
  test("noticeLines: the sentence, then the release notes link on its own line", () => {
    expect(noticeLines("v0.2.0", "v0.3.0", true, undefined)).toEqual([
      NOTICE,
      "What's new in v0.3.0: https://github.com/agustingianni/honk/releases/tag/v0.3.0",
    ]);
  });
});
