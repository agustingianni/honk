/**
 * The read path: socket bytes -> lines -> text. It cuts on bytes, so a UTF-8 character
 * split between two socket reads arrives whole (#148), and it decodes each line on its
 * own, as UTF-8 or else windows-1252 (#184).
 *
 *   const framer = new LineFramer();
 *   for (const ev of framer.push(chunk)) {
 *     if (ev.kind === "line") session.receive(decodeLine(ev.bytes).text);
 *   }
 */

/**
 * The longest line the Framer keeps, "\r\n" included, and LineSplitter in
 * src/irc/ircLine.ts too. A normal IRC line is at most 8191 bytes of IRCv3 tags and a
 * 512-byte message, but a server may allow longer messages (ISUPPORT LINELEN), so the
 * limit leaves plenty of room.
 */
export const MAX_LINE_BYTES = 64 * 1024;

type FramerEvent =
  | { readonly kind: "line"; readonly bytes: Uint8Array }
  | { readonly kind: "too-long"; readonly bytes: number };

/**
 * Cuts a byte stream at "\n" and strips every "\r" before it. Empty lines are skipped.
 * A line over `maxBytes` is dropped and reported once. A lone "\r" does not end a line
 * (modern-irc: only CRLF, or LF, does).
 *
 *   push("PING a\r\n" + 100_000 x "x" + "\r\nPING b\r\n")
 *   -> line "PING a", too-long, line "PING b"
 */
export class LineFramer {
  private buf = new Uint8Array(4096);
  private len = 0;
  /** True while skipping the rest of a line that was too long. */
  private dropping = false;

  constructor(private readonly maxBytes = MAX_LINE_BYTES) {}

  *push(chunk: Uint8Array): Generator<FramerEvent> {
    let start = 0;
    while (start < chunk.length) {
      const nl = chunk.indexOf(10, start);
      const end = nl === -1 ? chunk.length : nl;
      const part = chunk.subarray(start, end);
      start = end + 1;

      if (this.dropping) {
        if (nl !== -1) this.dropping = false;
        continue;
      }
      if (this.len + part.length + 1 > this.maxBytes) {
        const bytes = this.len + part.length;
        this.len = 0;
        this.dropping = nl === -1;
        yield { kind: "too-long", bytes };
        continue;
      }
      if (nl === -1) {
        this.append(part);
        continue;
      }
      let line = part;
      if (this.len > 0) {
        this.append(part);
        line = this.buf.slice(0, this.len);
        this.len = 0;
      }
      let n = line.length;
      while (n > 0 && line[n - 1] === 13) n--; // also "\r\r\n" (senpai irc/channel.go:34)
      if (n > 0) yield { kind: "line", bytes: line.subarray(0, n) };
    }
  }

  /** Bytes of a line that has not ended yet. */
  get buffered(): number {
    return this.len;
  }

  private append(part: Uint8Array): void {
    if (this.len + part.length > this.buf.length) {
      const next = new Uint8Array(Math.max(this.buf.length * 2, this.len + part.length));
      next.set(this.buf.subarray(0, this.len));
      this.buf = next;
    }
    this.buf.set(part, this.len);
    this.len += part.length;
  }
}

export type Encoding = "utf-8" | "windows-1252";

// Each line is decoded on its own, so a U+FEFF at the start of a line must stay.
const utf8Strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
// WHATWG maps "latin1" and "iso-8859-1" to windows-1252 too.
const cp1252 = new TextDecoder("windows-1252");

/**
 * Strict UTF-8 first. A line that is not valid UTF-8 is read as windows-1252, as the
 * modern-irc appendix suggests: "caf\xE9" -> "café", "\x80" -> "€".
 */
export function decodeLine(bytes: Uint8Array): { readonly text: string; readonly encoding: Encoding } {
  try {
    return { text: utf8Strict.decode(bytes), encoding: "utf-8" };
  } catch {
    return { text: cp1252.decode(bytes), encoding: "windows-1252" };
  }
}
