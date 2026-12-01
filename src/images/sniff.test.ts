import { expect, test } from "bun:test";
import { MAX_IMAGE_SIDE, sizeProblem, sniffImage } from "./sniff.ts";
import { gifHeader, jpegHeader, pngHeader, pngImage, webpHeader } from "./testImages.ts";

test("the header gives the real type and size of each format", () => {
  expect(sniffImage(pngImage(4, 3))).toEqual({ format: "png", width: 4, height: 3 });
  expect(sniffImage(gifHeader(320, 200))).toEqual({ format: "gif", width: 320, height: 200 });
  expect(sniffImage(jpegHeader(1024, 768))).toEqual({ format: "jpeg", width: 1024, height: 768 });
  expect(sniffImage(webpHeader(640, 480, "VP8 "))).toEqual({ format: "webp", width: 640, height: 480 });
  expect(sniffImage(webpHeader(640, 480, "VP8L"))).toEqual({ format: "webp", width: 640, height: 480 });
  expect(sniffImage(webpHeader(16000, 9000, "VP8X"))).toEqual({ format: "webp", width: 16000, height: 9000 });
});

test("bytes that are not an image, or a cut header, give nothing", () => {
  const text = (s: string) => new TextEncoder().encode(s);
  expect(sniffImage(text("<!doctype html><html>"))).toBeUndefined();
  expect(sniffImage(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
  expect(sniffImage(new Uint8Array())).toBeUndefined();
  expect(sniffImage(pngHeader(10, 10).slice(0, 20))).toBeUndefined();
  // A JPEG whose scan starts before any frame header.
  expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]))).toBeUndefined();
});

test("a huge image is refused by its header size, before any decoding", () => {
  expect(sizeProblem({ width: 50000, height: 50000 })).toContain("50000 x 50000 pixels, which is too large");
  expect(sizeProblem({ width: MAX_IMAGE_SIDE + 1, height: 10 })).toBeDefined();
  // Each side is fine, but the pixels in all are too many.
  expect(sizeProblem({ width: 5000, height: 5000 })).toBeDefined();
  expect(sizeProblem({ width: 0, height: 10 })).toBeDefined();
  expect(sizeProblem({ width: 1920, height: 1080 })).toBeUndefined();
});
