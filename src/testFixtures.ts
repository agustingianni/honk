/**
 * Full ServerState and BufferState values for tests. They have every required field,
 * so a new required field fails the typecheck here instead of hiding behind a cast.
 */
import { createBuffer } from "./irc/buffers.ts";
import { bufferKindFor } from "./irc/names.ts";
import { DEFAULT_CASEMAPPING, nameKey } from "./irc/protocol/casemapping.ts";
import { DEFAULT_CHANTYPES } from "./irc/protocol/isupport.ts";
import type { StoredLine } from "./log/storedLine.ts";
import type { ActiveBuffer, BufferKey, BufferState, NickEntry, ServerState } from "./types.ts";

/** An empty buffer whose kind comes from its name (*status, a channel, or a DM), with `extra` on top. */
export function buffer(name: string, extra: Partial<BufferState> = {}): BufferState {
  return { ...createBuffer(name, bufferKindFor(name, DEFAULT_CHANTYPES)), ...extra };
}

/** A Line from the Log at time 0: someone else's, not a Mention, with the server's time. */
export function storedLine(line: Pick<StoredLine, "id" | "kind" | "nick"> & Partial<StoredLine>): StoredLine {
  return { time: 0, timeFromServer: true, text: "", self: false, mention: false, ...line };
}

/** Users with no prefix, such as `nicks("goose", "alice")`. */
export function nicks(...names: string[]): NickEntry[] {
  return names.map((nick) => ({ prefix: "", nick }));
}

/**
 * A connected server `id` on 127.0.0.1 where your nick is "goose" (or `extra.nick`,
 * also in its config), holding `buffers` in the order given, with `extra` on top.
 */
export function server(id: string, buffers: BufferState[] = [], extra: Partial<ServerState> = {}): ServerState {
  const nick = extra.nick ?? "goose";
  const casemapping = extra.casemapping ?? "rfc1459";
  const bufferCasemapping = extra.bufferCasemapping ?? casemapping;
  const keyOf = (b: BufferState) => nameKey(b.name, bufferCasemapping) as BufferKey;
  return {
    id,
    name: id,
    config: { id, host: "127.0.0.1", nick },
    status: "connected",
    nick,
    casemapping,
    bufferCasemapping,
    chantypes: DEFAULT_CHANTYPES,
    tls: false,
    buffers: Object.fromEntries(buffers.map((b) => [keyOf(b), b])),
    bufferOrder: buffers.map(keyOf),
    ...extra,
  };
}

/** N in the first "line N" on `screen`, such as the top Line of a scrolled feed. */
export function firstLineNumber(screen: string): number {
  const found = /line (\d+)/.exec(screen);
  if (!found) throw new Error(`no "line N" on screen:\n${screen}`);
  return Number(found[1]);
}

/** The sidebar's column of an app screen: the first `width` cells of each row. */
export function sidebarColumn(screen: string, width = 20): string {
  return screen.split("\n").map((row) => row.slice(0, width)).join("\n");
}

/** The cell of the `nth` (from 0) `text` on `screen`, plus `dx` cells. */
export function cellOf(screen: string[], text: string, nth = 0, dx = 1) {
  let seen = 0;
  for (let y = 0; y < screen.length; y++) {
    for (let x = screen[y]!.indexOf(text); x !== -1; x = screen[y]!.indexOf(text, x + 1)) {
      if (seen++ === nth) return { x: x + dx, y };
    }
  }
  throw new Error(`"${text}" is not on screen:\n${screen.join("\n")}`);
}

/** The names of the Buffers of `server`, in sidebar order. */
export function bufferNames(server: ServerState | undefined): string[] {
  return (server?.bufferOrder ?? []).flatMap((key) => server?.buffers[key]?.name ?? []);
}

/** The key of a Buffer called `name` on a server with the default casemapping. */
export function key(name: string): BufferKey {
  return nameKey(name, DEFAULT_CASEMAPPING) as BufferKey;
}

/** Buffer `name` of server `serverId`, by its key, as the active Buffer and pins hold it. */
export function at(serverId: string, name: string): ActiveBuffer {
  return { serverId, buffer: key(name) };
}
