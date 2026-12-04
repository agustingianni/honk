/** A fake HTTP CONNECT proxy for tests of an "http://" or "https://" "proxy" (#516, #541). */

import { connect as netConnect, createServer, type Server, type Socket } from "node:net";
import { createServer as createTlsServer } from "node:tls";

/** What the fake proxy got in one CONNECT request. */
export interface ConnectRequest {
  /** The request line, such as "CONNECT irc.example.org:6697 HTTP/1.1". */
  line: string;
  /** The header lines, as sent, without the request line. */
  headers: string[];
}

/**
 * A small HTTP proxy that takes only CONNECT. With `reply`, it answers every request
 * with that status line and closes, such as "HTTP/1.1 403 Forbidden". Otherwise it
 * connects to the target and answers "HTTP/1.1 200 Connection established", then
 * passes the bytes both ways. With `auth`, a request without that Proxy-Authorization
 * gets a 407. `split` cuts its 200 answer into these pieces, sent one by one, and `extra`
 * adds bytes after it, as if the server's first bytes came in the same packet. `hosts`
 * maps a host name to the address the proxy connects to, as the proxy's own DNS. With
 * `tls`, it is an https proxy: clients speak TLS to it with that certificate first.
 */
export async function fakeHttpProxy(
  opts: {
    reply?: string;
    auth?: { user: string; password: string };
    split?: number;
    extra?: string;
    hosts?: Record<string, string>;
    tls?: { cert: string; key: string };
  } = {},
) {
  const requests: ConnectRequest[] = [];
  const sockets = new Set<Socket>();
  const want = opts.auth && `Basic ${Buffer.from(`${opts.auth.user}:${opts.auth.password}`).toString("base64")}`;
  const onClient = (client: Socket) => {
    sockets.add(client);
    client.on("error", () => {});
    let buf = "";
    const onData = (d: Buffer) => {
      buf += d.toString("latin1");
      const end = buf.indexOf("\r\n\r\n");
      if (end < 0) return;
      client.off("data", onData);
      const [line = "", ...headers] = buf.slice(0, end).split("\r\n");
      const rest = Buffer.from(buf.slice(end + 4), "latin1");
      requests.push({ line, headers });
      if (opts.reply) return void client.end(`${opts.reply}\r\nContent-Length: 0\r\n\r\n`);
      const got = headers.find((h) => /^proxy-authorization:/i.test(h))?.replace(/^[^:]*:\s*/, "");
      if (want && got !== want) {
        return void client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fake"\r\nContent-Length: 0\r\n\r\n');
      }
      const m = /^CONNECT (\[[^\]]+\]|[^:\s]+):(\d+) HTTP\/1\.[01]$/.exec(line);
      if (!m) return void client.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      const host = m[1]!.replace(/^\[|\]$/g, "");
      const upstream = netConnect({ host: (opts.hosts && Object.hasOwn(opts.hosts, host) ? opts.hosts[host] : undefined) ?? host, port: Number(m[2]) });
      sockets.add(upstream);
      let up = false;
      // Before the 200, an answer; after it, the bytes are the server's, so only a drop.
      upstream.on("error", () => (up ? client.destroy() : client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")));
      upstream.once("connect", async () => {
        up = true;
        // honk may write as soon as it has the answer's end, before the last piece is out.
        if (rest.length) upstream.write(rest);
        client.pipe(upstream);
        const answer = Buffer.from(`HTTP/1.1 200 Connection established\r\n\r\n${opts.extra ?? ""}`);
        const step = opts.split ?? answer.length;
        for (let i = 0; i < answer.length; i += step) {
          client.write(answer.subarray(i, i + step));
          if (step < answer.length) await Bun.sleep(5);
        }
        upstream.pipe(client);
      });
    };
    client.on("data", onData);
  };
  // A TLS server reports a failed handshake, such as a client that rejects its
  // certificate, as tlsClientError; it needs a handler, or it is an uncaught error.
  const server: Server = opts.tls ? createTlsServer(opts.tls, onClient).on("tlsClientError", () => {}) : createServer(onClient);
  // Counted at TCP, so it also counts a client that gives up in the TLS handshake.
  let connections = 0;
  server.on("connection", () => connections++);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    requests,
    connections: () => connections,
    stop: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
}
