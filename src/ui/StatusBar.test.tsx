import { afterEach, describe, expect, onTestFinished, test } from "bun:test";
import { parseColor } from "@opentui/core";
import { testRender } from "@opentui/react/test-utils";
import { act } from "react";
import { cellOf, server as testServer } from "../testFixtures.ts";
import type { ServerState } from "../types.ts";
import type { Copied } from "./useSelectionCopy.ts";
import { SETTINGS } from "../settings.ts";
import { StatusBar } from "./StatusBar.tsx";
import { theme } from "../theme.ts";
import { glyphs } from "./glyphs.ts";
import { DOUBLE_CLICK_MS, stopClickClock } from "./Clickable.tsx";

let destroy: (() => void) | undefined;
afterEach(() => destroy?.());

/**
 * The status bar of a server "lab" with the nick goose and these fields: its text, the
 * color of the text "lag ", and `later`, which renders again after `ms` of real time.
 */
async function mount(
  status: ServerState["status"],
  extra: Partial<ServerState> = {},
  { copied = null, lagThreshold = SETTINGS.lagThreshold.default }: { copied?: Copied | null; lagThreshold?: number | false } = {},
) {
  const width = 100;
  const { renderOnce, captureCharFrame, captureSpans, renderer } = await testRender(
    <StatusBar
      server={testServer("lab", [], { status, ...extra })}
      width={width}
      sidebarFits
      nicklistFits
      pinCount={0}
      copied={copied}
      update={null}
      lagThreshold={lagThreshold}
    />,
    { width, height: 3 },
  );
  destroy = () => act(() => renderer.destroy());
  await act(async () => {
    await renderOnce();
  });
  const span = captureSpans().lines.flatMap((l) => l.spans).find((sp) => sp.text.includes("lag "));
  const later = async (ms: number) => {
    // In act, so the status bar's own timer updates it there.
    await act(() => Bun.sleep(ms));
    await act(async () => {
      await renderOnce();
    });
    return captureCharFrame();
  };
  return { text: captureCharFrame(), color: span?.fg, later };
}

/** The status bar's text. See mount. */
async function render(status: ServerState["status"], extra: Partial<ServerState> = {}, copied: Copied | null = null) {
  return (await mount(status, extra, { copied })).text;
}

test("after a copy, the hints make room for how it went, as Claude Code says it", async () => {
  expect(await render("connected", {}, { result: "copied", chars: 18 })).toContain("copied 18 chars to clipboard");
  expect(await render("connected", {}, { result: "sent", chars: 3 })).toContain("sent 3 chars to the terminal clipboard");
  expect(await render("connected", {}, { result: "failed", chars: 3 })).toContain("could not copy");
});

test("a connected server shows its nick", async () => {
  expect(await render("connected")).toContain("nick: goose");
});

test("a server honk stopped retrying says so and how to reconnect, not its nick", async () => {
  const bar = await render("error");
  expect(bar).toContain("stopped, /connect to reconnect");
  expect(bar).not.toContain("nick:");
});

test("a connecting server says so, not its nick", async () => {
  const bar = await render("connecting");
  expect(bar).toContain("connecting\u2026");
  expect(bar).not.toContain("nick:");
});

test("a reconnecting server shows when it tries again, not its nick", async () => {
  const bar = await render("reconnecting", { reconnectInfo: { attempt: 2, nextRetryAt: Date.now() + 5000 } });
  expect(bar).toMatch(/reconnecting in [45]s \(attempt 2\)/);
  expect(bar).not.toContain("nick:");
});

test("while you are away, the status bar says so after your nick", async () => {
  expect(await render("connected", { away: "lunch" })).toContain("nick: goose  away");
  expect(await render("connected", { away: "" })).toContain("nick: goose  away");
  expect(await render("connected")).not.toContain("away");
});

test("your user modes show after your nick, and nothing when the server has not said them", async () => {
  expect(await render("connected", { userModes: "iw" })).toContain("nick: goose +iw");
  expect(await render("connected", { userModes: "iw", away: "" })).toContain("nick: goose +iw  away");
  expect(await render("connected", { userModes: "" })).not.toContain("goose +");
  expect(await render("connected")).not.toContain("goose +");
});

describe("the lag (#367)", () => {
  /** A connected server with this lag. See mount. */
  const lagBar = (extra: Partial<ServerState>, lagThreshold?: number | false) =>
    mount("connected", extra, { lagThreshold });

  test("above 1 s, it shows after the nick with one decimal", async () => {
    expect((await lagBar({ lagMs: 1400 })).text).toContain("nick: goose  lag 1.4s");
  });

  test("at 1 s or below, it shows nothing", async () => {
    expect((await lagBar({ lagMs: 400 })).text).not.toContain("lag");
    expect((await lagBar({ lagMs: 1000 })).text).not.toContain("lag");
    // It would read "lag 1.0s", which does not look above 1 s.
    expect((await lagBar({ lagMs: 1040 })).text).not.toContain("lag");
    expect((await lagBar({})).text).not.toContain("lag");
  });

  test("lagThreshold sets the limit in seconds: 0 shows it always, false never", async () => {
    expect((await lagBar({ lagMs: 400 }, 0)).text).toContain("lag 0.4s");
    expect((await lagBar({ lagMs: 0 }, 0)).text).toContain("lag 0.0s");
    expect((await lagBar({ lagMs: 2500 }, 3)).text).not.toContain("lag");
    expect((await lagBar({ lagMs: 9000 }, false)).text).not.toContain("lag");
  });

  test("above 5 s, it is drawn in the warning color", async () => {
    expect((await lagBar({ lagMs: 2000 })).color?.equals(parseColor(theme.fgMuted))).toBe(true);
    expect((await lagBar({ lagMs: 6000 })).color?.equals(parseColor(theme.yellow))).toBe(true);
  });

  test("a probe with no PONG yet counts its wait, which grows each second", async () => {
    const bar = await lagBar({ lagMs: 400, lagWaitingSince: Date.now() - 1500 });
    // 1.5 s or more: the first render may be late on a slow machine.
    expect(bar.text).toMatch(/lag (1\.[5-9]|[2-9]\.\d)s/);
    // Loose: on a slow machine the timer may fire late, or the first render may be late.
    const after = await bar.later(1100);
    expect(after).toMatch(/lag [2-9]\.\ds/);
  });

  test("a server that is not connected shows no lag", async () => {
    const bar = await render("connecting", { lagMs: 3000 });
    expect(bar).not.toContain("lag");
  });
});

describe("a click on a key hint", () => {
  /**
   * The status bar with every panel and `pinCount` pins, and the actions its clicks ask
   * for. Hints of the actions in `idle` do nothing now.
   */
  async function clicks({ pinCount = 3, idle = [] as string[] } = {}) {
    const asked: string[] = [];
    const width = 140;
    const { renderOnce, captureCharFrame, captureSpans, mockMouse, renderer } = await testRender(
      <StatusBar
        server={testServer("lab", [], { status: "connected" })}
        width={width}
        sidebarFits
        nicklistFits
        pinCount={pinCount}
        copied={null}
        update={null}
        lagThreshold={false}
        onHint={{ run: (action) => void asked.push(action), runs: (action) => !idle.includes(action) }}
      />,
      { width, height: 3 },
    );
    destroy = () => act(() => renderer.destroy());
    await act(async () => {
      await renderOnce();
    });
    const rows = captureCharFrame().split("\n");
    const click = async (words: string, dx = 0) => {
      const { x, y } = cellOf(rows, words, 0, dx);
      await act(() => mockMouse.click(x, y));
    };
    /** The text lit under the mouse when it is over `words` + `dx`: drawn on the accent color. */
    const litOver = async (words: string, dx = 0) => {
      const { x, y } = cellOf(rows, words, 0, dx);
      await act(() => mockMouse.moveTo(x, y));
      await act(async () => {
        await renderOnce();
      });
      const accent = parseColor(theme.accent);
      return captureSpans()
        .lines.flatMap((l) => l.spans)
        .filter((sp) => sp.bg.equals(accent))
        .map((sp) => sp.text)
        .join("");
    };
    return { click, asked, litOver };
  }

  // A click this soon after another is taken as the second press of a double-click.
  const pause = () => act(() => Bun.sleep(DOUBLE_CLICK_MS + 10));

  test("asks for the hint's action", async () => {
    const { click, asked } = await clicks();
    await click("^B sidebar");
    await pause();
    await click("users", 2);
    await pause();
    await click("^X more");
    expect(asked).toEqual(["toggleSidebar", "toggleUserList", "leader"]);
  });

  test("a second click right after one does nothing, wherever it lands: the hints may have moved", async () => {
    const { click, asked } = await clicks();
    // The clock stands still: the second click stays "right after" on a slow machine.
    onTestFinished(stopClickClock());
    await click("^B sidebar");
    await click("users", 2);
    expect(asked).toEqual(["toggleSidebar"]);
  });

  test("with one pin, Alt+1 pin selects it", async () => {
    const { click, asked } = await clicks({ pinCount: 1 });
    await click("Alt+1 pin");
    expect(asked).toEqual(["pin1"]);
  });

  test("a hint whose action does nothing now takes no click", async () => {
    const { click, asked } = await clicks({ idle: ["toggleSidebar"] });
    await click("^B sidebar");
    await pause();
    await click("^O omnibox");
    expect(asked).toEqual(["omnibox"]);
  });

  test("on the switch hint, the key up goes up and the rest goes down", async () => {
    const { click, asked } = await clicks();
    const [up, down] = glyphs.upDown.split("/");
    await click(`+${up}`, 1);
    await pause();
    await click(`${down} switch`);
    await pause();
    await click("switch", 2);
    expect(asked).toEqual(["previousBuffer", "nextBuffer", "nextBuffer"]);
  });

  test("on the switch hint, the arrow a click would take lights up, not half the hint", async () => {
    const { litOver } = await clicks();
    const [up, down] = glyphs.upDown.split("/") as [string, string];
    expect(await litOver(`+${up}`, 0)).toBe(up);
    expect(await litOver("switch", 2)).toBe(down);
  });

  test("a hint that names several keys, or quit, asks for nothing", async () => {
    const { click, asked } = await clicks();
    await click("pins", 1);
    await pause();
    await click("quit", 1);
    expect(asked).toEqual([]);
  });
});
