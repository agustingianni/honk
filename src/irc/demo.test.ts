import { afterEach, expect, test } from "bun:test";
import { until } from "../../dev/fakeircd/testing.ts";
import { cellWidth } from "../ui/display.ts";
import { DEMO_NETWORKS } from "./demo.ts";
import { IrcManager } from "./manager.ts";
import { STATUS_BUFFER } from "./names.ts";
import { findBuffer } from "./buffers.ts";
import { at } from "../testFixtures.ts";

let m: IrcManager | undefined;
afterEach(() => m?.disconnectAll());

test("/whois in the demo is worded as a real WHOIS reply", async () => {
  m = new IrcManager();
  m.startDemo();
  m.setActive("demo-libera", "#honk");
  m.handleInput("/whois alice");
  const lines = () =>
    findBuffer(
      m!.getSnapshot().servers.find((s) => s.id === "demo-libera"),
      "#honk",
    )?.messages.map((x) => x.text)
      .filter((t) => t.startsWith("alice ")) ?? [];
  await until(() => lines().length > 0);
  expect(lines()).toEqual([
    "alice is ~alice@user/alice",
    "alice is in @#honk",
    "alice is on libera.chat",
    "alice has been idle 2 minutes",
  ]);
});

test("a demo server has no host, so connecting it does nothing", async () => {
  m = new IrcManager();
  m.startDemo();
  const libera = () => m!.getSnapshot().servers.find((s) => s.id === "demo-libera");
  await until(() => libera() !== undefined);
  const seen = () => ({ status: libera()!.status, lines: findBuffer(libera()!, STATUS_BUFFER)!.messages.length });
  const before = seen();
  await m.connectServer("demo-libera");
  // A Session would say "connecting" at once. A change of Buffer renders the state now.
  m.setActive("demo-libera", STATUS_BUFFER);
  await until(() => m!.getSnapshot().active?.buffer === STATUS_BUFFER);
  expect(seen()).toEqual(before);
});

test("the demo has wide characters to show how honk measures them", () => {
  const birds = DEMO_NETWORKS.find((n) => n.id === "demo-libera")?.buffers.find((b) => b.name === "#birds");
  // Wider in cells than in code units: CJK. Narrower: a ZWJ emoji or a flag.
  const wide = (text: string) => cellWidth(text) > text.length;
  const emoji = (text: string) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(text);
  expect(birds?.topic).toSatisfy((t) => !!t && wide(t) && emoji(t));
  expect(birds?.lines.some((l) => wide(l.text))).toBe(true);
  expect(birds?.lines.some((l) => l.text.includes("\u200d"))).toBe(true);
});

test("/demo after closing the demo servers brings them back", async () => {
  m = new IrcManager();
  m.startDemo();
  await Bun.sleep(0);
  const ids = () => m!.getSnapshot().servers.map((s) => s.id);
  const demoIds = ids();
  for (const id of demoIds) m.runCommandOn(id, "/close");
  await Bun.sleep(0);
  expect(ids()).toEqual([]);
  m.handleInput("/demo");
  await Bun.sleep(0);
  expect(ids()).toEqual(demoIds);
  expect(m.getSnapshot().active).toEqual(at("demo-libera", "#honk"));
});
