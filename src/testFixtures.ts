/**
 * Full ServerState and BufferState values for tests. They have every required field,
 * so a new required field fails the typecheck here instead of hiding behind a cast.
 */
import { createBuffer } from "./irc/buffers.ts";
import { bufferKindFor } from "./irc/names.ts";
import type { BufferState, NickEntry, ServerState } from "./types.ts";

/** An empty buffer whose kind comes from its name (*status, a channel, or a DM), with `extra` on top. */
export function buffer(name: string, extra: Partial<BufferState> = {}): BufferState {
  return { ...createBuffer(name, bufferKindFor(name)), ...extra };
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
  return {
    id,
    name: id,
    config: { id, host: "127.0.0.1", nick },
    status: "connected",
    nick,
    casemapping: "rfc1459",
    tls: false,
    buffers: Object.fromEntries(buffers.map((b) => [b.name, b])),
    bufferOrder: buffers.map((b) => b.name),
    ...extra,
  };
}
