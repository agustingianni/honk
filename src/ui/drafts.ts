import { hasBuffer } from "../irc/buffers.ts";
import type { ServerState } from "../types.ts";

/** The unsent text of one buffer, and where its cursor was, as a UTF-16 index. */
export interface Draft {
  text: string;
  cursor: number;
}

/**
 * The text you typed in each buffer and did not send. Each buffer keeps its own, so a
 * half-written line in #rust stays in #rust while you read #go, and Enter in #go can't
 * send it there. A buffer with no draft starts empty. Drafts live in memory only: one
 * can hold a password, such as a half-typed /oper.
 *
 *   put("libera", "#rust", { text: "I think the borrow", cursor: 18 })
 *   take("libera", "#go")    -> undefined: #go starts empty
 *   take("libera", "#rust")  -> the draft, which leaves the store
 */
export class Drafts {
  /** Server id -> buffer name -> draft. */
  private readonly byServer = new Map<string, Map<string, Draft>>();

  /** Keeps `draft` for the buffer, or forgets the buffer's draft when its text is empty. */
  put(serverId: string, buffer: string, draft: Draft): void {
    if (draft.text === "") {
      this.byServer.get(serverId)?.delete(buffer);
      return;
    }
    let drafts = this.byServer.get(serverId);
    if (!drafts) this.byServer.set(serverId, (drafts = new Map()));
    drafts.set(buffer, draft);
  }

  /** The buffer's draft, which leaves the store: the input holds it from now on. */
  take(serverId: string, buffer: string): Draft | undefined {
    const drafts = this.byServer.get(serverId);
    const draft = drafts?.get(buffer);
    drafts?.delete(buffer);
    return draft;
  }

  /**
   * Forgets the drafts of buffers and servers that are gone, so a channel you close and
   * join again starts empty. The server's own buffer, named "", stays while its server does.
   */
  prune(servers: readonly ServerState[]): void {
    for (const [serverId, drafts] of this.byServer) {
      const server = servers.find((s) => s.id === serverId);
      if (!server) {
        this.byServer.delete(serverId);
        continue;
      }
      for (const buffer of drafts.keys()) {
        if (buffer !== "" && !hasBuffer(server, buffer)) drafts.delete(buffer);
      }
    }
  }
}
