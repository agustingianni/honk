// Which honk this is (its version and release asset), and where honk lives: its
// website, its GitHub repository, and the release notes of each version.

// The release build (scripts/release.ts) replaces these two names with string
// literals through `bun build --define`. When honk runs from source, nothing
// replaces them, and `typeof` reads an undeclared name without throwing.
declare const __HONK_VERSION__: string;
declare const __HONK_TARGET__: string;

/** The release tag this binary was built from, such as "v0.2.0", or "dev" when run from source. */
export const VERSION: string =
  typeof __HONK_VERSION__ === "string" ? __HONK_VERSION__ : "dev";

/**
 * The release asset this binary came from, without the "honk-" prefix, such as
 * "linux-x64-musl", or undefined when run from source.
 */
export const TARGET: string | undefined =
  typeof __HONK_TARGET__ === "string" ? __HONK_TARGET__ : undefined;

/** The honk website. The install script is at WEBSITE + "install.sh". */
export const WEBSITE = "https://agustingianni.github.io/honk/";

/** honk's GitHub repository, as "owner/name". */
export const REPO = "agustingianni/honk";

/** The GitHub page with the release notes of `tag`. */
export function releaseNotesUrl(tag: string): string {
  return `https://github.com/${REPO}/releases/tag/${encodeURIComponent(tag)}`;
}

/** "What's new in v0.3.0: <link to its release notes>". */
export function whatsNewLine(tag: string): string {
  return `What's new in ${tag}: ${releaseNotesUrl(tag)}`;
}

/** The line `honk --version` prints, such as "honk v0.2.0 (darwin-arm64)". */
export function versionLine(): string {
  return TARGET ? `honk ${VERSION} (${TARGET})` : `honk ${VERSION}`;
}

/** The suffix git describe adds to a tag for a later commit or local changes: "-5-gabc1234-dirty". */
const AFTER_TAG = /^(-\d+-g[0-9a-f]+(-dirty)?|-dirty)$/;

/**
 * Compares two release tags such as "v0.2.0" and "v0.10.0-rc.1". Returns a
 * negative number when a is older, 0 when they are the same, and a positive
 * number when a is newer. Returns NaN when either one is not of that form.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/.exec(v);
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return a === b ? 0 : NaN;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return diff;
  }
  // A release comes after its own pre-releases: v0.2.0 is newer than v0.2.0-rc.1.
  // A local build that git describe names after a tag comes after that tag:
  // v0.2.0-5-gabc1234 and v0.2.0-dirty are newer than v0.2.0 (scripts/release.ts).
  const preA = pa[4];
  const preB = pb[4];
  if (preA === preB) return 0;
  // A release ranks 0, a build after it 1, and a pre-release -1.
  const rank = (pre: string | undefined) => (pre === undefined ? 0 : AFTER_TAG.test(pre) ? 1 : -1);
  return rank(preA) - rank(preB) || (preA! < preB! ? -1 : 1);
}
