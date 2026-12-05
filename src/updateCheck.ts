// The "a new honk is available" notice. At most once a day, honk asks GitHub
// for the latest release tag in the background, and keeps the answer in
// ~/.cache/honk/update-check.json. It never downloads anything: `honk upgrade`
// does that when the user runs it.

import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UpdateAnswer, UpdateNotice } from "./types.ts";
import {
  compareVersions,
  defaultReceiptPath,
  hintSentence,
  latestRelease,
  readReceipt,
  REPO,
  upgradeHint,
} from "./upgrade.ts";
import { VERSION } from "./version.ts";
import { writeFileAtomic } from "./writeFileAtomic.ts";

export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 5000;

interface UpdateCache {
  /** When GitHub last answered, in milliseconds since 1970. */
  checkedAt: number;
  /** The latest release tag at that time, such as "v0.3.0". */
  latest: string;
}

export interface CheckOptions {
  /** The running version, such as "v0.2.0". */
  version: string;
  cachePath: string;
  /** "https://github.com". Tests pass a local server. */
  githubUrl: string;
  now: () => number;
  timeoutMs: number;
  /** True when `honk upgrade` can replace this copy, so the notice can suggest it. */
  upgradeable: () => boolean;
  /** The command to suggest when upgradeable is false, from HONK_UPGRADE_HINT. */
  upgradeHint: string | undefined;
}

export interface UpdateCheckOptions extends CheckOptions {
  /** Gets the notice for the status bar, and the lines for *status. */
  notify: (update: UpdateNotice, lines: string[]) => void;
}

export function defaultCachePath(env: NodeJS.ProcessEnv = process.env): string {
  // Like ${XDG_CACHE_HOME:-...} in sh: an empty value counts as unset.
  const cacheHome = env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cacheHome, "honk", "update-check.json");
}

/**
 * The reason not to check, or undefined to check. `proxied`: the config sets a proxy.
 * `asked` is for the check you ask for with /update: HONK_NO_UPDATE_CHECK and CI turn
 * off only the check honk starts by itself.
 */
export function updateCheckDisabled(
  env: NodeJS.ProcessEnv,
  version: string,
  args: string[],
  { proxied = false, asked = false }: { proxied?: boolean; asked?: boolean } = {},
): string | undefined {
  if (version === "dev") return "not a release build";
  if (!asked && env.HONK_NO_UPDATE_CHECK) return "HONK_NO_UPDATE_CHECK is set";
  if (!asked && env.CI) return "CI is set";
  if (args.includes("--demo")) return "the offline demo sends nothing over the network";
  if (proxied) return "a proxy is set, and the check would not go through it";
  return undefined;
}

/** Returns the cache, or undefined when it is missing or not in the expected form. */
export function readCache(path: string): UpdateCache | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as Partial<UpdateCache> | null;
    if (typeof parsed?.checkedAt === "number" && typeof parsed.latest === "string") {
      return { checkedAt: parsed.checkedAt, latest: parsed.latest };
    }
  } catch {
    // Missing or broken: check again, and the write below replaces it.
  }
  return undefined;
}

function writeCache(path: string, cache: UpdateCache): void {
  try {
    writeFileAtomic(path, `${JSON.stringify(cache)}\n`);
  } catch {
    // A cache we cannot write only means we check again at the next start.
  }
}

/** The GitHub page with the release notes of `tag`. */
export function releaseNotesUrl(tag: string): string {
  return `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`;
}

/**
 * The lines for *status: what to do, and where to read what changed. The link
 * has its own line, so it does not wrap in the middle of the sentence.
 */
export function noticeLines(
  current: string,
  latest: string,
  upgradeable: boolean,
  hint: string | undefined,
): string[] {
  return [
    `honk ${latest} is available (you have ${current}). ${howToUpgrade(upgradeable, hint)}`,
    whatsNewLine(latest),
  ];
}

/** "What's new in v0.3.0: <link to its release notes>". */
export function whatsNewLine(tag: string): string {
  return `What's new in ${tag}: ${releaseNotesUrl(tag)}`;
}

function howToUpgrade(upgradeable: boolean, hint: string | undefined): string {
  if (upgradeable) return "Run: honk upgrade";
  if (hint) return hintSentence(hint);
  return "Update it the way you installed it.";
}

/**
 * Notifies when a newer release exists. A cache younger than a day answers
 * without a request. Otherwise it asks GitHub. When that fails (offline, or a
 * timeout), it falls back to the old cache, and asks again at the next start.
 * It never throws.
 */
export async function checkForUpdate(o: UpdateCheckOptions): Promise<void> {
  const cache = readCache(o.cachePath);
  const age = cache ? o.now() - cache.checkedAt : Infinity;
  // A negative age means the clock went back, so the cache cannot be trusted.
  let latest = cache && age >= 0 && age < CHECK_INTERVAL_MS ? cache.latest : undefined;

  if (latest === undefined) {
    try {
      latest = await askGitHub(o);
    } catch {
      latest = cache?.latest;
    }
  }
  if (latest === undefined) return;
  const answer = answerFor(o, latest);
  if (answer.kind === "newer") o.notify(answer.update, answer.lines);
}

/**
 * The check you ask for with /update: it asks GitHub even when the cache is fresh,
 * and always answers, also when there is nothing new or GitHub did not answer.
 *
 *   newer   -> the notice lines, as the check at the start shows them
 *   current -> "honk v0.3.0 is the latest release."
 *   failed  -> "Could not check for updates: could not find the latest release (...)"
 */
export async function checkForUpdateNow(o: CheckOptions): Promise<UpdateAnswer> {
  let latest: string;
  try {
    latest = await askGitHub(o);
  } catch (err) {
    return { kind: "failed", text: `Could not check for updates: ${(err as Error).message}` };
  }
  return answerFor(o, latest);
}

/** The latest release tag from GitHub, saved in the cache. Throws when GitHub does not answer. */
async function askGitHub(o: CheckOptions): Promise<string> {
  const latest = await latestRelease(o.githubUrl, AbortSignal.timeout(o.timeoutMs));
  writeCache(o.cachePath, { checkedAt: o.now(), latest });
  return latest;
}

function answerFor(o: CheckOptions, latest: string): UpdateAnswer {
  // compareVersions gives NaN for a tag it cannot read, and NaN > 0 is false,
  // so an odd tag never shows a notice.
  if (compareVersions(latest, o.version) > 0) {
    const upgradeable = o.upgradeable();
    return {
      kind: "newer",
      update: { latest, upgradeable },
      lines: noticeLines(o.version, latest, upgradeable, o.upgradeHint),
    };
  }
  const text =
    latest === o.version
      ? `honk ${o.version} is the latest release.`
      : `You have honk ${o.version}. The latest release is ${latest}.`;
  return { kind: "current", text };
}

/** True when the install receipt names this binary, the same test `honk upgrade` makes. */
function installedByScript(): boolean {
  try {
    return readReceipt(defaultReceiptPath()) === realpathSync(process.execPath);
  } catch {
    return false;
  }
}

/** The options of the real check, for this binary. */
function checkOptions(): CheckOptions {
  const hint = upgradeHint();
  return {
    version: VERSION,
    cachePath: defaultCachePath(),
    githubUrl: "https://github.com",
    now: Date.now,
    timeoutMs: TIMEOUT_MS,
    // With a hint, honk upgrade refuses, so the notice must not suggest it.
    upgradeable: () => hint === undefined && installedByScript(),
    upgradeHint: hint,
  };
}

/**
 * Starts the check in the background for this binary. It never blocks or throws. `args`
 * is the command line the client reads (runArgs in cli.ts), not process.argv.
 * `proxied`: the config sets a proxy, so honk asks GitHub nothing (#377).
 */
export function startUpdateCheck(args: string[], notify: UpdateCheckOptions["notify"], proxied: boolean): void {
  if (updateCheckDisabled(process.env, VERSION, args, { proxied })) return;
  void checkForUpdate({ ...checkOptions(), notify });
}

/** /update for this binary: checkForUpdateNow, or why this honk does not check. It never throws. */
export async function askForUpdate(args: string[], proxied: boolean): Promise<UpdateAnswer> {
  const reason = updateCheckDisabled(process.env, VERSION, args, { proxied, asked: true });
  if (reason) return { kind: "failed", text: `honk does not check for updates here: ${reason}.` };
  return checkForUpdateNow(checkOptions());
}
