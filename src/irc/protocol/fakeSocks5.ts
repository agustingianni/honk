/** A fake SOCKS5 proxy for tests of the "proxy" config key (#377). */

import { connect as netConnect, createServer, type Server, type Socket } from "node:net";

/** What the fake proxy got in one CONNECT request. */
export interface Request {
  /** "ip" for ATYP 1 or 4, "name" for ATYP 3. */
  kind: "ip" | "name";
  host: string;
  port: number;
  /** The user and password of RFC 1929, when the client sent them. */
  auth?: { user: string; password: string };
}

/**
 * A small SOCKS5 server (RFC 1928, RFC 1929) for the tests. It answers a CONNECT with
 * `reply` (0 is success), and on success connects to the target and passes the bytes
 * both ways. With `auth`, it offers only user and password, and checks them.
 */
export async function fakeSocks5(opts: { reply?: number; auth?: { user: string; password: string } } = {}) {
  const requests: Request[] = [];
  const sockets = new Set<Socket>();
  const clients = new Set<Socket>();
  const server: Server = createServer((client) => {
    sockets.add(client);
    clients.add(client);
    client.on("error", () => {});
    let buf = Buffer.alloc(0);
    let stage: "hello" | "auth" | "request" | "piping" = "hello";
    let auth: Request["auth"];
    client.on("data", (d) => {
      if (stage === "piping") return;
      buf = Buffer.concat([buf, d as Buffer]);
      if (stage === "hello") {
        if (buf.length < 2 || buf.length < 2 + buf[1]!) return;
        const methods = [...buf.subarray(2, 2 + buf[1]!)];
        buf = buf.subarray(2 + buf[1]!);
        const want = opts.auth ? 2 : 0;
        if (!methods.includes(want)) return void client.end(Buffer.from([5, 0xff]));
        client.write(Buffer.from([5, want]));
        stage = opts.auth ? "auth" : "request";
      }
      if (stage === "auth") {
        if (buf.length < 2) return;
        const ulen = buf[1]!;
        if (buf.length < 3 + ulen) return;
        const plen = buf[2 + ulen]!;
        if (buf.length < 3 + ulen + plen) return;
        auth = { user: buf.subarray(2, 2 + ulen).toString(), password: buf.subarray(3 + ulen, 3 + ulen + plen).toString() };
        buf = buf.subarray(3 + ulen + plen);
        const ok = auth.user === opts.auth!.user && auth.password === opts.auth!.password;
        if (!ok) return void client.end(Buffer.from([1, 1]));
        client.write(Buffer.from([1, 0]));
        stage = "request";
      }
      if (stage === "request") {
        if (buf.length < 5) return;
        const atyp = buf[3]!;
        const addrLen = atyp === 1 ? 4 : atyp === 4 ? 16 : 1 + buf[4]!;
        if (buf.length < 4 + addrLen + 2) return;
        const addr = buf.subarray(4, 4 + addrLen);
        const host =
          atyp === 1
            ? [...addr].join(".")
            : atyp === 4
              ? [...Array(8).keys()].map((i) => addr.readUInt16BE(i * 2).toString(16)).join(":")
              : addr.subarray(1).toString();
        const port = buf.readUInt16BE(4 + addrLen);
        const rest = buf.subarray(4 + addrLen + 2);
        requests.push({ kind: atyp === 3 ? "name" : "ip", host, port, ...(auth ? { auth } : {}) });
        const reply = opts.reply ?? 0;
        const answer = (code: number) => Buffer.from([5, code, 0, 1, 127, 0, 0, 1, 0, 0]);
        if (reply !== 0) return void client.end(answer(reply));
        stage = "piping";
        const upstream = netConnect({ host, port });
        sockets.add(upstream);
        upstream.on("error", () => client.destroy());
        upstream.once("connect", () => {
          client.write(answer(0));
          if (rest.length) upstream.write(rest);
          client.pipe(upstream);
          upstream.pipe(client);
        });
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    requests,
    /** Ends each connection from honk with a TCP reset, as a proxy that crashed. */
    reset: () => {
      for (const s of clients) s.resetAndDestroy();
    },
    stop: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}
