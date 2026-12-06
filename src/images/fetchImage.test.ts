import { afterAll, beforeEach, describe, expect, jest, test } from "bun:test";
import net from "node:net";
import tls from "node:tls";
import { gzipSync } from "node:zlib";
import { fakeHttpProxy } from "../irc/protocol/fakeHttpProxy.ts";
import { fakeSocks5 } from "../irc/protocol/fakeSocks5.ts";
import { socksProxy } from "../irc/protocol/socks5.ts";
import { TEST_PROXY_CERT, TEST_PROXY_KEY, trustForTest } from "../irc/protocol/testProxyCert.ts";
import { isPublicAddress } from "./address.ts";
import { type FetchedImage, fetchImage, type FetchImageOptions, PreviewError } from "./fetchImage.ts";
import { TEST_CERT, TEST_KEY } from "./testCert.ts";
import { gifHeader, pngHeader, pngImage } from "./testImages.ts";

/**
 * A fake image host that writes raw HTTP, so a test can send what a real server would
 * not: a wrong Content-Length, no answer, a body that never ends.
 */
type Route = (socket: net.Socket, path: string) => void;

const PNG = Buffer.from(pngImage(4, 3));
let requests: string[] = [];
/** Bytes the slow route got out before honk hung up. */
let streamed = 0;

function answer(socket: net.Socket, status: string, headers: Record<string, string | number>, body: Uint8Array | string = "") {
  const head = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
  socket.end(Buffer.concat([Buffer.from(`HTTP/1.1 ${status}\r\n${head}Connection: close\r\n\r\n`), Buffer.from(body)]));
}

const routes: Record<string, Route> = {
  "/cat.png": (s) => answer(s, "200 OK", { "Content-Type": "image/png", "Content-Length": PNG.length }, PNG),
  "/typed.png": (s) => answer(s, "200 OK", { "Content-Type": "image/png; charset=binary" }, PNG),
  "/page.png": (s) => answer(s, "200 OK", { "Content-Type": "text/html" }, "<html>hi</html>"),
  "/svg.png": (s) => answer(s, "200 OK", { "Content-Type": "image/svg+xml" }, "<svg/>"),
  "/constructor.png": (s) => answer(s, "200 OK", { "Content-Type": "constructor" }, PNG),
  "/proto.png": (s) => answer(s, "200 OK", { "Content-Type": "__proto__" }, PNG),
  "/untyped.png": (s) => answer(s, "200 OK", {}, PNG),
  "/html-as-png.png": (s) => answer(s, "200 OK", { "Content-Type": "image/png" }, "<!doctype html><html></html>"),
  "/gif-as-png.png": (s) => answer(s, "200 OK", { "Content-Type": "image/png" }, gifHeader(10, 10)),
  "/huge.png": (s) => answer(s, "200 OK", { "Content-Type": "image/png" }, pngHeader(50000, 50000)),
  // A gzip bomb: 64 KB on the wire, 64 MB once inflated.
  "/gzip.png": (s) => answer(s, "200 OK", { "Content-Type": "image/png", "Content-Encoding": "gzip" }, gzipSync(Buffer.alloc(64 * 1024 * 1024))),
  "/declares-2gb.png": (s) => answer(s, "200 OK", { "Content-Type": "image/png", "Content-Length": 2 ** 31 }, PNG),
  // No Content-Length, and the body goes on: honk must stop at its cap.
  "/endless.png": (s) => {
    s.write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nConnection: close\r\n\r\n");
    s.write(PNG);
    const chunk = Buffer.alloc(64 * 1024, 1);
    const timer = setInterval(() => {
      if (s.destroyed) return clearInterval(timer);
      s.write(chunk, (err) => {
        if (!err) streamed += chunk.length;
      });
    }, 1);
    s.on("close", () => clearInterval(timer));
  },
  // Chunked, and the chunks add up to more than the cap.
  "/chunked.png": (s) => {
    s.write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n");
    const chunk = Buffer.alloc(300 * 1024, 1);
    for (let i = 0; i < 8; i++) s.write(`${chunk.length.toString(16)}\r\n`), s.write(chunk), s.write("\r\n");
    s.end("0\r\n\r\n");
  },
  // A good image in chunks, written a few bytes at a time, so every boundary splits somewhere.
  "/chunked-ok.png": (s) => {
    const half = PNG.length >> 1;
    const wire = Buffer.concat([
      Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\n\r\n"),
      Buffer.from(`${half.toString(16)};ext=1\r\n`), PNG.subarray(0, half), Buffer.from("\r\n"),
      Buffer.from(`${(PNG.length - half).toString(16)}\r\n`), PNG.subarray(half), Buffer.from("\r\n0\r\n\r\n"),
    ]);
    let at = 0;
    const timer = setInterval(() => {
      if (s.destroyed || at >= wire.length) return clearInterval(timer);
      s.write(wire.subarray(at, at + 7));
      at += 7;
    }, 1);
  },
  // 400 KB in chunks of one byte each, in one write: each chunk boundary must cost little.
  "/tiny-chunks.png": (s) => {
    const body = Buffer.concat([PNG, Buffer.alloc(400 * 1024)]);
    const parts = [Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\n\r\n")];
    for (const byte of body) parts.push(Buffer.from(`1\r\n${String.fromCharCode(byte)}\r\n`, "latin1"));
    s.end(Buffer.concat([...parts, Buffer.from("0\r\n\r\n")]));
  },
  // Content-Length promises more than comes.
  "/short.png": (s) => {
    s.end(Buffer.concat([Buffer.from(`HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: ${PNG.length + 10}\r\n\r\n`), PNG]));
  },
  "/bad-chunk.png": (s) => s.end("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nTransfer-Encoding: chunked\r\n\r\nzz\r\nhello\r\n"),
  "/not-http.png": (s) => s.end("SSH-2.0-OpenSSH_9.6\r\n\r\n"),
  // An interim answer first, as a CDN with Early Hints sends.
  "/early-hints.png": (s) => {
    s.write("HTTP/1.1 103 Early Hints\r\nLink: </style.css>; rel=preload\r\n\r\n");
    answer(s, "200 OK", { "Content-Type": "image/png", "Content-Length": PNG.length }, PNG);
  },
  // No length: the body ends with the connection, here with a TCP reset after the last byte.
  "/reset-after.png": (s) => {
    s.write(Buffer.concat([Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\n"), PNG]), () => setTimeout(() => s.resetAndDestroy(), 20));
  },
  // Headers, then nothing.
  "/stalls.png": (s) => s.write("HTTP/1.1 200 OK\r\nContent-Type: image/png\r\n\r\n"),
  // Nothing at all.
  "/silent.png": () => {},
  "/missing.png": (s) => answer(s, "404 Not \x1b]0;evil\x07Found", {}),
  "/to-cat": (s) => answer(s, "302 Found", { Location: "/cat.png" }),
  "/to-private-ip": (s) => answer(s, "302 Found", { Location: "http://10.0.0.1/cat.png" }),
  "/to-private-name": (s) => answer(s, "301 Moved", { Location: `http://private.test:${port}/cat.png` }),
  "/to-file": (s) => answer(s, "302 Found", { Location: "file:///etc/passwd" }),
  // A redirect whose body never ends: honk must hang up once it has the Location.
  "/to-cat-endless": (s) => {
    s.write("HTTP/1.1 302 Found\r\nLocation: /cat.png\r\nConnection: close\r\n\r\n");
    const chunk = Buffer.alloc(64 * 1024, 1);
    const timer = setInterval(() => {
      if (s.destroyed) return clearInterval(timer);
      s.write(chunk, (err) => {
        if (!err) streamed += chunk.length;
      });
    }, 1);
    s.on("close", () => clearInterval(timer));
  },
  "/loop": (s) => answer(s, "302 Found", { Location: "/loop" }),
  "/to-plain-http": (s) => answer(s, "302 Found", { Location: `http://img.test:${port}/cat.png` }),
};

function serve(socket: net.Socket) {
  let head = "";
  socket.on("error", () => {});
  socket.on("data", (data) => {
    if (head.includes("\r\n\r\n")) return;
    head += data.toString("latin1");
    if (!head.includes("\r\n\r\n")) return;
    const [, path = "/"] = /^GET (\S+) HTTP/.exec(head) ?? [];
    requests.push(head);
    // Only a route of the table: a path such as "/constructor" gets a 404.
    const route = Object.hasOwn(routes, path) ? routes[path] : undefined;
    if (typeof route === "function") route(socket, path);
    else answer(socket, "404 Not Found", {});
  });
}

const server = net.createServer(serve);
const tlsServer = tls.createServer({ cert: TEST_CERT, key: TEST_KEY }, serve);
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
await new Promise<void>((done) => tlsServer.listen(0, "127.0.0.1", done));
const port = (server.address() as net.AddressInfo).port;
const tlsPort = (tlsServer.address() as net.AddressInfo).port;

afterAll(() => {
  server.close();
  tlsServer.close();
});

beforeEach(() => {
  requests = [];
  streamed = 0;
});

/** A fake DNS: img.test is the test server, the others are internal. */
const DNS: Record<string, string[]> = {
  "img.test": ["127.0.0.1"],
  "other.test": ["127.0.0.1"],
  "private.test": ["10.0.0.1"],
  "metadata.test": ["169.254.169.254"],
  // Two answers, one internal: as in DNS rebinding with several records.
  "rebind.test": ["127.0.0.1", "192.168.0.10"],
  "ipv6-mapped.test": ["::ffff:127.0.0.1"],
};

/** Treats the test server's 127.0.0.1 as a public host; every other rule stays. */
const opts = (more: FetchImageOptions = {}): FetchImageOptions => ({
  resolve: async (host) => DNS[host] ?? [],
  isAllowed: (ip) => ip === "127.0.0.1" || isPublicAddress(ip),
  ca: TEST_CERT,
  ...more,
});
const url = (path: string, host = "img.test") => `http://${host}:${port}${path}`;

/**
 * Waits for real I/O, such as a request reaching the server or proxy, while fake timers hold
 * the clock still. When `image` settles first, its own error shows instead of a test timeout.
 */
async function until(done: () => boolean, image: Promise<unknown>) {
  let settled = false;
  image.then(
    () => (settled = true),
    () => (settled = true),
  );
  while (!done()) {
    if (settled) {
      await image;
      throw new Error("the image settled before the request arrived");
    }
    await new Promise((r) => setImmediate(r));
  }
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(PreviewError);
    return (err as Error).message;
  }
  throw new Error("expected a PreviewError");
}

describe("fetchImage", () => {
  test("loads a PNG and checks its real type and size", async () => {
    const image = await fetchImage(url("/cat.png"), opts());
    expect(image.header).toEqual({ format: "png", width: 4, height: 3 });
    expect(Buffer.from(image.bytes).equals(PNG)).toBe(true);
    expect((await fetchImage(url("/typed.png"), opts())).header.format).toBe("png");
  });

  test("sends no cookies, no Referer, a generic User-Agent, and asks for no compression", async () => {
    await fetchImage(url("/cat.png"), opts());
    const head = requests[0]!.toLowerCase();
    expect(head).toContain("user-agent: mozilla/5.0\r\n");
    expect(head).toContain("accept-encoding: identity");
    expect(head).not.toContain("cookie");
    expect(head).not.toContain("referer");
    expect(head).not.toContain("honk");
  });

  describe("addresses", () => {
    test("a private or loopback address in the URL is refused without a request", async () => {
      for (const host of ["127.0.0.1", "10.0.0.1", "192.168.1.1", "169.254.169.254", "[::1]", "[::ffff:127.0.0.1]", "2130706433", "0x7f.1"]) {
        const text = await failure(fetchImage(`http://${host}:${port}/cat.png`));
        expect(text, host).toContain("a private, local or reserved address");
      }
      expect(requests).toHaveLength(0);
    });

    test("a name that resolves to an internal address is refused, checked on every address it has", async () => {
      for (const host of ["private.test", "metadata.test", "rebind.test", "ipv6-mapped.test"]) {
        expect(await failure(fetchImage(url("/cat.png", host), opts())), host).toContain("private, local or reserved");
      }
      expect(requests).toHaveLength(0);
    });

    test("with the real rules, localhost is refused too", async () => {
      expect(await failure(fetchImage(`http://localhost:${port}/cat.png`))).toContain("private, local or reserved");
      expect(requests).toHaveLength(0);
    });

    test("when the first address can't be reached, the next checked address is tried", async () => {
      // Nothing listens on ::1 at this port, as on a network with broken IPv6.
      const dual = { resolve: async () => ["::1", "127.0.0.1"], isAllowed: (ip: string) => ip === "::1" || ip === "127.0.0.1" };
      expect((await fetchImage(url("/cat.png", "dual.test"), opts(dual))).header.format).toBe("png");
    });

    test("a name with no address says so", async () => {
      expect(await failure(fetchImage(url("/cat.png", "nowhere.test"), opts()))).toBe("nowhere.test has no address.");
    });
  });

  describe("redirects", () => {
    test("a redirect is followed and checked again", async () => {
      expect((await fetchImage(url("/to-cat"), opts())).url).toBe(url("/cat.png"));
    });

    test("honk hangs up on a redirect and does not read its body", async () => {
      expect((await fetchImage(url("/to-cat-endless"), opts())).header.format).toBe("png");
      const after = streamed;
      await Bun.sleep(200);
      // Nothing more could be sent once honk closed the socket.
      expect(streamed - after).toBeLessThan(2 * 1024 * 1024);
      expect(streamed).toBeLessThan(8 * 1024 * 1024);
    });

    test("a redirect to an internal address is refused before any request to it", async () => {
      expect(await failure(fetchImage(url("/to-private-ip"), opts()))).toContain("10.0.0.1, a private");
      expect(await failure(fetchImage(url("/to-private-name"), opts()))).toContain("private.test");
      // Only the first hop reached the server.
      expect(requests).toHaveLength(2);
    });

    test("a redirect to another scheme is refused", async () => {
      expect(await failure(fetchImage(url("/to-file"), opts()))).toContain("only from http and https links");
    });

    test("too many redirects stop", async () => {
      expect(await failure(fetchImage(url("/loop"), opts()))).toContain("redirects more than 3 times");
      expect(requests).toHaveLength(4);
    });
  });

  describe("https", () => {
    test("loads over https, checking the certificate against the host name", async () => {
      const image = await fetchImage(`https://img.test:${tlsPort}/cat.png`, opts());
      expect(image.header.format).toBe("png");
      // other.test reaches the same server, whose certificate is for img.test only.
      expect(await failure(fetchImage(`https://other.test:${tlsPort}/cat.png`, opts()))).toContain("could not load the image from other.test");
    });

    test("a redirect from https to plain http is refused", async () => {
      expect(await failure(fetchImage(`https://img.test:${tlsPort}/to-plain-http`, opts()))).toContain("from https to plain http");
    });
  });

  describe("size", () => {
    test("a body over the cap stops at the cap, without a Content-Length", async () => {
      const text = await failure(fetchImage(url("/endless.png"), opts({ maxBytes: 1024 * 1024 })));
      expect(text).toBe("The image is larger than 1 MB, so honk stopped loading it.");
      // The server could not send much more than the cap before honk hung up.
      await Bun.sleep(50);
      expect(streamed).toBeLessThan(8 * 1024 * 1024);
    });

    test("a chunked body over the cap stops at the cap", async () => {
      expect(await failure(fetchImage(url("/chunked.png"), opts({ maxBytes: 1024 * 1024 })))).toContain("larger than 1 MB");
    });

    test("a Content-Length over the cap is refused before the body", async () => {
      expect(await failure(fetchImage(url("/declares-2gb.png"), opts()))).toContain("larger than 10 MB");
    });

    test("an image whose header says 50000 x 50000 is refused before decoding", async () => {
      expect(await failure(fetchImage(url("/huge.png"), opts()))).toContain("50000 x 50000 pixels, which is too large");
    });

    test("a compressed answer is refused, so a gzip bomb never inflates", async () => {
      expect(await failure(fetchImage(url("/gzip.png"), opts()))).toContain("compressed (gzip)");
    });
  });

  describe("type", () => {
    test("a declared type other than PNG, JPEG, GIF or WebP is refused", async () => {
      expect(await failure(fetchImage(url("/page.png"), opts()))).toBe("The link is a file of type text/html, not a PNG, JPEG, GIF or WebP image.");
      expect(await failure(fetchImage(url("/svg.png"), opts()))).toContain("image/svg+xml");
      expect(await failure(fetchImage(url("/untyped.png"), opts()))).toContain("a file without a type");
      // Names of Object's own properties are not types either.
      expect(await failure(fetchImage(url("/constructor.png"), opts()))).toBe("The link is a file of type constructor, not a PNG, JPEG, GIF or WebP image.");
      expect(await failure(fetchImage(url("/proto.png"), opts()))).toContain("of type __proto__, not a PNG");
    });

    test("bytes that are not the declared image are refused", async () => {
      expect(await failure(fetchImage(url("/html-as-png.png"), opts()))).toContain("not a PNG, JPEG, GIF or WebP image");
      expect(await failure(fetchImage(url("/gif-as-png.png"), opts()))).toBe("The server says the file is a PNG image, but it is a GIF image.");
    });
  });

  describe("time", () => {
    test("a server that stops sending, or never answers, hits the time limit", async () => {
      for (const path of ["/stalls.png", "/silent.png"]) {
        const started = performance.now();
        expect(await failure(fetchImage(url(path), opts({ timeoutMs: 300 })))).toBe("The image did not load within 0.3 seconds.");
        // The limit counts, not the server: far under the stall, with room for a slow machine.
        expect(performance.now() - started).toBeLessThan(5000);
      }
    });

    test("closing the preview cancels the download", async () => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 50);
      expect(await failure(fetchImage(url("/silent.png"), opts({ signal: controller.signal })))).toBe("Loading the image was cancelled.");
    });

    test("without a proxy, the limit is 10 seconds", async () => {
      jest.useFakeTimers();
      try {
        const image = fetchImage(url("/silent.png"), opts());
        await until(() => requests.length === 1, image);
        jest.advanceTimersByTime(10_000);
        expect(await failure(image)).toBe("The image did not load within 10 seconds.");
      } finally {
        jest.useRealTimers();
      }
    });
  });

  test("an error status shows only its number, never the server's text", async () => {
    const text = await failure(fetchImage(url("/missing.png"), opts()));
    expect(text).toBe("img.test answered with HTTP status 404.");
  });

  test("only http and https links, with no user name", async () => {
    expect(await failure(fetchImage("file:///etc/passwd"))).toContain("only from http and https links");
    expect(await failure(fetchImage("javascript:alert(1)"))).toContain("only from http and https links");
    expect(await failure(fetchImage(`http://user:pw@img.test:${port}/cat.png`, opts()))).toContain("user name or password");
    expect(await failure(fetchImage("not a link"))).toContain("is not a link");
    expect(requests).toHaveLength(0);
  });

  describe("HTTP", () => {
    test("a chunked image that arrives a few bytes at a time loads whole", async () => {
      const image = await fetchImage(url("/chunked-ok.png"), opts());
      expect(Buffer.from(image.bytes).equals(PNG)).toBe(true);
    });

    test("a body in chunks of one byte loads in time, without copying the rest of each read at every chunk", async () => {
      const started = performance.now();
      expect((await fetchImage(url("/tiny-chunks.png"), opts())).bytes.length).toBe(PNG.length + 400 * 1024);
      // About 0.3 s on a laptop and 1.6 s on a busy CI runner; the copying bug took 38 s.
      expect(performance.now() - started).toBeLessThan(8000);
    });

    test("an interim 1xx answer, such as 103 Early Hints, is skipped", async () => {
      expect((await fetchImage(url("/early-hints.png"), opts())).header.format).toBe("png");
    });

    test("a body with no length that ends in a reset keeps the bytes that came", async () => {
      expect(Buffer.from((await fetchImage(url("/reset-after.png"), opts())).bytes).equals(PNG)).toBe(true);
    });

    test("an answer shorter than its Content-Length, broken chunks, or no HTTP at all are refused", async () => {
      expect(await failure(fetchImage(url("/short.png"), opts()))).toBe("img.test stopped sending the image before its end.");
      expect(await failure(fetchImage(url("/bad-chunk.png"), opts()))).toBe("img.test sent the image in broken chunks.");
      expect(await failure(fetchImage(url("/not-http.png"), opts()))).toBe("img.test did not answer with HTTP.");
    });
  });

  describe("through a proxy", () => {
    /** A fake proxy whose own DNS knows img.test, and the server's proxy URL for it. */
    async function withProxy(scheme: "socks5" | "socks5h", run: (proxy: Awaited<ReturnType<typeof fakeSocks5>>, more: FetchImageOptions) => Promise<void>) {
      const proxy = await fakeSocks5({ hosts: { "img.test": "127.0.0.1" } });
      try {
        await run(proxy, { proxy: socksProxy(`${scheme}://127.0.0.1:${proxy.port}`, "tor") });
      } finally {
        proxy.stop();
      }
    }
    /** A resolver that fails the test: through socks5h, honk must never look a name up itself. */
    const noDns = async (host: string): Promise<string[]> => {
      throw new Error(`honk looked up ${host} itself`);
    };

    test("with socks5h, the proxy gets the host name, and honk looks nothing up", async () => {
      await withProxy("socks5h", async (proxy, more) => {
        const image = await fetchImage(url("/cat.png"), opts({ ...more, resolve: noDns }));
        expect(image.header.format).toBe("png");
        expect(proxy.requests.map((r) => [r.kind, r.host, r.port])).toEqual([["name", "img.test", port]]);
        expect(requests[0]).toContain("Host: img.test:");
      });
    });

    test("through an http:// proxy, the proxy gets the host name in CONNECT, and honk looks nothing up", async () => {
      const proxy = await fakeHttpProxy({ hosts: { "img.test": "127.0.0.1" } });
      try {
        const more = { proxy: socksProxy(`http://127.0.0.1:${proxy.port}`, "corp") };
        const image = await fetchImage(url("/cat.png"), opts({ ...more, resolve: noDns }));
        expect(image.header.format).toBe("png");
        expect(proxy.requests.map((r) => r.line)).toEqual([`CONNECT img.test:${port} HTTP/1.1`]);
        await expect(fetchImage("http://10.0.0.1/cat.png", opts({ ...more, resolve: noDns }))).rejects.toThrow(PreviewError);
        expect(proxy.requests).toHaveLength(1);
      } finally {
        proxy.stop();
      }
    });

    test("with socks5, honk resolves and checks the name, and the proxy gets only the checked address", async () => {
      await withProxy("socks5", async (proxy, more) => {
        expect((await fetchImage(url("/cat.png"), opts(more))).header.format).toBe("png");
        expect(proxy.requests.map((r) => [r.kind, r.host])).toEqual([["ip", "127.0.0.1"]]);
        expect(await failure(fetchImage(url("/cat.png", "private.test"), opts(more)))).toContain("private.test: it is at 10.0.0.1");
        expect(proxy.requests).toHaveLength(1);
      });
    });

    test("with socks5h, an internal address in the URL and a local name are refused before the proxy hears of them", async () => {
      await withProxy("socks5h", async (proxy, more) => {
        for (const host of ["10.0.0.1", "[::1]", "169.254.169.254"]) {
          expect(await failure(fetchImage(`http://${host}/cat.png`, { ...more, resolve: noDns })), host).toContain("private, local or reserved");
        }
        for (const host of ["localhost", "a.localhost", "router", "printer.local", "nas.home.arpa", "db.internal", "box.lan", "LOCALHOST."]) {
          expect(await failure(fetchImage(`http://${host}/cat.png`, { ...more, resolve: noDns })), host).toEndWith(", a local name.");
        }
        expect(proxy.requests).toHaveLength(0);
        expect(proxy.greetings).toHaveLength(0);
      });
    });

    test("an onion image link is never looked up with your DNS: only a socks5h proxy gets its name", async () => {
      const onion = "http://abcdefgh.onion/cat.png";
      const refusal = "honk loads an image from an onion such as abcdefgh.onion only through a socks5h:// proxy.";
      expect(await failure(fetchImage(onion, { resolve: noDns }))).toBe(refusal);
      await withProxy("socks5", async (proxy, more) => {
        expect(await failure(fetchImage(onion, { ...more, resolve: noDns }))).toBe(refusal);
        expect(proxy.greetings).toHaveLength(0);
      });
      await withProxy("socks5h", async (proxy, more) => {
        // The fake proxy can't reach it; what matters is who got the name.
        await failure(fetchImage(onion, { ...more, resolve: noDns, timeoutMs: 1000 }));
        expect(proxy.requests.map((r) => [r.kind, r.host])).toEqual([["name", "abcdefgh.onion"]]);
      });
    });

    test("https goes through the proxy too, and the certificate is still checked against the host name", async () => {
      const proxy = await fakeSocks5({ hosts: { "img.test": "127.0.0.1", "other.test": "127.0.0.1" } });
      try {
        const more = { proxy: socksProxy(`socks5h://127.0.0.1:${proxy.port}`, "tor"), resolve: noDns };
        expect((await fetchImage(`https://img.test:${tlsPort}/cat.png`, opts(more))).header.format).toBe("png");
        expect(await failure(fetchImage(`https://other.test:${tlsPort}/cat.png`, opts(more)))).toContain("could not load the image from other.test");
        expect(proxy.requests.map((r) => r.host)).toEqual(["img.test", "other.test"]);
      } finally {
        proxy.stop();
      }
    });

    test("a proxy that is not running says so, and honk does not go around it", async () => {
      const gone = await fakeSocks5();
      gone.stop();
      const deadPort = gone.port;
      const more = { proxy: socksProxy(`socks5h://127.0.0.1:${deadPort}`, "tor"), resolve: noDns };
      expect(await failure(fetchImage(url("/cat.png"), opts(more)))).toBe(
        `honk could not load the image from img.test through the proxy: nothing listens on the proxy 127.0.0.1:${deadPort}. Check that Tor, ssh -D or your other proxy is running`,
      );
      expect(requests).toHaveLength(0);
    });

    test("a proxy that refuses honk's made-up user name is asked again with no login, as the IRC link does", async () => {
      const proxy = await fakeSocks5({ hosts: { "img.test": "127.0.0.1" }, auth: { user: "alice", password: "pw", orNone: true } });
      try {
        const more = { proxy: socksProxy(`socks5h://127.0.0.1:${proxy.port}`, "tor"), resolve: noDns };
        expect((await fetchImage(url("/cat.png"), opts(more))).header.format).toBe("png");
        expect(proxy.greetings).toEqual([[0, 2], [0]]);
      } finally {
        proxy.stop();
      }
    });

    describe("an https:// proxy (#541)", () => {
      /** A fake https proxy with a certificate for 127.0.0.1, trusted as NODE_EXTRA_CA_CERTS would make it when `trusted`. */
      async function withHttpsProxy(trusted: boolean, run: (proxy: Awaited<ReturnType<typeof fakeHttpProxy>>, more: FetchImageOptions) => Promise<void>) {
        if (trusted) trustForTest(TEST_PROXY_CERT);
        const proxy = await fakeHttpProxy({ hosts: { "img.test": "127.0.0.1" }, tls: { cert: TEST_PROXY_CERT, key: TEST_PROXY_KEY } });
        try {
          await run(proxy, { proxy: socksProxy(`https://127.0.0.1:${proxy.port}`, "corp"), resolve: noDns });
        } finally {
          proxy.stop();
        }
      }

      test("a preview loads through a proxy the system trusts, http and https links", async () => {
        await withHttpsProxy(true, async (proxy, more) => {
          expect((await fetchImage(url("/cat.png"), opts(more))).header.format).toBe("png");
          expect((await fetchImage(`https://img.test:${tlsPort}/cat.png`, opts(more))).header.format).toBe("png");
          expect(proxy.requests.map((r) => r.line)).toEqual([`CONNECT img.test:${port} HTTP/1.1`, `CONNECT img.test:${tlsPort} HTTP/1.1`]);
        });
      });

      test("a proxy certificate the system does not trust fails the preview at once", async () => {
        await withHttpsProxy(false, async (proxy, more) => {
          expect(await failure(fetchImage(url("/cat.png"), opts(more)))).toBe("The image did not load: the proxy's certificate was rejected.");
          expect(proxy.connections()).toBe(1);
          expect(requests).toHaveLength(0);
        });
      });
    });

    describe("time", () => {
      /**
       * Starts a preview of /cat.png through a fake socks5h proxy that waits `answerAfterMs`
       * before it answers a CONNECT, and runs `check` once the CONNECT has arrived. Fake timers
       * run the clock of both honk and the proxy.
       */
      async function throughSlowProxy(answerAfterMs: number, more: FetchImageOptions, check: (image: Promise<FetchedImage>) => Promise<void>) {
        jest.useFakeTimers();
        const proxy = await fakeSocks5({ hosts: { "img.test": "127.0.0.1" }, answerAfterMs });
        try {
          const image = fetchImage(url("/cat.png"), opts({ proxy: socksProxy(`socks5h://127.0.0.1:${proxy.port}`, "tor"), resolve: noDns, ...more }));
          await until(() => proxy.requests.length === 1, image);
          await check(image);
        } finally {
          proxy.stop();
          jest.useRealTimers();
        }
      }

      test("a proxy that answers after 11 seconds still loads the image: the limit through a proxy is 30 seconds", async () => {
        await throughSlowProxy(11_000, {}, async (image) => {
          jest.advanceTimersByTime(11_000);
          expect((await image).header).toEqual({ format: "png", width: 4, height: 3 });
        });
      });

      test("a proxy that never answers stops the preview after 30 seconds, and the message says 30", async () => {
        await throughSlowProxy(60_000, {}, async (image) => {
          jest.advanceTimersByTime(29_999);
          const early = await Promise.race([image.then(() => "settled", () => "settled"), new Promise((r) => setImmediate(() => r("waiting")))]);
          expect(early).toBe("waiting");
          jest.advanceTimersByTime(1);
          expect(await failure(image)).toBe("The image did not load within 30 seconds.");
        });
      });

      test("a timeoutMs you pass still wins through a proxy", async () => {
        await throughSlowProxy(60_000, { timeoutMs: 5_000 }, async (image) => {
          jest.advanceTimersByTime(5_000);
          expect(await failure(image)).toBe("The image did not load within 5 seconds.");
        });
      });

      test("closing a preview that waits for the proxy cancels it at once", async () => {
        const controller = new AbortController();
        await throughSlowProxy(60_000, { signal: controller.signal }, async (image) => {
          controller.abort();
          expect(await failure(image)).toBe("Loading the image was cancelled.");
        });
      });
    });
  });
});
