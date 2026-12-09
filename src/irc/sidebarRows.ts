// The rows of the sidebar, in order: the one place that decides which Buffers it shows.
// The Sidebar draws them, and the manager walks them for Alt+Up and Alt+Down and for the
// neighbor a close lands on, so the keys always follow the screen.

import type { ActiveBuffer, BufferKey, BufferState, ServerState } from "../types.ts";
import { findBuffer, hasBadge } from "./buffers.ts";

/** A Buffer row of the sidebar. */
export interface SidebarRow {
  server: ServerState;
  buf: BufferState;
  /** Its key in the server's buffers. */
  bufName: BufferKey;
}

export interface SidebarRows {
  /** The Pinned section, in pin order: the pins whose server and Buffer are here. */
  pinned: SidebarRow[];
  /** Each server's group, with its Buffers that are not pinned and not hidden. */
  groups: { server: ServerState; rows: SidebarRow[] }[];
  /** How many Buffers "Show Only Pinned and Unread" hides. */
  hidden: number;
}

/**
 * The rows of the sidebar. With `hideRead` ("Show Only Pinned and Unread", Alt+H, #272),
 * a server's group keeps only the active Buffer, those with unread Lines or a Mention,
 * and *status while its Server is not connected. The active one hides once you switch
 * away from it. The Pinned section always shows all of its Buffers.
 *
 *   lab: *status, #rust (3 unread), #zig, erin (active); #bun pinned; hideRead
 *   -> pinned [#bun], lab [#rust, erin], hidden 2
 */
export function sidebarRows(
  servers: readonly ServerState[],
  pins: readonly ActiveBuffer[],
  active: ActiveBuffer | null,
  hideRead: boolean,
): SidebarRows {
  const pinned = pins.flatMap((pin) => {
    const server = servers.find((s) => s.id === pin.serverId);
    const buf = findBuffer(server, pin.buffer);
    return server && buf ? [{ server, buf, bufName: pin.buffer }] : [];
  });
  const isPinned = (server: ServerState, bufName: string) =>
    pinned.some((row) => row.server === server && row.bufName === bufName);
  let hidden = 0;
  const groups = servers.map((server) => {
    const rows: SidebarRow[] = [];
    for (const bufName of server.bufferOrder) {
      const buf = server.buffers[bufName];
      if (!buf || isPinned(server, bufName)) continue;
      const isActive = active?.serverId === server.id && active.buffer === bufName;
      if (hideRead && !shownWhenHidingRead(server, buf, isActive)) {
        hidden++;
        continue;
      }
      rows.push({ server, buf, bufName });
    }
    return { server, rows };
  });
  return { pinned, groups, hidden };
}

/** Whether a server's group shows `buf` with "Show Only Pinned and Unread" on. */
function shownWhenHidingRead(server: ServerState, buf: BufferState, isActive: boolean): boolean {
  if (isActive || hasBadge(buf)) return true;
  return buf.kind === "status" && server.status !== "connected";
}

/** The rows from top to bottom, as Alt+Down walks them. */
export function sidebarOrder(rows: SidebarRows): ActiveBuffer[] {
  return [...rows.pinned, ...rows.groups.flatMap((g) => g.rows)].map((row) => ({ serverId: row.server.id, buffer: row.bufName }));
}
