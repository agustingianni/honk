import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { docsPage } from "./docsPages.ts";
import { HELP } from "./cli.ts";
import { DOCS_URL, docsUrl } from "./docsUrl.ts";

/** The anchor the docs site gives a heading, as GitHub does: "Option on macOS" -> "option-on-macos". */
function anchorOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]/gu, "")
    .replaceAll(" ", "-");
}

/** The pages and headings that honk's messages link to, from every docsUrl("...") in src/. */
function linked(): string[] {
  const root = join(import.meta.dir, "..");
  const found: string[] = [];
  for (const path of new Bun.Glob("src/**/*.{ts,tsx}").scanSync(root)) {
    if (/\.test\.tsx?$/.test(path)) continue;
    for (const m of readFileSync(join(root, path), "utf8").matchAll(/docsUrl\("([^"]*)"\)/g)) found.push(m[1]!);
  }
  return found;
}

test("docsUrl puts the path after the docs site's address", () => {
  expect(docsUrl("using/keys/")).toBe("https://agustingianni.github.io/honk/docs/using/keys/");
  expect(DOCS_URL.endsWith("/")).toBe(true);
});

test("every docs link in honk's messages names a page and a heading that exist", () => {
  const paths = linked();
  expect(paths.length).toBeGreaterThan(0);
  const broken = paths.filter((path) => {
    const [page, anchor] = path.split("#") as [string, string | undefined];
    let text: string;
    try {
      text = docsPage(page.replace(/\/$/, ""));
    } catch {
      return true;
    }
    if (!anchor) return false;
    // Headings outside code blocks: a "## comment" in a shell example is not one.
    const prose = text.replace(/^```[\s\S]*?^```/gm, "");
    const anchors = [...prose.matchAll(/^#{2,4} (.+)$/gm)].map((m) => anchorOf(m[1]!));
    return !anchors.includes(anchor);
  });
  expect(broken).toEqual([]);
});

test("the Command line page shows honk --help as it is", () => {
  expect(docsPage("reference/command-line")).toContain("```text\n" + HELP.trimEnd() + "\n```");
});
