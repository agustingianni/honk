import { describe, expect, test } from "bun:test";
import { compareVersions } from "./version.ts";

describe("compareVersions", () => {
  test.each([
    ["v0.3.0", "v0.2.0", 1],
    ["v0.2.0", "v0.3.0", -1],
    ["v0.10.0", "v0.9.0", 1], // numbers, not text
    ["v1.0.0", "v1.0.0", 0],
    ["v1.0.0", "v1.0.0-rc.1", 1], // a release is newer than its pre-release
    ["v1.0.0-rc.1", "v1.0.0-rc.2", -1],
    ["v1.0.0-5-gabc1234", "v1.0.0", 1], // a local build after a tag is newer than the tag
    ["v1.0.0-dirty", "v1.0.0", 1],
    ["v1.0.0-5-gabc1234-dirty", "v1.0.0-rc.1", 1],
    ["v1.0.0-5-gabc1234", "v1.1.0", -1],
  ])("%s vs %s", (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(sign);
  });

  test("returns NaN for tags it cannot read", () => {
    expect(compareVersions("nightly", "v1.0.0")).toBeNaN();
    expect(compareVersions("nightly", "nightly")).toBe(0);
  });
});
