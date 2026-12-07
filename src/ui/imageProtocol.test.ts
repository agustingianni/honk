import { expect, test } from "bun:test";
import { imageProtocolFor } from "./imageProtocol.ts";

const tmux = (termtype: string, passthrough: string) => () => ({ termtype, passthrough });
const never = () => {
  throw new Error("tmux was asked");
};

test("outside tmux, or with a protocol named in the config, honk does not ask tmux", () => {
  expect(imageProtocolFor("auto", {}, never)).toBe("auto");
  expect(imageProtocolFor("blocks", { TMUX: "/tmp/tmux" }, never)).toBe("blocks");
  expect(imageProtocolFor("kitty", { TMUX: "/tmp/tmux" }, never)).toBe("kitty");
});

test("inside tmux with passthrough, honk names the outer terminal's protocol", () => {
  const env = { TMUX: "/tmp/tmux" };
  expect(imageProtocolFor("auto", env, tmux("ghostty 1.2.3", "on"))).toBe("kitty");
  expect(imageProtocolFor("auto", env, tmux("kitty(0.47.0)", "all"))).toBe("kitty");
  expect(imageProtocolFor("auto", env, tmux("WezTerm 20240203", "on"))).toBe("kitty");
  expect(imageProtocolFor("auto", env, tmux("foot(1.20.0)", "on"))).toBe("sixel");
  expect(imageProtocolFor("auto", env, tmux("iTerm2 3.5", "on"))).toBe("blocks");
  // XTerm has Sixel off unless started with it, and xterm.js (VS Code) has none.
  expect(imageProtocolFor("auto", env, tmux("XTerm(397)", "on"))).toBe("blocks");
  expect(imageProtocolFor("auto", env, tmux("xterm.js(5.5.0)", "on"))).toBe("blocks");
});

test("inside tmux without passthrough, or when tmux can't be asked, honk draws half blocks", () => {
  const env = { TMUX: "/tmp/tmux" };
  expect(imageProtocolFor("auto", env, tmux("ghostty 1.2.3", "off"))).toBe("blocks");
  expect(imageProtocolFor("auto", env, () => null)).toBe("blocks");
});

test('OpenTUI keeps "blocks" even in a terminal with Kitty graphics and Sixel, so no graphics sequence goes out', async () => {
  const { resolveImageRenderProtocol } = await import("@opentui/core");
  const caps = { kitty_graphics: true, sixel: true } as never;
  expect(resolveImageRenderProtocol("blocks", caps, true)).toBe("blocks");
  expect(resolveImageRenderProtocol("auto", caps, true)).toBe("kitty");
});
