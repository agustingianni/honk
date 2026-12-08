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

A **Device** is a browser or a phone app that logged in. It logs in with a
one-time pairing code, never with a password at first. This ADR covers
browsers; the phone apps get tokens instead of a cookie (ADR 0011).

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

### Pairing the installed web app

On iOS, a web app added to the Home Screen shares no cookies with Safari.
WebKit made it so on purpose (WebKit bug 181849), and no source says that iOS
copies cookies when the app is added. So a phone that pairs in Safari and then
installs the app is not logged in inside the app.

- The pair page also takes a code typed by hand. When
  `matchMedia('(display-mode: standalone)')` matches, the web UI shows "Pair
  this app" with a field for a code such as `4821-7730`.
- On iOS Safari, the pair page says to add the app to the Home Screen first
  and pair inside it.
- The cookie has a `Max-Age` of 90 days. iOS 17 had a bug that dropped
  session cookies in Home Screen apps (WebKit bug 272325).

## What a Device may run

A web Device runs the chat and Buffer commands: `/join`, `/part`, `/msg`,
`/me`, `/topic`, `/whois`, `/close`, `/connect` to a public address, and so
on. It cannot run `/save`, `/raw`, `/dcc`, `/reload`, or `/connect` to a
private address, unless a config key allows it. A stolen session could
otherwise write the config with its passwords, or use the Core to reach the
home network.

## Later, each off by default with one key

- **Passkeys**, so a phone can log in again without a terminal. They need the
  domain of `publicUrl`. They are an extra way to log in again, never the
  first login: a passkey needs a Device that exists, and they are reported
  to fail in Home Screen apps on iOS 18.6.
- **Web Push**, so a phone is notified while its tab is closed. It needs a
  service worker and VAPID keys. The messages travel, encrypted, through
  Apple's or Google's push servers. On an iPhone it works only after "Add to
  Home Screen". What a push holds, and when it is sent, is in ADR 0011. Push
  to the web uses the Declarative Web Push format (Safari 18.4 and later):
  the notification is in the JSON, with `"web_push": 8030` and `app_badge`,
  so Safari shows it even when the service worker fails. Other browsers
  still use the service worker.
- **A password**, only if users ask for one. `Bun.password` (argon2id), with
  rate limits.

## The web UI itself

Phone first: one column with the chat, the Buffer list as a drawer from the
left, and the nick list from the right. On a wide screen it shows the TUI's
three panes. It is React DOM with plain CSS. honk's themes become CSS
variables. Bun bundles it into the honk binary. It reuses the pure helpers in
`src/ui/` (fuzzy matching, completion, folded runs). It parses no mIRC
formatting: Lines arrive as spans (ADR 0008).

### Installing it

The web UI can be added to a phone's Home Screen and opens like an app. None
of this costs anything until `web` is set, so it needs no config key of its
own.

- The Core serves a manifest with `"display": "standalone"` and icons at 192
  and 512 pixels.
- A service worker caches only the app shell: HTML, JS, CSS and icons. It
  never stores a Line. Lines live in memory and come from the Core again at
  each attach, so a lost phone holds no messages, and logging out leaves
  nothing behind. With no network, the app says "not connected".
- `index.html` always comes from the network first, and the JS and CSS file
  names carry a hash of their content (`app-3f9a1c.js`). Otherwise a cached
  old bundle could load against a new Core after an upgrade.
- `navigator.setAppBadge(n)` shows the unread count on the icon where the
  browser supports it: iOS 16.4 and later for Home Screen apps, and desktop
  Chrome. Android Chrome has no badge; there, the notification dot does that
  job.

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
- **Pair in Safari, then install.** The installed app on iOS would not have
  the cookie.
- **Cache Lines in the service worker for offline reading.** Faster on a bad
  network, but the phone would keep DMs on disk.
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
