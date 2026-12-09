import { describe, expect, test } from "bun:test";
import { isTerminalTitle, terminalTitle } from "./terminalTitle.ts";
import { buffer, server } from "./testFixtures.ts";
import type { ActiveBuffer, BufferKey, BufferState, ServerState, StoreSnapshot } from "./types.ts";

function snapshot(servers: ServerState[], active: ActiveBuffer | null): StoreSnapshot {
  return { servers, active, pins: [], update: null, notices: [] };
}

/** The title with `buffers` (by key) on server "libera" and the one at `key` on screen. */
function titleOf(buffers: Record<string, BufferState>, key: string, extra: Partial<ServerState> = {}): string {
  const keyed = buffers as Record<BufferKey, BufferState>;
  const libera = { ...server("libera"), buffers: keyed, bufferOrder: Object.keys(keyed) as BufferKey[], ...extra };
  return terminalTitle(snapshot([libera], { serverId: "libera", buffer: key }));
}

/** A title for a buffer named `name`, on screen. */
const titleFor = (name: string) => titleOf({ x: buffer(name) }, "x");

describe("terminalTitle", () => {
  test("is only honk on the welcome screen", () => {
    expect(terminalTitle(snapshot([], null))).toBe("honk");
  });

  test("names the buffer on screen, and a DM with its @, as in the sidebar", () => {
    expect(titleFor("#rust")).toBe("#rust - honk");
    expect(titleFor("alice")).toBe("@alice - honk");
  });

  test("names the server for its *status", () => {
    expect(titleOf({ "*status": buffer("*status") }, "*status", { name: "Libera.Chat" })).toBe("Libera.Chat - honk");
  });

  test("counts the buffers with a mention, on every server, first", () => {
    const libera = server("libera", [buffer("#rust"), buffer("#honk", { hasMention: true, unread: 3 })]);
    const oftc = server("oftc", [buffer("alice", { hasMention: true, unread: 1 }), buffer("#debian", { unread: 9 })]);
    expect(terminalTitle(snapshot([libera, oftc], { serverId: "libera", buffer: "#rust" }))).toBe("(2) #rust - honk");
  });

  test("counts the buffer on screen while its mention waits, as when you are in another window", () => {
    expect(titleOf({ "#rust": buffer("#rust", { hasMention: true, unread: 1 }) }, "#rust")).toBe("(1) #rust - honk");
  });

  test("finds the buffer on screen by its key, not its name", () => {
    expect(titleOf({ "#rust": buffer("#Rust") }, "#rust")).toBe("#Rust - honk");
  });

  test("takes escape sequences and control characters out of a name, and makes line breaks spaces", () => {
    expect(titleFor("#a\x1b]0;owned\x07b\r\nc\x07")).toBe("#ab c - honk");
  });

  test("turns a tab into a space: IRC allows one in a channel name, and OpenTUI refuses it in a title", () => {
    expect(titleFor("#a\tb")).toBe("#a b - honk");
  });

  test("never holds a control character, which OpenTUI refuses, and always has its shape", () => {
    const names = ["#a\x00b", "#a\x7fb", "#a\u009db", "#a\u009b31mb", "#a\rb", "#a\x1b[2Jb", "#a\x1b]52;c;eA==\x1b\\b", "\t#a\t", "#a\u202eb", "\x07"];
    for (const name of names) {
      const title = titleOf({ x: buffer(name, { hasMention: true }) }, "x");
      expect(title).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
      expect(isTerminalTitle(title)).toBe(true);
    }
  });
});

describe("isTerminalTitle", () => {
  test("takes honk's own titles and nothing else", () => {
    for (const ok of ["honk", "#rust - honk", "(12) @alice - honk"]) expect(isTerminalTitle(ok)).toBe(true);
    for (const bad of ["", "ZQX", "#rust", "#a\x01 - honk", "(x) honk", "honk!"]) expect(isTerminalTitle(bad)).toBe(false);
  });
});
