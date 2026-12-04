// Where honk's messages send people for more: the docs site, built from docs-site/.
// docsUrl.test.ts checks that each page and heading named here exists.
//
//   docsUrl("using/keys/#option-on-macos") -> "https://agustingianni.github.io/honk/docs/using/keys/#option-on-macos"

export const DOCS_URL = "https://agustingianni.github.io/honk/docs/";

export function docsUrl(path: string): string {
  return DOCS_URL + path;
}
