import { expect, test } from "bun:test";
import { changedSettings, SETTING_KEYS, SETTINGS, settingsInEffect } from "./settings.ts";

test("settingsInEffect of an empty config is every default", () => {
  const inEffect = settingsInEffect({});
  for (const key of SETTING_KEYS) expect({ key, value: inEffect[key] }).toEqual({ key, value: SETTINGS[key].default });
});

test("settingsInEffect keeps a value that is set, even one that equals false or 0", () => {
  const inEffect = settingsInEffect({ mouse: false, pasteConfirmLines: 0, lagThreshold: false, joinPart: "smart" });
  expect(inEffect.mouse).toBe(false);
  expect(inEffect.pasteConfirmLines).toBe(0);
  expect(inEffect.lagThreshold).toBe(false);
  expect(inEffect.joinPart).toBe("smart");
  expect(inEffect.bell).toBe(false);
  expect(inEffect.ctcpTime).toBe("utc");
});

test("a setting in effect is undefined only where its default is", () => {
  const inEffect = settingsInEffect({});
  // These compile only because the type has no undefined left in it.
  const mouse: boolean = inEffect.mouse;
  const highlights: readonly string[] = inEffect.highlights;
  // @ts-expect-error The default list is shared, so it is read-only.
  inEffect.highlights.push;
  const nickColumnMax: number = inEffect.nickColumnMax;
  // @ts-expect-error "ascii" left out means honk decides from TERM.
  const ascii: boolean = inEffect.ascii;
  // @ts-expect-error "proxy" left out means no proxy.
  const proxy: string = inEffect.proxy;
  expect([mouse, highlights, nickColumnMax]).toEqual([true, [], 16]);
  expect(ascii).toBeUndefined();
  expect(proxy).toBeUndefined();
  expect(Object.isFrozen(inEffect.highlights)).toBe(true);
});

test("changedSettings counts a key left out as its default", () => {
  expect(changedSettings({ bell: false }, { bell: true, joinPart: "all" })).toEqual(["bell"]);
  expect(changedSettings({ joinPart: "all" }, {})).toEqual([]);
  expect(changedSettings({}, { highlights: ["honk"] })).toEqual(["highlights"]);
});
