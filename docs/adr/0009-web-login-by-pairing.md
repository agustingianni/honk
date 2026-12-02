# The web UI is off by default, and a Device logs in by pairing

The Core (ADR 0008) can serve a web UI, mostly so people can read and write
from a phone. It is off unless the config has a `web` key:

```json
"web": { "listen": "127.0.0.1:8697", "publicUrl": "https://irc.example.com" }
```

The same settings can come from the environment: `HONK_WEB_LISTEN`,
`HONK_PUBLIC_URL`, `HONK_TRUSTED_PROXIES`, `HONK_WEB_ALLOW_REMOTE`.

## Listening

- `listen` is a loopback address by default. Any other address needs
  `"allowRemote": true` (or `HONK_WEB_ALLOW_REMOTE=1`). A container needs it,
  because Docker forwards a published port to the container's own address,
  not to its 127.0.0.1. The official image sets it, and the docs publish the
  port on the host's loopback only:

  ```
  docker run -p 127.0.0.1:8697:8697 -v honk:/data honk
  ```

- honk does no TLS itself. HTTPS comes from a reverse proxy with automatic
  certificates, such as Caddy, or from Cloudflare Tunnel. The docs show both,
  and say that Cloudflare can read the traffic, DMs included.
- `trustedProxies` takes CIDR ranges, such as `172.20.0.0/16`. honk reads
  `X-Forwarded-For` only from those addresses. A TCP peer on loopback is not
  trusted by itself: behind Caddy, every request comes from 127.0.0.1.

## Logging in

A **Device** is a browser that logged in. It logs in with a one-time pairing
code, never with a password at first:

```
$ honk pair
Open https://irc.example.com/pair#4821-7730 on your phone, or scan:
[QR code]
The code works once, for 5 minutes.
```

- Pairing starts from `honk pair`, or from the Omnibox action "Pair a device",
  which shows the QR code in the chat pane.
- While no Device is paired, `honk serve` prints a pairing link to its log at
  start, so `docker logs honk` is enough. A platform with no terminal can
  supply the code through `HONK_PAIR_CODE` or a secret file.
- The code is in the URL fragment, so it never reaches a proxy's logs. Wrong
  codes are rate limited per address.
- Each new pairing adds a line to `*status`: "pixel paired from 203.0.113.7".
- A paired Device gets a session cookie:
  `__Host-honk_session=<32 random bytes>; Secure; HttpOnly; SameSite=Strict; Path=/`.
  The Core stores only a hash of it, on disk, so a Core restart does not log
  out every phone.
- A session lasts 90 days from its last use. `honk devices` lists the
  Devices, and `honk devices revoke 2` logs one out.
- Every WebSocket upgrade checks the Host header, the Origin against
  `publicUrl`, and the cookie, before `server.upgrade()`. Browsers apply no
  CORS to WebSockets, so without the Origin check any web page could connect
  with your cookie.

## What a Device may run

A web Device runs the chat and Buffer commands: `/join`, `/part`, `/msg`,
`/me`, `/topic`, `/whois`, `/close`, `/connect` to a public address, and so
on. It cannot run `/save`, `/raw`, `/dcc`, `/reload`, or `/connect` to a
private address, unless a config key allows it. A stolen session could
otherwise write the config with its passwords, or use the Core to reach the
home network.

## Later, each off by default with one key

- **Passkeys**, so a phone can log in again without a terminal. They need the
  domain of `publicUrl`.
- **Web Push**, so a phone is notified while its tab is closed. It needs a
  service worker and VAPID keys. The messages travel, encrypted, through
  Apple's or Google's push servers. On an iPhone it works only after "Add to
  Home Screen".
- **A password**, only if users ask for one. `Bun.password` (argon2id), with
  rate limits.

## The web UI itself

Phone first: one column with the chat, the Buffer list as a drawer from the
left, and the nick list from the right. On a wide screen it shows the TUI's
three panes. It is React DOM with plain CSS. honk's themes become CSS
variables. Bun bundles it into the honk binary. It reuses the pure helpers in
`src/ui/` (fuzzy matching, completion, folded runs, the parser half of
`format.tsx`).

## Why

- A pairing code works once and expires, so there is no password to guess or
  reuse. It proves the person had a terminal on the Core, or its log.
- A cookie that scripts cannot read survives an XSS bug better than a token in
  `localStorage`. A chat client shows text from strangers all day.
- Off by default follows ADR 0007: a listener on the network has a cost.

## Considered options

- **Tailscale, trusting its identity headers.** Rejected by the owner.
- **An identity-aware proxy (Cloudflare Access, oauth2-proxy).** Fine as an
  extra layer in front of honk, but honk keeps its own login.
- **A token in the URL (`?token=`).** It ends up in proxy logs, browser
  history and screenshots.
- **HTTP Basic auth.** The browser sends the password on every request, and
  there is no clean logout.
- **TLS inside honk with ACME.** Bun's `server.reload()` cannot change TLS
  settings, so a renewed certificate needs a restart, and the ACME libraries
  do not describe running on Bun.

## Consequences

- The threat model gains the web listener, pairing,
  sessions and the command policy.
- A hosted honk later runs one Core per user, behind a small router. The Core
  stays single-user. Cheap now: `GET /healthz`, a clean exit on SIGTERM, an
  outgoing `bindAddress` per server, and no path outside `HONK_HOME`.
  See `docs/research/deploy-and-hosting.md`.
