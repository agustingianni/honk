import { describe, expect, test } from "bun:test";
import { terminalTitle } from "./terminalTitle.ts";
import { buffer, server } from "./testFixtures.ts";
import type { ActiveBuffer, ServerState, StoreSnapshot } from "./types.ts";

function snapshot(servers: ServerState[], active: ActiveBuffer | null): StoreSnapshot {
  return { servers, active, pins: [], update: null, notices: [] };
}

describe("terminalTitle", () => {
  test("is only honk on the welcome screen", () => {
    expect(terminalTitle(snapshot([], null))).toBe("honk");
  });

  test("names the buffer on screen", () => {
    const libera = server("libera", [buffer("*status"), buffer("#rust")]);
    expect(terminalTitle(snapshot([libera], { serverId: "libera", buffer: "#rust" }))).toBe("#rust - honk");
  });

  test("names the server for its *status", () => {
    const libera = server("libera", [buffer("*status")], { name: "Libera.Chat" });
    expect(terminalTitle(snapshot([libera], { serverId: "libera", buffer: "*status" }))).toBe("Libera.Chat - honk");
  });

  test("counts the buffers with a mention, on every server, first", () => {
    const libera = server("libera", [buffer("#rust"), buffer("#honk", { hasMention: true, unread: 3 })]);
    const oftc = server("oftc", [buffer("alice", { hasMention: true, unread: 1 }), buffer("#debian", { unread: 9 })]);
    expect(terminalTitle(snapshot([libera, oftc], { serverId: "libera", buffer: "#rust" }))).toBe("(2) #rust - honk");
  });

  test("counts the buffer on screen while its mention waits, as when you are in another window", () => {
    const libera = server("libera", [buffer("#rust", { hasMention: true, unread: 1 })]);
    expect(terminalTitle(snapshot([libera], { serverId: "libera", buffer: "#rust" }))).toBe("(1) #rust - honk");
  });

  test("finds the buffer on screen by its key, not its name", () => {
    const rust = buffer("#Rust");
    const libera = { ...server("libera"), buffers: { "#rust": rust }, bufferOrder: ["#rust"] };
    expect(terminalTitle(snapshot([libera], { serverId: "libera", buffer: "#rust" }))).toBe("#Rust - honk");
  });

  test("takes escape sequences, control characters and line breaks out of a name", () => {
    const evil = buffer("#a\x1b]0;owned\x07b\r\nc\x07");
    const libera = { ...server("libera"), buffers: { evil }, bufferOrder: ["evil"] };
    expect(terminalTitle(snapshot([libera], { serverId: "libera", buffer: "evil" }))).toBe("#ab c - honk");
  });

  test("turns a tab into a space: IRC allows one in a channel name, and OpenTUI refuses it in a title", () => {
    const libera = server("libera", [buffer("#a\tb")]);
    expect(terminalTitle(snapshot([libera], { serverId: "libera", buffer: "#a\tb" }))).toBe("#a b - honk");
  });

  test("never holds a control character, which OpenTUI refuses", () => {
    const names = ["#a\x00b", "#a\x7fb", "#a\u009db", "#a\u009b31mb", "#a\rb", "#a\x1b[2Jb", "#a\x1b]52;c;eA==\x1b\\b", "\t#a\t", "#a\u202eb"];
    for (const name of names) {
      const libera = { ...server("libera"), buffers: { x: buffer(name) }, bufferOrder: ["x"] };
      expect(terminalTitle(snapshot([libera], { serverId: "libera", buffer: "x" }))).not.toMatch(/[\p{Cc}\p{Bidi_Control}]/u);
    }
  });
});
