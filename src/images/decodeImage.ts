/**
 * Turns checked image bytes into fresh pixels for the terminal.
 *
 * OpenTUI decodes PNG and GIF with Wuffs, JPEG with stb_image and WebP with libwebp
 * 1.6.0, in its native library. Its own limits (16384 pixels on a side, 25 million
 * pixels, 100 MB) back up honk's smaller ones in sniff.ts.
 *
 * One thing OpenTUI does that honk must undo: for an opaque PNG, NativeImage.decode
 * keeps the original file and later sends those very bytes to a Kitty terminal
 * (`f=100`), so the terminal's own PNG decoder would read bytes from the network. So
 * honk copies the decoded pixels into a new NativeImage. The terminal then gets only
 * pixels that honk's process built: raw RGBA for Kitty, Sixel or half blocks.
 */

import { ImageError, NativeImage } from "@opentui/core";
import { PreviewError } from "./fetchImage.ts";

/** The largest image honk keeps for a preview, in pixels. A bigger one is scaled down first. */
export const PREVIEW_MAX_WIDTH = 1600;
export const PREVIEW_MAX_HEIGHT = 1200;

/** The size that fits `width` x `height` inside the box, keeping its shape. Never larger. */
export function fitInside(width: number, height: number, maxWidth: number, maxHeight: number) {
  const scale = Math.min(1, maxWidth / width, maxHeight / height);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const DECODE_ERRORS: Partial<Record<ImageError["code"], string>> = {
  "unsupported-format": "honk cannot read this kind of image.",
  "unsupported-feature": "The image uses a feature honk cannot read.",
  "unsupported-color-space": "The image uses a color space honk cannot read.",
  "malformed-data": "The image file is damaged.",
  "dimension-limit": "The image is too large to show.",
  "memory-limit": "The image is too large to show.",
  "out-of-memory": "There was not enough memory to show the image.",
};

/** Why decoding failed, as a plain sentence. */
export function decodeErrorText(err: unknown): string {
  if (err instanceof ImageError) return DECODE_ERRORS[err.code] ?? "honk could not read the image.";
  return "honk could not read the image.";
}

/**
 * Decodes `bytes` and returns a new image built from its pixels, no larger than
 * PREVIEW_MAX_WIDTH x PREVIEW_MAX_HEIGHT. The caller disposes it. Throws a PreviewError
 * when the bytes do not decode.
 */
export function decodeImage(bytes: Uint8Array): NativeImage {
  const owned: NativeImage[] = [];
  try {
    let image = NativeImage.decode(bytes);
    owned.push(image);
    const size = fitInside(image.width, image.height, PREVIEW_MAX_WIDTH, PREVIEW_MAX_HEIGHT);
    if (size.width !== image.width || size.height !== image.height) {
      image = image.resize({ ...size, kernel: "area" });
      owned.push(image);
    }
    const raw = image.raw("rgba8");
    // A copy: `raw` may point into memory the decoded image owns.
    return NativeImage.fromRgba(raw.data.slice(), raw.width, raw.height, raw.stride);
  } catch (err) {
    throw new PreviewError(decodeErrorText(err));
  } finally {
    for (const image of owned) image.dispose();
  }
}
