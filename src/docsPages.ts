// The user docs: the Markdown pages of the docs site in docs-site/src/content/docs/.
// Tests read them to check that the docs name every key and that each config example
// is valid:
//
//   docsPage("using/keys") -> the text of docs-site/src/content/docs/using/keys.md

import { readFileSync } from "node:fs";
import { join } from "node:path";

const DOCS = join(import.meta.dir, "..", "docs-site", "src", "content", "docs");

/** One page, by its path under the docs folder without ".md", such as "using/keys". */
export function docsPage(slug: string): string {
  return readFileSync(join(DOCS, `${slug}.md`), "utf8");
}

/** Every page, joined. */
export function allDocs(): string {
  return [...new Bun.Glob("**/*.{md,mdx}").scanSync(DOCS)]
    .sort()
    .map((path) => readFileSync(join(DOCS, path), "utf8"))
    .join("\n");
}
