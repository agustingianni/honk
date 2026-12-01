import { expect, test } from "bun:test";
import { decodeImage, fitInside, PREVIEW_MAX_WIDTH } from "./decodeImage.ts";
import { PreviewError } from "./fetchImage.ts";
import { pngHeader, pngImage } from "./testImages.ts";

test("a PNG decodes into a new image built from its pixels", () => {
  for (const opaque of [false, true]) {
    const image = decodeImage(pngImage(4, 3, opaque));
    try {
      expect(image.width).toBe(4);
      expect(image.height).toBe(3);
      const raw = image.raw("rgba8");
      expect(raw.data[0]).toBe(0x80);
      expect(raw.data[3]).toBe(opaque ? 0xff : 0x80);
    } finally {
      image.dispose();
    }
  }
});

test("a large image is scaled down before it is kept", () => {
  const image = decodeImage(pngImage(3200, 100));
  try {
    expect(image.width).toBe(PREVIEW_MAX_WIDTH);
    expect(image.height).toBe(50);
  } finally {
    image.dispose();
  }
  expect(fitInside(100, 50, 1600, 1200)).toEqual({ width: 100, height: 50 });
  expect(fitInside(4000, 4000, 1600, 1200)).toEqual({ width: 1200, height: 1200 });
});

test("damaged bytes give a plain sentence, not a crash", () => {
  expect(() => decodeImage(pngHeader(10, 10))).toThrow(PreviewError);
  expect(() => decodeImage(new TextEncoder().encode("<html>"))).toThrow("honk cannot read this kind of image.");
});
