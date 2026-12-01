/**
 * The real type and the pixel size of an image, read from its first bytes, before any
 * decoder sees it. A small file can hold a huge image: a PNG of 50000 x 50000 pixels
 * compresses to a few megabytes and would take 10 GB once decoded. So honk reads the
 * size from the header and refuses a large image before it decodes anything.
 *
 *   sniffImage(pngBytes) -> { format: "png", width: 640, height: 480 }
 *   sniffImage(htmlBytes) -> undefined
 */

export type ImageFormat = "png" | "jpeg" | "gif" | "webp";

/** How honk names each format in a sentence. */
export const FORMAT_NAMES: Readonly<Record<ImageFormat, string>> = { png: "PNG", jpeg: "JPEG", gif: "GIF", webp: "WebP" };

export interface ImageHeader {
  format: ImageFormat;
  width: number;
  height: number;
}

/** The longest side honk decodes, in pixels. */
export const MAX_IMAGE_SIDE = 8000;
/** The most pixels honk decodes: 16 million pixels take 64 MB as RGBA. */
export const MAX_IMAGE_PIXELS = 16_000_000;

const startsWith = (bytes: Uint8Array, at: number, text: string) =>
  bytes.length >= at + text.length && [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
const u16be = (b: Uint8Array, at: number) => (b[at]! << 8) | b[at + 1]!;
const u16le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8);
const u24le = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const u32be = (b: Uint8Array, at: number) => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;

function png(b: Uint8Array): ImageHeader | undefined {
  // The signature, then the IHDR chunk, which must come first.
  if (b.length < 24 || !startsWith(b, 0, "\x89PNG\r\n\x1a\n") || !startsWith(b, 12, "IHDR")) return undefined;
  return { format: "png", width: u32be(b, 16), height: u32be(b, 20) };
}

function gif(b: Uint8Array): ImageHeader | undefined {
  if (b.length < 10 || !(startsWith(b, 0, "GIF87a") || startsWith(b, 0, "GIF89a"))) return undefined;
  return { format: "gif", width: u16le(b, 6), height: u16le(b, 8) };
}

function webp(b: Uint8Array): ImageHeader | undefined {
  if (b.length < 30 || !startsWith(b, 0, "RIFF") || !startsWith(b, 8, "WEBP")) return undefined;
  if (startsWith(b, 12, "VP8 ")) {
    // A lossy key frame: a 3-byte frame tag, the start code, then 14-bit sizes.
    if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return undefined;
    return { format: "webp", width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
  }
  if (startsWith(b, 12, "VP8L")) {
    // Lossless: the signature byte 0x2f, then width - 1 and height - 1 in 14 bits each.
    if (b[20] !== 0x2f) return undefined;
    const bits = b[21]! | (b[22]! << 8) | (b[23]! << 16) | (b[24]! << 24);
    return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (startsWith(b, 12, "VP8X")) {
    // Extended: the canvas width - 1 and height - 1 in 24 bits each.
    return { format: "webp", width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
  }
  return undefined;
}

function jpeg(b: Uint8Array): ImageHeader | undefined {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
  let at = 2;
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return undefined;
    const marker = b[at + 1]!;
    // Fill bytes before a marker.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    // Markers without a length: TEM and RST0 to RST7.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // Start of scan or end of image before any frame header.
    if (marker === 0xda || marker === 0xd9) return undefined;
    const length = u16be(b, at + 2);
    if (length < 2) return undefined;
    // SOF0 to SOF15, but DHT (C4), JPG (C8) and DAC (CC) are not frame headers.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (at + 9 > b.length) return undefined;
      return { format: "jpeg", height: u16be(b, at + 5), width: u16be(b, at + 7) };
    }
    at += 2 + length;
  }
  return undefined;
}

/** The format and size the header says, or undefined when the bytes are not a PNG, JPEG, GIF or WebP. */
export function sniffImage(bytes: Uint8Array): ImageHeader | undefined {
  return png(bytes) ?? jpeg(bytes) ?? gif(bytes) ?? webp(bytes);
}

/** Why honk does not decode an image of this size, or undefined when it may. */
export function sizeProblem({ width, height }: { width: number; height: number }): string | undefined {
  if (width === 0 || height === 0) return "The image says it has no pixels.";
  if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE || width * height > MAX_IMAGE_PIXELS) {
    return `The image is ${width} x ${height} pixels, which is too large to show. honk shows images up to ${MAX_IMAGE_SIDE} pixels on a side and ${MAX_IMAGE_PIXELS / 1_000_000} million pixels in all.`;
  }
  return undefined;
}
