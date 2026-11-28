# The connection session: research for honk's own IRC layer

Research notes, 2026-11-28. Topic: the connection session and its
lifecycle (connect, register, stay alive, reconnect, stop). These notes are
for the design of honk's own protocol module, which will replace
irc-client-ts.

How the evidence was collected:

- Paths in `vendor/clients/...` and `vendor/servers/...` are written
  relative to those folders, as `halloy/data/src/client.rs:1807`.
- Four read-only agents surveyed the code. I re-read the claims that the
  design depends on myself. Those claims are marked "(checked)":
  halloy's ACK handling, irc-go's CAP END comment, gamja's early CAP END,
  irc-framework's aKill heuristic, soju's 903 with no 900, soju's 001 nick,
  soju's `CAP DEL sasl`, ergo's split ACK, ergo's 904 for an unknown
  mechanism, InspIRCd's nick overrule, InspIRCd's ISUPPORT escapes,
  InspIRCd's K-line text, and soju sending no keepalive PING.
- I did not re-read the other citations, but each one came from a reading
  of the cited line.
- UNVERIFIED marks a claim that nobody could confirm in the code.
- THEORETICAL marks a case that is real in the specs but rare in practice.
  These cases must not make the design more complex.
- The prototypes are in `vendor/experiments/session/`. Run them with
  `bun run.ts`, `bun run-supervisor.ts` and `bun scram.ts`.

## Contents

1. Comparison tables
2. Spec requirements that matter in practice
3. Pitfalls seen in real code
4. Recommended design for honk, and experiment results
5. Claims to check live
6. Open questions

---

## 1. Comparison tables

Short names: H = halloy, S = senpai, G = irc-go (ircevent), gj = gamja,
gg = goguma, IF = irc-framework, TL = thelounge (runs on irc-framework),
W = weechat, I = irssi, X = hexchat, gi = girc.

### 1.1 Transport: TLS, SNI, client certificate, STS, proxy

| Client | SNI when the host is an IP | Client cert | STS | Proxy |
|---|---|---|---|---|
| H | rustls `ServerName::try_from` (`halloy/irc/src/connection/tls.rs:69`); rustls sends no SNI for an IP (library behavior, UNVERIFIED) | yes, from the SASL EXTERNAL config (`tls.rs:50-67`) | no | HTTP, SOCKS5, Tor (`connection/proxy.rs:13-72`) |
| S | Go stdlib leaves out SNI for IPs (UNVERIFIED); ServerName = host (`senpai/app.go:549-560`) | no | no | ALL_PROXY env (`app.go:537-547`) |
| G | ServerName set only when verification is on (`irc-go/ircevent/irc.go:819-826`) | caller's TLSConfig | no | DialContext hook |
| gj | browser WebSocket | browser only (UNVERIFIED) | no | no |
| gg | dart:io default | no | no | no |
| IF | SNI only when the host is not an IP (`irc-framework/src/transports/net.js:80-83`) | `client_certificate` (`net.js:119-143`) | no | SOCKS5 (`net.js:96-111`) |
| TL | as IF | generated per user (`thelounge/server/plugins/clientCertificate.ts:83-103`) | yes, stored in `sts-policies.json` (`plugins/sts.ts`) | SOCKS |
| W | SNI skipped for an IP (`weechat/src/core/core-network.c:1876-1882`) | `tls_cert` (`irc-server.c:5524-5610`) | no | http, socks4, socks5 |
| I | SNI always, even for an IP (`irssi/src/core/network-openssl.c:569-571`) | `tls_cert`/`tls_pkey` | no (STARTTLS only) | raw CONNECT string |
| X | SNI always (`hexchat/src/common/server.c:521-522`) | `certs/<network>.pem` (`server.c:1592-1605`) | no | SOCKS4/5, HTTP |
| gi | ServerName only in its own default config (`girc/conn.go:183-190`) | caller's TLSConfig | yes, in memory only (`state.go:52-54`, `cap.go:212-287`) | Dialer hook |

Takeaway: only TL and girc do STS, and only TL stores it on disk. Leaving
out SNI for an IP is what W and IF do, and RFC 6066 requires it (section
2.2 below). honk crashes on an IP today (finding L6 in
`docs/research/irc-specs.md`).

### 1.2 Registration order and CAP END timing

| Client | First lines | When CAP END goes out |
|---|---|---|
| H | `CAP LS 302`, PASS, NICK, USER (`halloy/data/src/client.rs:337-353`) | on the **first** ACK, even when the REQ was split (`client.rs:1807-1819`, checked) |
| S | `CAP LS 302`, early `CAP REQ`, NICK, USER, then AUTHENTICATE and CAP END at once (`senpai/irc/session.go:216-238`) | before any ACK |
| G | PASS, `CAP LS 302`, blind `CAP REQ` per cap, NICK, USER (`irc-go/ircevent/irc.go:1092-1114`) | after every ACK/NAK and after the SASL result. Comment: "CAP END will terminate an in-progress SASL session" on ircd+services (`irc.go:1146-1152`, checked) |
| gj | `CAP LS 302`, PASS, NICK, USER (`gamja/lib/client.js:309-317`) | right after the last LS line, in the same burst as AUTHENTICATE (`client.js:719-742`, checked) |
| gg | everything in one burst, including AUTHENTICATE and CAP END (`goguma/lib/client.dart:506-551`) | blind, at once |
| IF | (WEBIRC), `CAP LS 302`, PASS, NICK, USER (`irc-framework/src/client.js:336-343`) | after ACK when no SASL; on 902-906 and 903 (`commands/handlers/registration.js:233-237,378-424`) |
| W | PASS, `CAP LS 302`, NICK, USER (`weechat/src/plugins/irc/irc-server.c:4658-4696`) | after SASL ends, on NAK, or on SASL timeout |
| I | `CAP LS 302`, a fake `JOIN :` to find servers with no CAP; NICK and USER only after CAP END (`irssi/src/irc/core/irc-servers.c:261-324`) | after the SASL handlers; **not** on NAK (`irc-cap.c:261-268`) |
| X | `CAP LS 302`, PASS, NICK, USER (`hexchat/src/common/proto-irc.c:49-65`) | after LS or NAK, or on 903-907 |
| gi | PASS, `CAP LS 302`, NICK, USER (`girc/conn.go:319-343`) | on NAK, on ACK without sasl, on 903/907 |

Takeaway: the clients that send CAP END before SASL ends (S, gj, gg) are
written by soju's and ergo's authors, for soju and ergo. irc-go, written by
ergo's author too, waits because of ircd+services stacks. See "Claims to
check live".

### 1.3 CAP negotiation

| Client | Multi-line LS | Keeps values | REQ batching | On NAK | NEW / DEL |
|---|---|---|---|---|---|
| H | yes | yes | lines under 512 bytes, but random order (HashMap) (`client.rs:6069-6089`) | logs only | REQ new / remove |
| S | yes | yes, unused for SASL | one line, no limit (`session.go:2309-2324`) | ignored | reconcile |
| G | yes | yes | one REQ per cap | counts down, no retry | not handled |
| gj | yes (`gamja/lib/irc.js:913-922`) | yes | one line, no limit (`irc.js:947-956`) | CAP END, no retry | yes |
| gg | yes | yes | one REQ per cap, plus caps cached from the last session | nothing | yes |
| IF | yes | yes | one line, no limit | drops them, no retry (`registration.js:240-253`) | yes, but sends an empty `CAP REQ :` (`:272`) |
| W | yes | yes | one line, no limit | CAP END, no retry | yes |
| I | yes | yes | one line, no limit | warns, no CAP END | signals only |
| X | sends a REQ **per LS line** | sasl only | 500-byte buffer, silently cut (`inbound.c:1819`) | no retry | NEW sends a 2nd CAP END |
| gi | yes | yes | one line, no limit | CAP END | partly |

No client retries after a NAK. The whole request is lost when one cap is
refused, which is the same as honk's finding L9.

### 1.4 SASL

| Client | Mechanisms | Reads `sasl=` | 908 | Chunking (sending) | On failure |
|---|---|---|---|---|---|
| H | PLAIN, EXTERNAL | no | no | 400 + `+` | disconnect and retry (default), or go on |
| S | PLAIN | no | no | **none** | goes on without login |
| G | PLAIN, EXTERNAL | no | no (waits for a timeout on 905/906/908) | 400 + `+` | QUIT, unless optional |
| gj | PLAIN, EXTERNAL, OAUTHBEARER | yes (`client.js:674-680`) | no | 400 + `+` (`irc.js:959-973`) | disconnect, no reconnect |
| gg | PLAIN | UI only | no | **none** (`client.dart:799-815`) | reconnect forever |
| IF | PLAIN, EXTERNAL | yes (`registration.js:208-226`) | no | 400 + `+` | **goes on** by default (`sasl_disconnect_on_fail` false) |
| W | PLAIN, SCRAM-SHA-1/256/512, ECDSA, EXTERNAL | no | no | 400 + `+` | `sasl_fail`: reconnect (default), continue, disconnect |
| I | PLAIN, EXTERNAL, SCRAM-* | no | no | 400 + `+`; receive reassembly | disconnect (default) |
| X | PLAIN, EXTERNAL, SCRAM-* | yes | ignored | PLAIN only; SCRAM not chunked | goes on |
| gi | PLAIN, EXTERNAL | no | treats it as an error | **drops 1 byte per chunk** (`girc/cap_sasl.go:108-110`) | disconnect |

Code size of SCRAM in C: weechat about 387 lines (`irc-sasl.c:108-494`),
irssi 304 lines (`scram.c`), hexchat 332 lines. All three check the server
signature. weechat treats a 903 without a valid signature as a failure
(`irc-protocol.c:8063-8079`).

### 1.5 Nick errors at login, and the registration timeout

| Client | 432 | 433 / 437 | 436 | Limit | Registration timeout |
|---|---|---|---|---|---|
| H | next alt nick | next alt nick; stalls when the list ends | no | alt list | none (ping covers it) |
| S | no | nick + `_`, no limit | no | none | none |
| G | no | `Nick_<n>` | no | none | 1 min for the whole handshake |
| gj | stop | stop | stop | - | none |
| gg | reconnect, same nick | same | same | - | 30 s (`client.dart:426-427`), connect 15 s |
| TL | default nick | nick + 1 random digit, if under NICKLEN | no | none; stalls when too long (`error.ts:69-71`) | ping 120 s |
| W | cycle | nicks list, `_`, digits; NICKLEN fixed to 9 | no | then reconnect | 60 s (`irc-server.c:107`) |
| I | give up | alternate, `_`, digits | no | never gives up | 5 min |
| X | nick2, nick3 | nick2, nick3 | no | then stops | none |
| gi | no | `_`, no limit | yes | none | none |
| honk now | no | `_` up to 3 times (`src/irc/manager.ts:2169-2187`) | no | 3 | 15 s for connect and registration together (`manager.ts:110`) |

### 1.6 ISUPPORT

| Client | `\xHH` unescape | `-TOKEN` | Tokens used (main ones) |
|---|---|---|---|
| H | no | yes | CASEMAPPING, CHANTYPES, PREFIX, CHANMODES, STATUSMSG, TARGMAX, CHATHISTORY, MSGREFTYPES, UTF8ONLY, BOUNCER_NETID, NICKLEN, WHOX, ... (`halloy/data/src/isupport.rs:19-56`) |
| S | no | no (TODO `session.go:2216`) | CASEMAPPING, CHANTYPES, PREFIX, STATUSMSG, LINELEN, CHATHISTORY, BOUNCER_NETID |
| G | only `\x20 \x5C \x3D` | stored as the key `-TOKEN` | CHANTYPES; frozen at 376 |
| gj | generic, per byte as a char (`gamja/lib/irc.js:406-411`) | yes | CASEMAPPING, PREFIX, CHANTYPES, STATUSMSG, NETWORK, CHATHISTORY, BOUNCER_NETID, LINELEN |
| gg | only `\x20 \x5C \x3D` | yes, with bugs | many; malformed values throw |
| IF | generic | no | PREFIX, CHANTYPES, STATUSMSG, CHANMODES, CASEMAPPING, NETWORK |
| W | no | no | PREFIX, LINELEN, NICKLEN, CASEMAPPING, UTF8ONLY, CHANTYPES, CHANMODES |
| I | no | yes | CHANMODES, PREFIX, CASEMAPPING, TARGMAX, CHANTYPES, STATUSMSG |
| X | yes (`modes.c:799-835`) | yes | MODES, CHANTYPES, CHANMODES, PREFIX, NETWORK, CASEMAPPING |
| gi | no | no | LINELEN (value ignored, bug `builtin.go:429-431`), NICKLEN, NETWORK, PREFIX |

### 1.7 Liveness and reconnect

| Client | Client PING | Dead after | Backoff | Fatal errors |
|---|---|---|---|---|
| H | after 180 s of silence | +20 s | fixed 10 s, 10 tries | none special |
| S | after 30 s idle | 40 s with no read | +6 s per try, max 60 s | none |
| G | every 4 min | next tick | fixed 2 min | none |
| gj | off by default | - | n x 10 s, doubling, max 10 min | **any** ERROR, nick errors, SASL fail |
| gg | every 30 s, driven by the app | 15 s | fixed 10 s | none |
| IF | 30 s after registration | 120 s silence | 2^n s, max 5 min, + 1-6 s jitter, 3 tries | registered then dropped within 5 s = aKill, stop (`connection.js:104-123`, checked) |
| W | every 60 s | lag 300 s | 10 s x 2^n, max 600 s | none |
| I | every 1 min | lag 5 min | fixed 5 min | 465, ERROR with "K-lined"/"Banned"/... before connect (`irc-servers.c:1114-1130`) |
| X | every 30 s | 60 s | fixed 10 s | none |
| honk now | idle PING (`delivery.probe`) | - | 2 s x 2^n, max 60 s, +-25% (`manager.ts:233-238`) | cert errors, ERROR words (`manager.ts:205-216`) |

Rejoin after a reconnect:

- With keys: W (`irc-server.c:6194-6240`), I (`irc-servers.c:824-870`),
  X, TL (`thelounge/server/plugins/irc-events/connection.ts:93-102`).
- Without keys: S, gj, gg (gg has "TODO: split" at `client.dart:1224`).
- For soju, H, gj and gg skip the rejoin when
  `soju.im/bouncer-networks` is on.

### 1.8 How the state is modeled and shown to the app

| Client | States | How the app sees them | Cancel |
|---|---|---|---|
| H | `Disconnected{retry}`, `Connected{...}`, `End` (`halloy/data/src/stream.rs:76-91`); steps `Start, List, Req, Sasl, End, Complete` (`client.rs:5956-5963`) | `Update::{Connecting, Connected, Disconnected, ConnectionFailed, ...}` | any control message aborts a pending connect |
| G | `NotStarted, Connecting, Active, Sleeping, Reconnecting, Stopping, Stopped` (`irc-go/ircevent/irc_struct.go:53-72`) | callbacks | close a channel |
| gj | `DISCONNECTED, CONNECTING, REGISTERING, REGISTERED` (`gamja/lib/client.js:142-147`) | EventTarget "status" | `disconnect()` stops auto reconnect |
| gg | socket `disconnected, connecting, connected` + app `offline, connecting, registering, synchronizing, online` (`goguma/lib/models.dart:43`) | Streams | cancel the task; waits fail on disconnect |
| IF | flags `connected`, `registered`, `requested_disconnect` | events incl. `reconnecting{attempt, wait}` | `quit()`; all timers tracked |
| W, I, X | many flags (`is_connected`, `connection_lost`, `no_reconnect`, `banned`, ...) | signals / hooks | `/disconnect` cancels the reconnect |

---

## 2. Spec requirements that matter in practice

### Registration

- Order: `CAP LS 302`, `PASS`, `NICK`/`USER`, CAP negotiation, SASL,
  `CAP END`. "The commands specified in steps 1-3 should be sent on
  connection" (`specs/modern-irc/index.md:90-99`).
- PASS "MUST precede the latter of the NICK and USER commands"
  (`index.md:103`).
- PING may come at any time during registration, "so clients MUST respond
  correctly to it" (`index.md:115`). InspIRCd `conn_waitpong` holds
  registration until the PONG (`inspircd/modules/conn_waitpong.cpp:50-89`).
- The 001 nick "may differ from the nickname the client requested", and
  the client "SHOULD use this parameter" (`index.md:131`). This really
  happens:
  - soju sends the upstream's nick, not the one you sent
    (`soju/downstream.go:1724-1731`, checked).
  - ergo can force the account name or a guest nick
    (`ergo/irc/client_lookup_set.go:113-142`).

### CAP

- A 302 server MAY split LS. Every line but the last has a `*` param
  (`ircv3-specifications/extensions/capability-negotiation.md:282-295`).
  ergo and InspIRCd split; soju never does (`soju/downstream.go:995-1000`).
- Values are only sent with 302 (`capability-negotiation.md:270-271`). The
  "last one received takes priority" (`:158-160`).
- REQ "must be accepted as a whole, or rejected entirely" (`:347`). All
  three servers do this: `ergo/irc/handlers.go:698-711`,
  `soju/downstream.go:1040-1069`, `inspircd/modules/cap.cpp:244-270`.
- A REQ should not grow past what one ACK can hold. "Approaching the 510
  byte limit", send several (`:349-351`).
- An ACK "spread across multiple lines" is possible (`:378-380`). ergo
  sends a split ACK as independent lines with no continuation marker
  (`ergo/irc/handlers.go:734-753`, checked).
- 302 turns on cap-notify by itself (`:229-231`). After `CAP DEL` the
  client "MUST treat the listed capabilities as cancelled" (`:440-441`).
  soju sends DEL and NEW for `sasl` and for passthrough caps as its
  upstream comes and goes, even before 001 (`soju/downstream.go:1260-1306`,
  `:1280-1284` checked).

### SASL

- Only send CAP END "when the SASL exchange is completed or needs to be
  aborted" (RECOMMENDED). "Clients SHOULD be prepared for timeouts"
  (`sasl-3.1.md:36-40`).
- Chunks of 400 bytes. A last chunk of exactly 400 is followed by
  `AUTHENTICATE +`, and an empty response is `AUTHENTICATE +`
  (`sasl-3.1.md:58-70`).
- 904 after `AUTHENTICATE <mech>` can mean "no such mechanism"
  (`sasl-3.1.md:46-48`). ergo answers an unknown mechanism with 904, never
  908 (`ergo/irc/handlers.go:240`, checked). Only InspIRCd relays 908 from
  services (`inspircd/modules/sasl.cpp:195-196`).
- Success is 903. 900 "usually goes along" (`sasl-3.1.md:211`), but soju
  sends **only 903** at SASL time (`soju/downstream.go:898-902`, checked).
  So 900 must not be the success signal.
- "If a client requires pre-authentication and is unable to obtain the
  `sasl` capability, then the client MUST disconnect" (`sasl-3.2.md:33-34`).
- The mechanism list is in the `sasl=` value. "Clients MUST handle the
  case when there is no value" (`sasl-3.2.md:38-48`). InspIRCd has no
  value until services send the list (`inspircd/modules/sasl.cpp:86-104`).
- PLAIN is `authzid NUL authcid NUL passwd`, all UTF-8
  (`rfc/rfc4616.txt:101-142`). This fixes honk's `btoa` bug L4.
- SCRAM (`rfc/rfc5802.txt:413-432`, `rfc/rfc7677.txt:109`): the iteration
  count SHOULD be at least 4096. The client must check the server
  signature. SASLprep is required for non-ASCII names and passwords
  (`rfc5802.txt:319-325`).

### STS

- On a plain connection, `port=` means "close the insecure connection and
  reconnect securely" (`sts.md:67`). The policy is only stored after a
  secure connection confirms `duration` (`sts.md:51-53`).
- Each part counts only on the right connection type (`sts.md:45`).
  ergo sends the same `duration=..,port=..` value on both types
  (`ergo/irc/config.go:536-545`). InspIRCd sends `port` on plain and
  `duration` on TLS (`inspircd/modules/ircv3_sts.cpp:72-118`).
- While the policy is active, "refuse to connect if a secure connection
  cannot be established" (`sts.md:53`), with no "connect anyway" button
  (`sts.md` "No immediate user recourse").
- Reset the expiry on each new policy, and again when the connection
  closes (`sts.md:77`, `:113`). `duration=0` removes it (`:79`).
- Never REQ `sts` (`sts.md:57`). InspIRCd NAKs it
  (`inspircd/modules/ircv3_sts.cpp:65-70`).
- InspIRCd advertises STS on TLS only when the SNI matches its configured
  host (`ircv3_sts.cpp:34-62`). A connection by IP address (no SNI) gets
  no policy. This is fine.

### TLS

- "Literal IPv4 and IPv6 addresses are not permitted in HostName" in SNI
  (`rfc/rfc6066.txt:367`).
- TLS port 6697 (`rfc/rfc7194.txt`).

### ISUPPORT

- Up to 13 tokens per line, several lines (`modern-irc/_includes/modern-appendix.md:263`).
- Values may have `\x20`, `\x5C`, `\x3D` (`modern-appendix.md:269`).
  InspIRCd escapes NUL, CR, LF, space, `=` and `\` (`inspircd/modules/core/info/isupport.cpp:54-73`,
  checked). soju escapes space and backslash (`soju/xirc/genmsg.go:85-122`).
- `-PARAMETER` removes a token. Ignore it when the token was never seen
  (`modern-appendix.md:273-275`). soju sends 005 again after registration,
  with `-TOKEN`, when its upstream connects (`soju/upstream.go:1100-1103`,
  `downstream.go:1364-1393`). ergo and InspIRCd send diffs on rehash or
  oper-up.
- 005 is sent after 001, and before the server reads more commands
  (`modern-appendix.md:263`). The `draft/extended-isupport` cap lets a
  server send it before registration (`extensions/extended-isupport.md`).
  ergo and soju support it. It is THEORETICAL for honk now.

### ERROR

- ERROR "MUST only be used to report fatal errors"
  (`modern-irc/_includes/messages/connection.md:230-232`). Here "fatal"
  means fatal for the connection, not "do not retry". Its text is free
  form.

---

## 3. Pitfalls seen in real code

Each item says how likely it is and which software causes it.

1. **Starting SASL or sending CAP END on the first ACK of a split REQ.**
   halloy splits its REQ into lines in a random order, then acts on the
   first ACK (`halloy/data/src/client.rs:1807-1819`, `:6069-6089`,
   checked). ergo answers a long REQ with several ACK lines.
   - Likely only with many caps. honk's REQ is about 200 bytes, so one line.
   - Fix: keep a set of the cap names still waiting for an answer.
2. **CAP END before the SASL result.** gamja, senpai and goguma do it.
   irc-go warns it ends SASL on ircd+services (`irc-go/ircevent/irc.go:1146-1152`).
   On soju, a registration that arrives during SASL gets 906
   (`soju/downstream.go:1559-1564`).
   - Likely on networks with services (Libera, OFTC; UNVERIFIED which ones).
   - Fix: wait for 903/904.
3. **Using 900 as the success signal.** soju sends no 900 at SASL time
   (checked).
   - Certain on soju. honk uses soju.
4. **No retry after a NAK.** All ten clients lose every cap of the
   request. ergo, soju and InspIRCd all NAK the whole request.
   - The risk is honk asking for a cap the server does not offer. honk asks
     only for caps that LS lists, so a NAK means a server bug, or a cap
     that was listed and then refused:
     - soju NAKs `-cap-notify` and `soju.im/account-required`
       (`soju/downstream.go:1049-1059`).
     - InspIRCd NAKs `sasl` with no account provider (`sasl.cpp:71-76`).
   - Low likelihood, but honk's L9 shows the cost: no echo, no History.
     The retry is about 10 lines.
5. **Asking for every cap blindly.** ergo quits a client that requests
   `ergo.chat/nope` before registration (`ergo/irc/handlers.go:782-787`).
   Only the "request every listed cap" design hits this. weechat's
   `capabilities = "*"` asks for "all supported" caps, a list it filters
   first, so it is safe. honk must keep a fixed allow-list.
6. **A 433 with two params.** InspIRCd renames a client that holds a nick
   while still in CAP negotiation: `:old NICK <UUID>`, then
   `433 <old> :Nickname overruled.` (`inspircd/src/users.cpp:429-437,469-478`,
   checked). Code that reads the nick from `params[1]` reads the text. My
   prototype had this bug (section 4.4).
   - Likely only when a second client of the same user connects.
7. **432 and 433 arrive only after CAP END on ergo**
   (`ergo/irc/handlers.go:2311-2320`). A client that thinks "no nick error
   before CAP END means the nick is fine" is wrong. Treat nick errors as
   valid at any time before 001.
8. **The nick fallback can stall.**
   - halloy stalls when its alt list runs out.
   - thelounge stalls when nick + digit is longer than NICKLEN
     (`error.ts:69-71`).
   - ergo answers a nick that is too long with 432, not by truncating it
     (`ergo/irc/nickname.go:57`). Adding `_` cannot fix that.
   - Fix: a hard limit, then a fatal error with the server's text.
9. **Unescaping ISUPPORT byte by byte into UTF-16.** gamja, irc-framework
   and hexchat replace each `\xHH` by one character. That breaks a UTF-8
   value: `Caf\xC3\xA9` becomes "CafÃ©" (prototype, section 4.4).
   - Rare: InspIRCd and soju only escape ASCII (`isupport.cpp:54-73`). It
     is THEORETICAL, but the right version is just as short.
10. **`-TOKEN` not handled.** senpai, irc-go, irc-framework, weechat and
    girc. soju sends `-TOKEN` when its upstream changes, so it is likely
    with soju.
11. **Client SASL chunking bugs.**
    - senpai and goguma do not chunk.
    - girc drops a byte per chunk.
    - hexchat does not chunk SCRAM.
    - A PLAIN payload over 400 bytes of base64 needs a password of about
      280 bytes, so these are rarely hit.
12. **Any ERROR disables reconnect** (gamja `client.js:468-471`). That
    includes ergo's `Ping timeout: 2m30s` and InspIRCd's
    `Closing link: (...) [Ping timeout: ...]`. Too strict.
13. **No ERROR is ever fatal** (halloy, senpai, irc-go, weechat, hexchat).
    A K-lined user reconnects every 10 s, which can make the ban longer
    (honk L11).
14. **Matching ban texts.**
    - InspIRCd sends `465` and then `ERROR :Closing link: (u@h) [K-lined: reason]`.
      The `%fulltype%` value is `K-lined`, `G-lined`, `Z-lined`, and so on
      (`inspircd/src/xline.cpp:533-556`, checked).
    - ergo sends no 465. It sends
      `ERROR :You are banned from this server (reason)`
      (`ergo/irc/server.go:464-470`).
    - soju sends `ERROR :This bouncer account is disabled`
      (`soju/user.go:795-800`).
    - Fatal: 465, plus a small regex over the ERROR text.
    - Not fatal: ergo's throttle text "You have attempted to connect too
      many times..." (`ergo/irc/server.go:226-233`). It needs a long wait,
      not a stop.
15. **The registration timer is too short.** honk uses 15 s for TCP, TLS
    and registration together (`src/irc/manager.ts:110`). The server
    timeouts are much longer:
    - ergo 60 s (`ergo/irc/config.go:1335`)
    - soju 30 s (`soju/server.go:42`)
    - InspIRCd 90 s by default, 20 s in the example config
    Ident and DNS lookups and services that answer slowly all count
    against it. honk's timer also starts before the library's own SASL
    timer, which causes the L3 loop.
16. **soju never pings its clients** (no keepalive in `soju/conn.go`; the
    only PING is a delivery ack, `downstream.go:711-727`, checked). A dead
    link to soju is only found by a client PING. InspIRCd is the other
    way around: only a PONG keeps you alive (`modules/core/user/core_user.cpp:105-115`).
17. **SNI with an IP** throws in Bun (honk L6), and OpenSSL clients send it
    against the RFC (irssi, hexchat).
18. **The STS store does not save its last write** (thelounge
    `refreshExpiration` does not call `refresh()`, `sts.ts:76-84`). It also
    upgrades on a plain connection without checking `duration`, which is
    correct, but it stores the policy only after the next LS.
19. **Stale events from an old socket.** honk guards every handler with
    `this.clients.get(serverId) === client` (`src/irc/manager.ts`, many
    places). halloy, goguma and irc-framework each have their own way.
    One AbortSignal per attempt does it in one place (section 4.4).
20. **CAP END sent twice, or REQ after registration by mistake.**
    hexchat sends a 2nd CAP END on CAP NEW. girc sends one on every ACK.
    irc-framework sends an empty `CAP REQ :` on NEW. A server ignores CAP
    END after registration (`capability-negotiation.md:398`), so it does
    no harm, but it shows the registration code also runs after 001. Keep
    the two phases apart.

---

## 4. Recommended design for honk

### 4.1 Shape: three small parts

1. **Transport** (async, owns the socket). It opens TCP or TLS and gives
   back lines and a `closed` event. Rules:
   - No `servername` when `net.isIP(host) !== 0` (RFC 6066; weechat,
     irc-framework).
   - Optional `tlsCert` and `tlsKey` for SASL EXTERNAL, plus `tlsCa` or
     `tlsFingerprint` for a self-signed bouncer (honk L5, L10).
   - Takes an AbortSignal and destroys the socket when it aborts.
   - Proxy: not now. The Transport seam is enough to add one later.
2. **Registration** (pure, sans-IO, no timers). Lines go in; commands and
   results come out. This is the part that needs the most tests. Its
   tests are a list of server lines and the expected output (see
   `vendor/experiments/session/run.ts`).
3. **Session** (the supervisor). It owns the state that the app sees, the
   timers, the backoff, the STS store, and one AbortController per
   attempt. After 001 it hands lines to the rest of honk.

### 4.2 Registration rules

| Step | Rule | Evidence |
|---|---|---|
| Socket open | send `CAP LS 302`, `PASS` (if set), `NICK`, `USER <user> 0 * :<real>` at once | `modern-irc/index.md:90-99`; all clients |
| Any time | answer `PING` at once, also before 001 | `index.md:115`; InspIRCd conn_waitpong |
| LS | collect lines while `params[2] === "*"`; keep `name -> value` | `capability-negotiation.md:282-295` |
| STS | plain link and `sts` has `port` -> emit `sts-upgrade` and stop. TLS link and `duration` -> emit `sts-policy` | `sts.md:45-79` |
| SASL check | auth set but no `sasl` in LS -> fatal `sasl-unavailable`. A `sasl=` value without our mechanism -> fatal `sasl-mech-unavailable` with the list | `sasl-3.2.md:33-48`; fixes honk L3, L5 |
| REQ | only caps in honk's allow-list that LS offered. Pack into lines of 400 bytes or less. Keep a **set** of names still waiting | ergo split ACK; halloy bug |
| NAK | if more than one name: REQ each name again, one per line, once. One name NAKed: drop it. `sasl` NAKed while needed -> fatal | `capability-negotiation.md:347`; honk L9 |
| SASL | after ACK of `sasl`: `AUTHENTICATE <mech>`, wait for `AUTHENTICATE +`, send 400-byte chunks with a final `+` rule, UTF-8 | `sasl-3.1.md:58-70`, RFC 4616 |
| SASL result | 903 or 907 -> success. 902, 904, 905, 906 -> fatal with the text. 908 -> fatal, show the list. 900 -> remember the account only | soju sends no 900; ergo sends 904 for an unknown mechanism |
| CAP END | once, after the set is empty and SASL ended | `sasl-3.1.md:36-38`; irc-go comment |
| 421 CAP | server has no CAP: go on, unless auth is set (then fatal) | irssi's fake JOIN shows these servers exist; THEORETICAL today |
| 433, 437, 436 before 001 | `nick_`, `nick__`, `nick___`, then fatal. Read the nick from `params[1]` only when there are 3 or more params | honk now; InspIRCd overrule |
| 432 before 001 | fatal with the server's text: "the server refuses the nick X: Erroneous nickname" | ergo sends 432 for a too-long nick; `_` cannot help; gamja and irssi stop too |
| 464, 465 | fatal | soju 464 "Authentication required"; InspIRCd 465 for bans |
| 001 | auth set but no 903/907 seen -> fatal (the server ignored CAP). Otherwise registered, nick = `params[0]` | `index.md:131`; gamja `client.js:367-372` |

### 4.3 TypeScript sketch

```ts
// ---- Registration: pure. Input: parsed lines. Output: these. ----
type Auth =
  | { kind: "none" }
  | { kind: "plain"; account: string; password: string }
  | { kind: "external" }; // the certificate is on the Transport

type Fatal =
  | { code: "sasl-unavailable" }
  | { code: "sasl-mech-unavailable"; offered: string[] }
  | { code: "sasl-failed"; numeric: "902" | "904" | "905" | "906" | "908"; text: string }
  | { code: "nick-refused"; numeric: string; nick: string; text: string }
  | { code: "password-refused" | "banned"; text: string };

type RegOut =
  | { kind: "send"; line: string }
  | { kind: "nick-retry"; tried: string; next: string }
  | { kind: "sts-upgrade"; port: number }
  | { kind: "sts-policy"; duration: number; port?: number }
  | { kind: "registered"; nick: string; caps: ReadonlyMap<string, string>; account?: string }
  | { kind: "fatal"; reason: Fatal };

interface Registration {
  start(): RegOut[];          // CAP LS 302, PASS, NICK, USER
  handle(m: IrcMessage): RegOut[];
}

// ---- Session: what the app sees ----
type SessionState =
  | { s: "idle" }
  | { s: "connecting"; attempt: number; host: string; port: number; tls: boolean }
  | { s: "registering"; attempt: number }
  | { s: "registered"; nick: string; since: number }
  | { s: "waiting"; attempt: number; retryAt: number; why: string } // backoff
  | { s: "stopped"; why: string; fatal?: Fatal };                   // no retry

interface Session {
  readonly state: SessionState;
  connect(opts?: { manual?: boolean }): void; // manual resets the backoff
  stop(reason?: string): void;                // QUIT, cancel all timers
  send(line: string): void;                   // only while registered
  onState(fn: (s: SessionState) => void): () => void;
  onLine(fn: (m: IrcMessage) => void): () => void; // every line after 001
  readonly caps: CapState;     // values, NEW/DEL after 001
  readonly isupport: Isupport; // 005 any time, with -TOKEN
}
```

Every timer and handler of one attempt is tied to the attempt's
AbortSignal:

```ts
private fail(signal: AbortSignal, why: string, fatal: boolean) {
  if (signal.aborted) return;  // a late close or line from an old socket
  this.current?.abort();       // stops this attempt's timers and handlers
  ...
}
```

After 001, these move out of Registration into `CapState` and
`Isupport`:

- `CAP NEW`: REQ the wanted caps. Update a value such as `sasl=` or `sts=`.
  A new `sts` duration on TLS updates the store.
- `CAP DEL`: drop the cap. Ignore DEL of `sts` (`sts.md:61`).
- 005: apply tokens in order. `-X` deletes X. Unescape `\xHH` as bytes and
  decode the value as UTF-8.

### 4.4 Experiment results

Files in `vendor/experiments/session/`:

- `registration.ts`: the pure machine.
- `run.ts`: 12 scripted server conversations.
- `supervisor.ts` and `run-supervisor.ts`: the session, with a fake clock
  and a fake transport.
- `scram.ts`: SCRAM-SHA-256.

What I learned:

1. **A pure machine is the natural shape.** Each test is a server
   conversation in, and the client's lines out. No socket and no timers.
   Output of `bun run.ts` for an ergo-like login with a UTF-8 password:

   ```
   C: CAP LS 302
   C: NICK goose
   C: USER goose 0 * Goose
   S: PING :ergo.test
   C: PONG ergo.test
   S: :ergo.test CAP * LS * :batch cap-notify echo-message labeled-response message...
   S: :ergo.test CAP * LS :sasl=PLAIN,EXTERNAL,SCRAM-SHA-256 server-time sts=durati...
   == {"kind":"sts-policy","duration":0}
   C: CAP REQ :message-tags server-time batch echo-message labeled-response cap-not...
   S: :ergo.test CAP * ACK :message-tags server-time batch echo-message labeled-res...
   C: AUTHENTICATE PLAIN
   S: AUTHENTICATE +
   C: AUTHENTICATE Z29vc2UAZ29vc2UAcMOkc3N3w7ZyZOWvhueggQ==
   S: :ergo.test 903 goose :SASL authentication successful
   C: CAP END
   S: :ergo.test 001 goose :Welcome
   ```

2. **Match ACKs by name, not by line.** My first version matched an ACK
   to its REQ by its exact text. It broke as soon as an ACK was split or
   reordered. A `Set` of the names still waiting handles both:

   ```
   C: CAP REQ :message-tags server-time batch
   S: :srv CAP * ACK :batch
   S: :srv CAP * ACK :message-tags server-time
   C: CAP END
   ```

3. **The NAK retry is cheap and gets back the caps that work:**

   ```
   C: CAP REQ :server-time batch draft/chathistory
   S: :srv CAP * NAK :server-time batch draft/chathistory
   C: CAP REQ :server-time
   C: CAP REQ :batch
   C: CAP REQ :draft/chathistory
   S: :srv CAP * ACK :server-time
   S: :srv CAP * ACK :batch
   S: :srv CAP * NAK :draft/chathistory
   C: CAP END
   == registered as goose, caps: server-time batch
   ```

4. **Fatal results end honk's L3 loop at once, with a reason:**

   ```
   S: :srv CAP * LS :server-time batch
   == {"kind":"fatal","reason":{"code":"sasl-unavailable"}}
   S: :srv CAP * LS :sasl=EXTERNAL server-time
   == {"kind":"fatal","reason":{"code":"sasl-mech-unavailable","offered":["EXTERNAL"]}}
   ```

5. **The prototype caught two real server cases.**
   - My first success check was "900 was seen". Reading soju showed it
     sends only 903, so the check moved to 903/907.
   - The InspIRCd overrule line `:insp 433 goose :Nickname overruled.`
     made the first version print `tried: "Nickname overruled."`. The fix
     is the `params.length >= 3` rule.

6. **ISUPPORT unescaping:** the naive version gives
   `"CafÃ©"` for `Caf\xC3\xA9`. The byte version gives `"Café"`. Both are
   about 15 lines.

7. **One AbortController per attempt removes the stale-event problem.**
   `bun run-supervisor.ts` shows:
   - A late `closed` and a late line from the old socket after a manual
     reconnect change nothing. The states stay `... -> registered`.
   - `/disconnect` during a backoff wait leaves `live timers left: 0`, and
     no reconnect happens later.
   - A connect that hangs is ended by the registration timer, through the
     same signal.
   - An STS upgrade is "fail with delay 0, now with TLS on port 6697":
     `registering #1 -> waiting (STS: moving to TLS on port 6697) -> connecting -> registered`.
   - `ERROR :Closing Link: 1.2.3.4 (K-Lined: spam)` gives `stopped`.
   - A silent server gets PINGs at 60 s and 75 s and is dropped at 90 s.
     Lesson: track one outstanding PING instead of sending one per tick.

8. **SCRAM-SHA-256 is small in TypeScript.** About 30 lines with
   `node:crypto` (`pbkdf2Sync`, `createHmac`), and no new package. It
   passes the RFC 7677 section 3 vector, including the server signature
   check. What it does not have:
   - SASLprep (RFC 4013), needed for non-ASCII passwords.
   - Reassembly of AUTHENTICATE chunks sent by the server.
   - The case where the server's last message comes together with 903.

### 4.5 Timers and numbers

| What | Value | Why |
|---|---|---|
| TCP + TLS connect | 15 s | honk now; goguma 15 s |
| Registration, from socket open to 001 | 60 s | longer than soju (30 s) and as long as ergo (60 s), so the server's own ERROR usually comes first and is shown. InspIRCd's default is 90 s |
| Client PING | after 60 s of silence; any line counts | soju never pings (pitfall 16) |
| Dead | no line 30 s after our PING | close to irc-framework and honk's current probe |
| Backoff | keep honk's: 2 s x 2^n, max 60 s, +-25% jitter, reset after a stable minute | `manager.ts:233-238` already does this. irc-framework adds jitter too |
| Ban-like ERROR on a short session | THEORETICAL extra: irc-framework's "dropped within 5 s of 001 = aKill" | the backoff growth already slows it down |

Fatal (state `stopped`, no retry, a clear text):

- `sasl-unavailable`, `sasl-mech-unavailable`, and 902, 904, 905, 906, 908
- 432 at login, or the nick still taken after 3 tries
- 464 (server password, or soju's "Authentication required"), 465
- ERROR text matching
  `/\b[kgzd]-?lined\b|you are banned|account is disabled/i`
- certificate errors (honk does this now)
- a failed TLS connection while an STS policy is active (`sts.md:53`)

Everything else retries: ping timeout, registration timeout, ECONNRESET,
"Server shutting down", ergo's throttle text. The throttle text should
jump the backoff to its maximum.

### 4.6 STS store

- File: `sts.json` in honk's data folder.
- Contents: `{ "<host lowercase>": { "port": 6697, "duration": 2592000, "expiresAt": 1767225600000 } }`.
- Before a connect: if the host has a policy that has not expired, use TLS
  on its port, whatever the config says. Show it once: "irc.example.net
  requires TLS (STS); using port 6697".
- On TLS, after LS or NEW with a `duration`: store the policy with
  `expiresAt = now + duration`. `duration=0` deletes the host.
- On close: set `expiresAt = now + duration` again (`sts.md:113`).
- Write the file at once. thelounge's debounce lost this write
  (pitfall 18).
- Hosts that are IP addresses get no policy (no SNI).
- Preload lists and user-declared policies are THEORETICAL; leave them out.

### 4.7 Rejoin and bouncers

- **Direct server:** rejoin the open channels with their keys.
  - Keep the key from `/join #c key`, and from `MODE +k` or 324.
  - Pack the channels into JOIN lines of 400 bytes or less, keyed channels
    first, because the key list is positional.
  - Evidence: weechat and irssi do this; senpai, gamja and goguma have TODOs.
- **soju** (`soju.im/bouncer-networks` or `BOUNCER_NETID`): do not rejoin.
  soju replays a JOIN for each joined channel (`soju/downstream.go:1814-1836`).
  honk already skips it (`manager.ts:968-979`).
  - Expect 001 with the upstream's nick.
  - Expect 005 again with `-TOKEN` once the upstream connects.
  - Expect `CAP DEL sasl` and `CAP NEW sasl=PLAIN,ANONYMOUS`.
- **ZNC:** honk has no ZNC source to read. That ZNC rejoins by itself is
  UNVERIFIED here. Treat ZNC like a direct server, but send no JOIN for
  channels that came back by themselves within a few seconds. This needs
  a live check.

### 4.8 What to leave out (THEORETICAL or low value now)

- **SCRAM-SHA-256.** Among the vendored software only ergo offers it
  (`ergo/irc/accounts.go:2330-2336`); soju does not. Over TLS, PLAIN
  already protects the password on the wire. SCRAM adds protection only
  against a server that is lying or was broken into. The cost is about 30
  lines, plus SASLprep. Recommendation: keep the SASL step behind a small
  `Mechanism` interface (`start`, `step(challenge)`, `verify`) so SCRAM can
  be added later.
- Proxies (SOCKS5, HTTP), STARTTLS, WEBIRC, WebSocket.
- `draft/extended-isupport` (ISUPPORT before registration). This is nice
  for NICKLEN at login, but not needed.
- 908 parsing beyond showing the list: only InspIRCd with services sends it.
- Servers with no CAP at all. Keep only the "421 CAP" and "001 before CAP
  END" checks.
- A split ACK, for honk's short REQ.
- Reassembling AUTHENTICATE chunks from the server: only SCRAM and ECDSA
  need it.

---

## 5. Claims to check live

For the agent with Docker. Each line is one test.

CAP:

1. ergo NAKs the whole `CAP REQ :server-time foo/bar` and echoes the whole
   list (`ergo/irc/handlers.go:698-711`).
2. soju NAKs the whole REQ when one cap is unknown, in a single NAK line
   (`soju/downstream.go:1040-1079`).
3. InspIRCd NAKs the whole REQ with one unknown cap; and `CAP REQ :sts`
   gets NAK (`inspircd/modules/cap.cpp:244-270`, `ircv3_sts.cpp:65-70`).
4. ergo splits CAP LS 302 into several lines with `*`, and splits a long
   ACK into independent lines with no `*` (send a REQ of about 600 bytes
   of real caps).
5. soju sends CAP LS as one line, even when it is long.
6. ergo REQ `sts` is ACKed (inferred from the code, not tested).

SASL:

7. soju sends 903 with no 900 after SASL PLAIN, and 900 only later
   (`soju/downstream.go:898-902`, `:1470-1497`).
8. ergo answers `AUTHENTICATE FOO` with 904, not 908.
9. CAP END sent right after the AUTHENTICATE payload, before 903 (what
   gamja and senpai do):
   - ergo: does the login still succeed?
   - soju: do we get 906 (`downstream.go:1559-1564`)?
   - InspIRCd with services: does SASL end? (irc-go's comment)
10. A UTF-8 password ("pässwörd密码") logs in with SASL PLAIN on ergo
    (prototype payload `Z29vc2UAZ29vc2UAcMOkc3N3w7ZyZOWvhueggQ==`).
11. ergo login with SASL SCRAM-SHA-256 using `vendor/experiments/session/scram.ts`.
12. An AUTHENTICATE payload of exactly 400 base64 bytes followed by
    `AUTHENTICATE +` works on ergo and soju.
13. With no services linked, InspIRCd offers `sasl` with no value, or does
    not offer it (`inspircd/modules/sasl.cpp:86-104`).

Nicks and registration:

14. ergo sends 433/432 only after CAP END (`ergo/irc/handlers.go:2311-2320`).
15. ergo answers a nick longer than NICKLEN with 432 and does not truncate it.
16. InspIRCd: a second client takes the nick of a client still in CAP
    negotiation. Does the first get `NICK <UUID>` and `433 <old> :Nickname overruled.`?
17. soju sends 001 with the upstream's nick, not the NICK we sent.
18. Registration timeouts and texts:
    - ergo: `ERROR :Registration timeout: 1m0s` after 60 s.
    - soju: `:<server> ERROR :Connection registration timed out` after 30 s
      (an ERROR with a prefix).
    - InspIRCd: `ERROR :Closing link: (...) [Connection timeout]`.

Liveness, bans, errors:

19. soju sends no PING to an idle client for 5 minutes or more.
20. InspIRCd drops a client that answers its PING with something other
    than PONG. ergo counts any line as alive.
21. InspIRCd K-line: `465 :You're banned!`, then
    `ERROR :Closing link: (u@h) [K-lined: reason]`. ergo K-line:
    `ERROR :You are banned from this server (reason)` with no 465.
22. ergo's throttle text after many fast connects ("You have attempted to
    connect too many times...").

ISUPPORT, STS, TLS:

23. soju sends 005 again after the upstream connects, with `-TOKEN` lines,
    and its 005 targets `*` (`soju/xirc/genmsg.go:117`).
24. InspIRCd escapes `=` in a value as `\x3D` (set NETWORK to `a=b c`).
25. STS:
    - ergo with `sts.enabled`: the same `duration=..,port=..` value on
      plain and TLS.
    - InspIRCd: `port=` on plain, `duration=` on TLS only with a matching
      SNI.
26. Bun: `tls.connect({ host: "127.0.0.1" })` with no `servername` checks
    the certificate's IP SAN, and fails on a cert without one. This tests
    the L6 fix.
27. soju sends `CAP DEL sasl` before 001 when the network is set but the
    upstream is down.

---

## 6. Open questions

1. **432 at login: stop, or try a fallback nick?** I recommend stopping
   with the server's text. A user with an invalid nick in the config should
   fix the config. But a too-long nick could be cut to NICKLEN if honk
   knew NICKLEN. It does not know it before 001, unless the server has
   `draft/extended-isupport` or the value was cached from the last
   connection. Is a cached NICKLEN worth it?
2. **SASL failure: stop, or go on without login?** The default here is
   stop, like halloy, irssi, weechat and irc-go, and as honk does now.
   irc-framework and hexchat go on. Going on could leak the password to
   NickServ fallbacks and joins +r channels without an account. Keep stop.
   Should there be a per-server option?
3. **NickServ IDENTIFY.** If honk keeps it (README documents it), send it
   after 001 and only over TLS (honk L2). halloy sends it at 376/422
   (`client.rs:3608-3706`); hexchat also delays autojoin until identified.
   Should autojoin wait for the NickServ reply too? There is no standard
   reply; 900 is the best signal when the server sends it.
4. **What should the UI show for `waiting`?** goguma has a separate
   `synchronizing` state between 001 and the end of history. honk has
   missed.ts for this. Should the session expose it, or keep it in the app?
5. **ZNC:** does it rejoin by itself on reconnect, and does it send
   `znc.in/playback` in the same way? Needs a live ZNC (no ZNC source in
   vendor/).
6. **STS and `--no-tls`:** after a policy is stored, should
   `--no-tls` on the command line be refused with a message, or quietly
   upgraded? The spec says no user recourse (`sts.md`), so refuse with a
   clear message and tell the user how to clear the policy (delete the host
   from `sts.json`).
7. **Which networks with services break when CAP END comes before the
   SASL result?** If none do (claim 9), honk could pipeline and save one
   round trip. Today the safe choice is to wait.
