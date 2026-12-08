---
title: Image previews
description: See the image behind a link, only when you ask for it.
---

Under a message with an image link, honk shows one dim line. Nothing is
downloaded yet:

```
12:04 olaf | look at this https://i.example.com/cat.png
           | [image] cat.png  (click to view)
```

A click on that line, or `/preview <url>`, downloads the image and shows it in
a box over the chat. The caption names the host that sent the image, and the
link's host too when a redirect led elsewhere: `from evil.example via
trusted.example`. Any key or click closes the box. A link counts as an image
when its path ends in `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`.

`/preview` alone picks the newest image link in the buffer. It has no key, but
you can give it one, such as `"keys": {"preview": ["alt+p"]}` (see
[Keys](/honk/docs/using/keys/#change-the-keys)). Anyone
can post the newest link, so the box first shows its name and host, such as
`Load photo.webp from github.com?`, and loads it only when you press Enter. Any
other key closes the box without a request.

Loading an image tells its host your IP address and when you looked, so honk
loads one only when you ask. To turn previews off, with no placeholder line and
no request at all, add this to the top level of the config file:

```json
{ "images": { "preview": "off" }, "servers": [] }
```

With a `proxy` set (see [Proxy and Tor](/honk/docs/guides/proxy-and-tor/)), a preview loads
through the proxy of the server whose buffer is on screen, so the image host
sees the proxy's address, not yours. Through Tor, previews use a circuit of
their own, apart from the IRC connection's, so the image host can't match your
click to it. With `socks5h://`, `http://` or `https://`, the proxy looks up the image host's name, and
honk can't check where that name points: it still refuses an address in the
link and local names such as `localhost` or `router.lan`, but the rest is up to
the proxy. Tor refuses private addresses by itself; an `ssh -D` proxy reaches
the network of the machine it runs on. If an `https://` proxy's certificate is
rejected, the preview says "The image did not load: the proxy's certificate was
rejected." For a `.onion` server, previews are
always off, and the placeholder line says so: you did not choose to load
anything from the open web.

Behind a bouncer, honk sees only the bouncer's host, not the server it
connects on to, which may be an onion. To turn previews off on one server
only, give that server its own `"images"`:

```json
{
  "servers": [
    { "id": "libera", "host": "irc.libera.chat", "nick": "goose" },
    { "id": "hidden", "host": "bnc.home.example", "nick": "goose", "images": { "preview": "off" } }
  ]
}
```

Previews work on libera. On hidden, the placeholder lines say previews are off
for this server, and `/preview` makes no request. A server can only
turn previews off: its `"click"` changes nothing when the top level says
`"off"`, and a `.onion` server stays off. `/reload` applies a changed server
value without a new connection. `"protocol"` is top-level only, since it
depends on the terminal, not on the server.

`"protocol"` picks how the image is drawn: `"auto"` (the default) uses Kitty
graphics or Sixel when the terminal has them, and Unicode half blocks
otherwise. `"blocks"` always draws half blocks and never sends a graphics
sequence to the terminal, for a terminal whose graphics code you do not trust.
Inside tmux, `"auto"` uses Kitty graphics or Sixel only when tmux has
`allow-passthrough` on and honk knows the outer terminal; otherwise it draws
half blocks. `"kitty"` and `"sixel"` force that protocol, also inside tmux,
where they need `allow-passthrough` to reach the terminal. `"sixel"` still
falls back to half blocks when the terminal does not report its size in
pixels, which is common inside tmux.

A link comes from anyone in the channel, so honk checks every download:

- Only http and https, and never to a private, loopback or link-local address
  such as `192.168.1.1`, `127.0.0.1` or `169.254.169.254`. honk checks the
  address it connects to, after DNS, and again after each redirect. On an
  IPv6-only network with NAT64, an address such as `64:ff9b::8.8.8.8` is checked
  by the IPv4 address in it.
- At most 3 redirects, 10 MB and 10 seconds, or 30 seconds through a proxy. A redirect from https to http is
  refused.
- Only PNG, JPEG, GIF and WebP, by the type the server declares and by the
  file's first bytes. A compressed answer (gzip) is refused.
- At most 8000 pixels on a side and 16 million pixels in all, read from the
  file's header before anything decodes it.
- No cookies, no Referer, and a generic User-Agent.
