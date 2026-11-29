import { afterEach, expect, test } from "bun:test";
import { parseColor, TextAttributes, type RGBA } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { theme } from "../theme.ts";
import { FormattedText } from "./format.tsx";

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/** The spans of `text` drawn by FormattedText, as [text, struck through, fg]. */
async function drawn(text: string): Promise<[string, boolean, RGBA][]> {
  const { renderOnce, captureSpans, renderer } = await testRender(
    <text>
      <FormattedText text={text} />
    </text>,
    { width: 40, height: 1 },
  );
  destroy = () => act(() => renderer.destroy());
  await renderOnce();
  return captureSpans()
    .lines[0]!.spans.filter((s) => s.text.trim())
    .map((s) => [s.text.trim(), (s.attributes & TextAttributes.STRIKETHROUGH) !== 0, s.fg]);
}

test("struck-through text is drawn struck through, also when it is bold", async () => {
  const spans = await drawn("I \x1ehate\x1e \x02\x1ebold\x0f love this");
  expect(spans.map(([text, struck]) => [text, struck])).toEqual([
    ["I", false],
    ["hate", true],
    ["bold", true],
    ["love this", false],
  ]);
});

test("monospace text is drawn in the theme's green", async () => {
  const spans = await drawn("run \x11bun test\x11 now");
  const fg = (shown: string) => spans.find(([text]) => text === shown)?.[2];
  expect(fg("bun test")).toEqual(parseColor(theme.green));
  expect(fg("run")).toEqual(parseColor(theme.fgPrimary));
});
