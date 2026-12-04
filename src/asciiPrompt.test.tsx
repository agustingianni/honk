import { afterEach, expect, test } from "bun:test";
import { act } from "react";
import { inputLine, oneServer, renderApp } from "./testApp.tsx";
import { applyGlyphs } from "./ui/glyphs.ts";

afterEach(() => applyGlyphs(false));

// "ascii" is applied after ChatPane's module has loaded, as at startup and at /reload,
// so the prompt must read the glyphs when it draws: "> hi", not "❯ hi".
test('with "ascii", the input prompt is >', async () => {
  applyGlyphs(true);
  const app = await renderApp({ off: "no log in this test" }, oneServer());
  try {
    await act(async () => app.mockInput.typeText("hi"));
    const s = await app.screenUntil((x) => inputLine(x).includes("hi"));
    expect(inputLine(s)).toBe("> hi");
    expect(s).not.toContain("❯");
  } finally {
    app.destroy();
  }
});
