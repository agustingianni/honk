/**
 * For tests: a Transport with no socket, so the test plays the server.
 *
 *   const srv = fakeServer();
 *   const s = new Session({ ..., transport: srv.transport, clock });
 *   s.connect();
 *   await flush();
 *   srv.send(":srv 001 goose :Welcome");
 *   expect(srv.written).toContain("CAP LS 302");
 */

import type { Link, Target, Transport } from "./transport.ts";

export interface FakeServer {
  readonly transport: Transport;
  /** Lines the client wrote, without "\r\n". */
  readonly written: string[];
  readonly targets: Target[];
  /** Server -> client. Adds "\r\n" to a string. */
  send(text: string | Uint8Array): void;
  /** The server closes the socket. */
  close(): void;
  /** True while a link is open. */
  readonly open: boolean;
  /** Makes the next open() fail with this error. */
  failNext(e: Error): void;
  /** The peer address the next links report. Unset: they report none. */
  peer: string | undefined;
}

export function fakeServer(): FakeServer {
  const written: string[] = [];
  const targets: Target[] = [];
  let push: ((c: Uint8Array | null) => void) | undefined;
  let nextError: Error | undefined;
  const enc = new TextEncoder();
  const transport: Transport = {
    async open(target, signal) {
      targets.push(target);
      if (nextError) {
        const e = nextError;
        nextError = undefined;
        throw e;
      }
      const queue: (Uint8Array | null)[] = [];
      let wake: (() => void) | undefined;
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        queue.push(null);
        wake?.();
        if (push === p) push = undefined;
      };
      const p = (c: Uint8Array | null) => {
        if (c === null) return close();
        queue.push(c);
        wake?.();
      };
      push = p;
      signal.addEventListener("abort", close, { once: true });
      const link: Link = {
        write: (l) => void (closed || written.push(l)),
        async *chunks() {
          for (;;) {
            const c = queue.shift();
            if (c === null) return;
            if (c) {
              yield c;
              continue;
            }
            await new Promise<void>((r) => (wake = r));
          }
        },
        close,
        ...(server.peer !== undefined ? { peer: server.peer } : {}),
      };
      return link;
    },
  };
  const server: FakeServer = {
    peer: undefined,
    transport,
    written,
    targets,
    send: (t) => push?.(typeof t === "string" ? enc.encode(t + "\r\n") : t),
    close: () => push?.(null),
    get open() {
      return push !== undefined;
    },
    failNext: (e) => void (nextError = e),
  };
  return server;
}

/** Lets the read loop run: it awaits between chunks. */
export async function flush(n = 5): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setImmediate(r));
}
