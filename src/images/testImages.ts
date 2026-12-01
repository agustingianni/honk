/**
 * Small image files built in the test, so no test needs a file from the network.
 *
 *   pngImage(4, 3)            -> a real 4 x 3 RGBA PNG
 *   pngHeader(50000, 50000)   -> only the signature and IHDR of a huge PNG
 */

import { crc32, deflateSync } from "node:zlib";

function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, "latin1");
  Buffer.from(data).copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type, "latin1"), data])), 8 + data.length);
  return chunk;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ihdr(width: number, height: number, colorType: number): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data[8] = 8; // bit depth
  data[9] = colorType; // 6: RGBA, 2: RGB
  return pngChunk("IHDR", data);
}

/** A real PNG: RGBA (with half alpha) or, with `opaque`, RGB. */
export function pngImage(width: number, height: number, opaque = false): Uint8Array {
  const channels = opaque ? 3 : 4;
  const row = width * channels + 1;
  const raw = Buffer.alloc(row * height, 0x80);
  for (let y = 0; y < height; y++) raw[y * row] = 0; // filter: none
  return new Uint8Array(
    Buffer.concat([
      PNG_SIGNATURE,
      ihdr(width, height, opaque ? 2 : 6),
      pngChunk("IDAT", deflateSync(raw)),
      pngChunk("IEND", new Uint8Array()),
    ]),
  );
}

/** The start of a PNG that says it is `width` x `height`, with no pixel data. */
export function pngHeader(width: number, height: number): Uint8Array {
  return new Uint8Array(Buffer.concat([PNG_SIGNATURE, ihdr(width, height, 6)]));
}

/** The start of a GIF of this size. */
export function gifHeader(width: number, height: number): Uint8Array {
  const b = Buffer.alloc(13);
  b.write("GIF89a", 0, "latin1");
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return new Uint8Array(b);
}

/** The start of a baseline JPEG of this size, with an APP0 segment before the frame header. */
export function jpegHeader(width: number, height: number): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof0]);
}

/** The start of a WebP of this size, in one of its three forms. */
export function webpHeader(width: number, height: number, form: "VP8 " | "VP8L" | "VP8X"): Uint8Array {
  const b = Buffer.alloc(40);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(32, 4);
  b.write("WEBP", 8, "latin1");
  b.write(form, 12, "latin1");
  if (form === "VP8 ") {
    b[23] = 0x9d;
    b[24] = 0x01;
    b[25] = 0x2a;
    b.writeUInt16LE(width, 26);
    b.writeUInt16LE(height, 28);
  } else if (form === "VP8L") {
    b[20] = 0x2f;
    b.writeUInt32LE(((width - 1) | ((height - 1) << 14)) >>> 0, 21);
  } else {
    b.writeUIntLE(width - 1, 24, 3);
    b.writeUIntLE(height - 1, 27, 3);
  }
  return new Uint8Array(b);
}
