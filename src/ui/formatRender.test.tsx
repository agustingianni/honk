import { afterEach, expect, test } from "bun:test";
import { parseColor, TextAttributes, type RGBA } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { theme } from "../theme.ts";
import { FormattedText } from "./format.tsx";

let destroy: (() => void) | undefined;
afterEach(() => {
  destroy?.();
  destroy = undefined;
});

/** The spans of `text` drawn by FormattedText in `fg`, as [text, struck through, fg, bg]. */
async function drawn(text: string, fg = theme.fgPrimary): Promise<[string, boolean, RGBA, RGBA][]> {
  const { renderOnce, captureSpans, renderer } = await testRender(
    <text>
      <FormattedText text={text} defaultFg={fg} />
    </text>,
    { width: 40, height: 1 },
  );
  destroy = () => act(() => renderer.destroy());
  await renderOnce();
  return captureSpans()
    .lines[0]!.spans.filter((s) => s.text.trim())
    .map((s) => [s.text.trim(), (s.attributes & TextAttributes.STRIKETHROUGH) !== 0, s.fg, s.bg]);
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

test("monospace text is drawn on a background, in the line's own color", async () => {
  // A line you sent that the server has not confirmed yet is muted, code and all.
  const spans = await drawn("run \x11bun test\x11 now", theme.fgMuted);
  const span = (shown: string) => spans.find(([text]) => text === shown)!;
  expect(span("bun test")[3]).toEqual(parseColor(theme.bgActiveRow));
  expect(span("bun test")[2]).toEqual(parseColor(theme.fgMuted));
  expect(span("run")[3]).not.toEqual(parseColor(theme.bgActiveRow));
});
