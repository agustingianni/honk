import { expect, test } from "bun:test";
import { decodeImage, fitInside, flatten, PREVIEW_MAX_WIDTH, type Rgb } from "./decodeImage.ts";
import { PreviewError } from "./fetchImage.ts";
import { pngHeader, pngImage } from "./testImages.ts";

const WHITE: Rgb = [255, 255, 255];

test("a PNG decodes into a new image built from its pixels", () => {
  for (const opaque of [false, true]) {
    const image = decodeImage(pngImage(4, 3, opaque), WHITE);
    try {
      expect(image.width).toBe(4);
      expect(image.height).toBe(3);
      const raw = image.raw("rgba8");
      // Every pixel is 0x80 gray. The transparent one is painted over white, so it is lighter.
      expect(raw.data[0]).toBe(opaque ? 0x80 : 191);
      expect(raw.data[3]).toBe(0xff);
    } finally {
      image.dispose();
    }
  }
});

test("a large image is scaled down before it is kept", () => {
  const image = decodeImage(pngImage(3200, 100), WHITE);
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
  expect(() => decodeImage(pngHeader(10, 10), WHITE)).toThrow(PreviewError);
  expect(() => decodeImage(new TextEncoder().encode("<html>"), WHITE)).toThrow("honk cannot read this kind of image.");
});

test("transparent pixels are painted over the background color, so none stays transparent", () => {
  const pixels = new Uint8Array([255, 0, 0, 128, 10, 20, 30, 0, 1, 2, 3, 255]);
  flatten(pixels, WHITE);
  expect([...pixels]).toEqual([255, 127, 127, 255, 255, 255, 255, 255, 1, 2, 3, 255]);
  // A fully transparent pixel takes the box color, such as a dark theme's background.
  const clear = new Uint8Array([0, 0, 0, 0]);
  flatten(clear, [30, 30, 46]);
  expect([...clear]).toEqual([30, 30, 46, 255]);
  // Padding at the end of each row is left alone.
  const padded = new Uint8Array([0, 0, 0, 0, 9, 9, 0, 0, 0, 0, 9, 9]);
  flatten(padded, WHITE, 1, 2, 6);
  expect([...padded]).toEqual([255, 255, 255, 255, 9, 9, 255, 255, 255, 255, 9, 9]);
});
