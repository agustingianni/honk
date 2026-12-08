# The iOS and Android apps are native thin Clients, and push goes through one relay

honk gets an iOS app in Swift and an Android app in Kotlin. Each is a Client
of the Core (ADR 0008): it speaks the same JSON protocol over a WebSocket, and
it runs no TypeScript and holds no IRC connection. The Core sends push as
standard Web Push. A small relay that the honk project runs passes it on to
Apple and Google for the native apps.

```
desk:   honk (TUI)  --unix socket-->  Core  --IRC-->  libera, oftc, ...
phone:  honk app    --WebSocket---->  Core
locked phone:       Core --Web Push--> relay --APNs/FCM--> phone
```

## Order

1. The Core and the protocol (ADR 0008), with the TUI and the web UI.
2. The installable web app, with Web Push (ADR 0009).
3. The native apps.

The installed web app may be enough for many users. The native apps start
after it works.

## The apps

- Two separate codebases, SwiftUI and Jetpack Compose, with no shared code.
  The protocol types are generated (ADR 0008), so the shared part left is
  small: reconnecting, resuming from `seq`, and applying changes. Kotlin
  Multiplatform can come back if that part grows.
- They live in this repo, as `apps/ios` and `apps/android`. One pull request
  can then change the protocol, the generated types and both apps. The iOS
  build runs on a macOS runner only when `apps/ios` changes. release-please
  gets one package entry per app.
- An app attaches to one Core. One Core already holds many Networks.
- An app keeps no Line on disk, as the web app (ADR 0009). With no network it
  says "not connected". A disk cache for faster starts can come later.
- Formatted text arrives as spans, so the apps parse no mIRC codes.

## Logging in

An app pairs as a browser does: it scans the QR code of `honk pair`, or takes
the typed code. It then gets two tokens instead of a cookie:

```json
{"access":"<32 random bytes>","accessExpires":1765200000000,"refresh":"<32 random bytes>"}
```

- The access token lasts 30 minutes. The app sends it in the `Authorization:
  Bearer` header of the WebSocket upgrade. `URLSessionWebSocketTask` and
  OkHttp both take a request with headers.
- The refresh token lives in the Keychain or the Android Keystore. Each
  refresh returns a new pair, and the old refresh token stops working.
- If an old refresh token is used again, someone copied it. The Core revokes
  that Device and says so in `*status`.
- The Core stores only hashes. `honk devices` lists the app as a Device, and
  `honk devices revoke` logs it out, as for a browser.
- An app is a Device, so it runs only the commands of ADR 0009.

Later, in its own ADR: bind the tokens to a key that cannot leave the phone
(the Secure Enclave, or the Android Keystore), so that the app signs a
challenge from the Core on each upgrade, as DPoP (RFC 9449) does.

## Push

### What the Core sends

The Core speaks one push protocol: Web Push, RFC 8030, encrypted to a key
only the phone has (RFC 8291) and signed with the Core's VAPID key (RFC
8292). Browsers receive it directly. Android phones with UnifiedPush and
without Google also receive it directly, because UnifiedPush accepts Web
Push.

- Push is off by default (ADR 0007, ADR 0009).
- A push goes out exactly when a Client would notify today: Mentions, DMs,
  and the user's notification rules. The presence rule of ADR 0008 holds:
  if a present Client shows that Buffer, no Device gets a push.
- A push carries the sender, the Buffer and the text, for example
  `erin in #rust: are you there?`, and the server and Buffer that a tap
  opens. Only the phone can decrypt it.
- `"pushPreview": false` makes every push say only "New message".
- Opening an app removes its notifications for every Buffer that has been
  read. A notification is not removed from a phone while the app stays
  closed: that would need background pushes, and iOS throttles them.

### The relay

APNs and FCM only take a push signed with the key of the app it goes to. A
self-hosted Core cannot have that key, so the honk project runs a relay, under
plumarius, as Mastodon (`webpush-apn-relay`) and goguma (`pushgarden`) do.

- The app asks the relay for a Web Push endpoint for its APNs or FCM device
  token, and gives that endpoint to its Core.
- The relay stores each endpoint with the Core's VAPID public key, and
  refuses a push signed with any other key. Otherwise anyone who learned an
  endpoint could push to that phone.
- It allows 60 pushes a minute per endpoint.
- It sees the device token, the Core's IP address, and the time and size of
  each push. It cannot read the text.
- To iOS it sends an alert push with `mutable-content: 1` and the text "New
  message". A Notification Service Extension reads the key from a Keychain
  shared through an App Group, decrypts the payload, and shows the real
  text. If that fails, "New message" stays. It never uses background pushes,
  which iOS throttles.
- To Android with Google it sends a high-priority FCM data message, and the
  app decrypts it.
- The Android app keeps no connection open in the background. It relies on
  push, like the iOS app.

## Store review

Apple's and Google's reviewers must be able to log in and use the app. The
project runs `honk --demo` as a public Core, for example at
`demo.plumarius.dev`. The reviewers get a pairing code that works more than
once and only for that demo Core.

## Why

- iOS suspends an app soon after it goes to the background, so a phone
  cannot keep IRC connections. The Core keeps them, as ADR 0008 planned.
- A thin Client is the smallest native app, and the protocol is already
  tested every day by the TUI and the web UI.
- One push protocol in the Core means the web app, UnifiedPush, and the
  relay all take the same push. The relay is the only extra service.
- Short access tokens and refresh tokens that change on each use are what
  Home Assistant and Matrix use. A copied refresh token gets noticed.

## Considered options

- **Run the TypeScript core inside the app** (JavaScriptCore on iOS, QuickJS
  or Hermes on Android). The core uses Bun APIs that would each need a shim,
  and iOS would still drop the connections in the background.
- **React Native or Expo.** It keeps TypeScript, but the apps would not be
  Swift and Kotlin.
- **Kotlin Multiplatform.** It shares the client logic, but adds a build
  system for a small amount of shared code.
- **A push that carries only an ID, as Matrix's `event_id_only` and ntfy do.**
  The app then fetches the message, which fails when the Core cannot be
  reached. The payload is already encrypted end to end.
- **Background pushes on iOS.** iOS throttles them; pushgarden uses them.
- **goguma's pushgarden service.** APNs takes only pushes signed for the app
  they go to, so honk needs its own relay. The design is the same.
- **A connection kept open by a foreground service on Android, as Quassel
  does.** It costs battery and shows a permanent notification.
- **A static token that never expires.** A copied token would work until
  someone revoked it by hand.

## Consequences

- ADR 0008 gains feature lists, TypeBox as the one source of the protocol,
  and spans. ADR 0009 gains the installable web app and pairing by typed
  code.
- The project runs two services: the relay and the demo Core. The threat
  model gains both, and the token refresh.
- Login for a hosted honk, where the user has no terminal on the Core, gets
  its own ADR. The tokens above work however the user logged in.
- Research: the reports behind this ADR were made on 2026-12-08 from the
  WebKit blog and bug tracker, the Telegram, Matrix, IRCv3 and LSP specs,
  the quicktype issues, and the source of The Lounge, Quassel, IRCCloud,
  goguma, soju, pushgarden, Mastodon's relay and Nextcloud.
