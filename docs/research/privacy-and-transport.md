# Privacy and transport security

Research notes, 2026-12-03. Every fact has a link or a honk `path:line` (as of `13a55ab`). Text marked **Recommendation** is advice, not fact.

The other clients were read from the clones in `vendor/clients/` and `vendor/servers/` (commit in each link), plus Quassel cloned at `c63fc1e`. The IRCv3 specs are from `vendor/specs/ircv3-specifications` at `9ff58d1`. The Bun tests ran on Bun 1.4.5 on macOS, against servers on 127.0.0.1 only. Their scripts are in the session scratchpad, `proxy-test/connect.ts` and `proxy-test/minver.ts`.

Many findings in `VULN-FINDINGS.md` and rows in `THREAT_MODEL.md` were written at `a3360a9`, and honk changed a lot since. Where this note says "fixed", it names the code that fixed it.

## Summary

1. honk already tells others less than any client we read. Its realname and username default to the nick, not to your OS login or full name. CTCP replies give only the honk version and UTC time. It sends no typing notices. DCC and image loads are off or wait for a click. irssi, WeeChat, HexChat and Quassel all send your OS user name or full name by default, and most answer CTCP TIME with your time zone.
2. Most of the transport findings are fixed. STS policies are saved (`src/index.tsx:169`, so F-007 is fixed). No password goes out without TLS to a public address unless you set `allowPlaintextPassword` (F-009 mostly fixed). honk never reads a config from the current folder (F-016 and F-031 fixed). A SASL failure stops honk, it does not fall back to NickServ or to no login. A TLS failure never falls back to plain text.
3. Four gaps are left. A clicked image preview goes straight from your machine, also when a proxy such as Tor is set. A clicked link opens in your normal browser, outside the proxy. The NickServ method sends the password to whoever holds the nick NickServ (F-030). A server password (PASS) still goes out before the CAP LS reply on a plain link to a private address or with `allowPlaintextPassword`.
4. SOCKS5 with remote DNS (`socks5h://`) and a Tor circuit per server already work, with no npm package (`src/irc/protocol/socks5.ts`, 287 lines). Bun can also do an HTTP CONNECT proxy the same way: a local test ran TLS 1.3 through one with `tls.connect({ socket })`. No IRC client we read ships an STS preload list, and Bun's TLS defaults (TLS 1.2 minimum, certificate checks on) need no new key.
5. **Recommendation:** fix the image preview leak first: send it through the proxy, as Halloy does, and refuse it with a `.onion` server. Then stop the NickServ password from going to an impostor, and hold PASS until the CAP LS reply on every plain link. Opt-in features come after: `linkCommand` (open links with a command you choose, such as Tor Browser) and `http://` proxies. See [Candidate changes](#candidate-changes).

## Contents

- [A. What honk tells others](#a-what-honk-tells-others)
- [IRCv3 specs on privacy](#ircv3-specs-on-privacy)
- [IP address and host name](#ip-address-and-host-name)
- [Logs at rest](#logs-at-rest)
- [B. Downgrade paths](#b-downgrade-paths)
- [TLS settings](#tls-settings)
- [C. Proxy and Tor](#c-proxy-and-tor)
- [Leaks around a proxy](#leaks-around-a-proxy)
- [Candidate changes](#candidate-changes)
- [Not verified](#not-verified)

## A. What honk tells others

### honk today

| What | honk sends | Where in the code |
|---|---|---|
| CTCP VERSION | `honk v0.2.0 - https://agustingianni.github.io/honk/` | `src/irc/ctcpReplies.ts:52` |
| CTCP CLIENTINFO | `ACTION CLIENTINFO PING TIME VERSION` | `src/irc/ctcpReplies.ts:53` |
| CTCP PING | the asker's own text, up to 300 bytes | `src/irc/ctcpReplies.ts:55` |
| CTCP TIME | UTC, such as `2026-12-01T14:03:22Z`; with `"ctcpTime": "local"`, your offset too | `src/irc/ctcpReplies.ts:56` |
| CTCP SOURCE, USERINFO, FINGER | no answer | `src/irc/ctcpReplies.ts:86-90` |
| username (ident) | `username` from the config, else the nick | `src/irc/protocol/session.ts:786`, `:1007` |
| realname | `realname` from the config, else the nick | `src/irc/protocol/session.ts:1008` |
| QUIT reason | `Leaving` | `src/irc/manager.ts:1476` |
| PART reason | none, unless you type one | `src/irc/protocol/session.ts:512-514` |
| Typing | nothing sent | README "What honk tells other people" |
| Read markers | `MARKREAD` to the server, only with `draft/read-marker` | `src/irc/readMarker.ts:11-13`, `src/irc/protocol/session.ts:208` |
| Image previews | nothing until you click; then your IP to the image host | `src/config.ts:389`, `src/images/fetchImage.ts:23-24` |
| DCC | off; with it on, your IP to the peer | `src/irc/dcc/settings.ts:5-6` |
| Away text | only what you type; with `draft/pre-away`, the last text goes out before `CAP END` | `src/irc/protocol/registration.ts:55-58` |

CTCP replies go only to a query sent to you in a DM, at most one every 2 seconds per server (`src/irc/ctcpReplies.ts:101-104`, `:128`). `"ctcpReplies": false` turns them all off (`src/config.ts:492-495`).

A clicked link goes to `/usr/bin/open` or `xdg-open` as one argument, and honk opens nothing over SSH or without a display (`src/openUrl.ts:50-66`). The browser then makes a fresh request, so there is no IRC Referer, but the site sees your IP address and the browser's own fingerprint. honk shows the link text as typed, but opens the normalized URL (`src/ui/format.tsx:139-143`), so an IDN look-alike host can differ from the host that sees your IP (F-019, still open).

Notifications are terminal escape sequences written to your own terminal (`src/notify.ts:58-80`). They send nothing over the network.

### Other clients, by default

| Client | username / realname | QUIT / PART | CTCP replies | Typing |
|---|---|---|---|---|
| honk | nick / nick | `Leaving` / none | VERSION (no OS), PING, TIME in UTC, CLIENTINFO | never sent |
| senpai | nick / nick ([doc][senpai-doc-names]) | none ([commands.go][senpai-quit]) | none: CTCPs other than ACTION are dropped ([app.go][senpai-ctcp]) | **sent**, `typings` defaults to true ([doc][senpai-doc-typing], [config.go][senpai-typing]) |
| gamja | nick / nick ([connect-form.js][gamja-user], [app.js][gamja-real]) | none | none: a CTCP only goes to the server buffer ([app.js][gamja-ctcp]) | not implemented (no match for "typing") |
| WeeChat | **OS login name** / OS login name ([irc-server.c][wc-user], [irc-server.c][wc-real]) | `WeeChat <version>` both ([irc-server.c][wc-defaults]) | CLIENTINFO, SOURCE, TIME with `%z` offset, VERSION ([irc-ctcp.c][wc-ctcp], [irc-config.c][wc-time]) | off: `enabled_self` defaults to off ([typing-config.c][wc-typing]) |
| irssi | **OS login name** / **OS full name** ([servers.c][irssi-names]) | `leaving` / none ([chat-commands.c][irssi-quit], [irc-commands.c][irssi-part]) | VERSION with **OS and CPU**, TIME in **local time**, PING, USERINFO, CLIENTINFO ([ctcp.c][irssi-ctcp], [misc.c][irssi-asctime]) | not built in |
| HexChat | **OS login name** / `realname` ([cfgfiles.c][hc-names]) | `Leaving` both ([cfgfiles.c][hc-quit]) | VERSION with **OS**, TIME in local time, PING ([ctcp.c][hc-version], [hexchat.c][hc-ctcpconf]) | not built in |
| Quassel | ident `quassel` / **OS full name** ([identity.cpp][q-real], [identity.cpp][q-defaults]) | project URL both ([identity.cpp][q-defaults]) | VERSION with build date, TIME **with offset**, PING, CLIENTINFO ([coresessioneventprocessor.cpp][q-ctcp]) | not checked |
| soju | realname from the account ([soju.1][soju-real]) | n/a | none: CTCP is only parsed, for ACTION in logs ([xirc.go][soju-ctcp]) | passes tags through |

So honk is already at the strict end. The one place where it tells more than senpai and gamja is CTCP VERSION and TIME, which [ADR 0007](../adr/0007-features-that-tell-others-about-you-are-off-by-default.md) allows on purpose.

### Read markers and typing are different kinds of leak

A read marker goes only to your own server or bouncer. The spec says "The read markers sent by a user MUST NOT be disclosed to other users by the server without an explicit opt-in" ([read-marker.md:30][v3-rm-30], also [:143][v3-rm-143]). So `MARKREAD` tells the server operator when you read a buffer, but not the other people in it. senpai and gamja send it too ([senpai session.go:584-585][senpai-markread], [gamja client.js:1096][gamja-markread]).

A typing notice goes to everyone in the channel or DM, as the client-only tag `+typing`:

```
@+typing=active TAGMSG #honk
```

## IRCv3 specs on privacy

- `+typing`: "Typing status indicators introduce additional privacy concerns ... Clients are recommended to provide appropriate privacy controls when enabling this feature" ([typing.md:50-54][v3-typing]).
- `draft/read-marker`: the server must not show your markers to others (see above).
- `message-tags`: "Client-only tags should be treated as untrusted data" ([message-tags.md:251-253][v3-tags-sec]). Servers may moderate or block them (`CLIENTTAGDENY`, [:215][v3-tags-deny]).
- `extended-monitor` has a "Privacy considerations" section: an observer can link two nicks of one user by comparing host and realname after a nick change, so "privacy conscious clients are advised to disconnect and re-connect ... to atomically update personal information" ([extended-monitor.md:41-57][v3-xmon]).
- `chathistory`: servers "MAY wish to disallow clients from querying the history of channels they are not joined to" ([chathistory.md:247][v3-ch]).
- `message-redaction`: an error on `REDACT` "may leak a message's existence to users who did not receive it" ([message-redaction.md:139-140][v3-redact]).
- `whox`: `255.255.255.255` stands for the IP "when the server refuses to disclose the IP address" ([whox.md:74-75][v3-whox]).
- `account-tag`, `bot-mode`: no privacy section. `account-tag` exists so a client can see the account of a sender without a query ([account-tag.md:40-47][v3-acct]). It tells others your account, not more than WHOIS does.

## IP address and host name

Without a cloak, others see your host or IP address in every JOIN, QUIT and WHOIS, such as `jsmith@10-10-32-1.res.dsl.example.com` ([Libera cloaks guide](https://libera.chat/guides/cloaks)).

- **Libera.Chat**: the cloak is `user/<account>`. It "will not appear if you are not identified". Without SASL, your real host can appear in a JOIN before the cloak is set. Libera "strongly recommends" SASL, which sets the cloak before anyone sees you, and suggests that the client disconnect when the login fails ([cloaks guide](https://libera.chat/guides/cloaks)). The same guide warns that link previews and DCC can show your IP.
- **OFTC**: the cloak is `<uuid>.user.oftc.net` or `<nick>.user.oftc.net`. You turn it on after identifying, with `/msg NickServ SET CLOAK ON` ([OFTC UserCloaks](https://www.oftc.net/UserCloaks/)). The page does not say whether it applies before the first JOIN.

honk already does what Libera asks: with `authMethod` `sasl`, `scram` or `saslExternal`, a failed login stops the connection (`src/irc/protocol/session.ts:1425`), so honk never joins channels unauthenticated and uncloaked. With the NickServ method, honk waits for 900 (logged in) for up to 10 seconds before `ready` (`src/irc/protocol/session.ts:1228-1235`); whether autojoin waits for it as well was not checked.

**DCC.** honk has DCC now (`src/irc/dcc/`), off by default (`src/irc/dcc/settings.ts:5-6`). `THREAT_MODEL.md` still says "there is no DCC code"; that row is out of date. With DCC on, each offer asks first and says the peer will see your IP (README "DCC").

**identd.** honk runs no identd. A server that asks port 113 gets no answer, so it shows the username with `~`, such as `~goose`. Over a proxy, the server asks the proxy's exit, not you.

## Logs at rest

honk keeps a log in SQLite, file mode 0600 in a 0700 folder. Chat lines are kept forever and joins, parts and quits for 30 days (`src/log/log.ts:68-73`). A NickServ login is stored as `IDENTIFY (hidden)` (`src/log/log.ts:459`), so F-002 is fixed. The text of a redacted line stays on disk: `applyRedact` only sets `redacted_at` and `redacted_by` (`src/log/log.ts:1015-1022`). That is F-010, still open. `THREAT_MODEL.md` lists the kept text as a control against history rewrites (T11), so it is a trade-off, not a plain bug. There is no log encryption.

| Client | Logging by default | Retention | File mode | Encryption |
|---|---|---|---|---|
| honk | on, SQLite | chat forever, events 30 days | 0600 | none |
| WeeChat | on, `logger.file.auto_log` ([logger-config.c][wc-autolog]) | no time limit; rotation by size only ([logger-config.c][wc-rotation]) | not checked | none found |
| irssi | off, `autolog` false ([fe-log.c][irssi-autolog]) | no limit | 600 ([log.c][irssi-mode]) | none found |
| HexChat | on, `irc_logging = 1` ([cfgfiles.c][hc-log]) | no limit | 0644 ([text.c][hc-mode]) | none found |
| Quassel | the core keeps all backlog in SQLite or PostgreSQL | no time-based delete: the SQL deletes only by buffer, network or user ([SQL folder][q-sql]) | n/a | none found |

**Recommendation:** no change to retention defaults. honk is already the only one with a time limit on events. Log encryption would need a key at every start; at-rest protection is better left to disk encryption.

## B. Downgrade paths

| Path | honk today | Spec | Others |
|---|---|---|---|
| TLS off by default | TLS on every port except 6667 (`src/connectTarget.ts:250-253`) | STS spec allows a "user-declared" policy ([sts.md:159-161][v3-sts-user]) | WeeChat, senpai, Quassel: TLS on by default ([irc-server.c][wc-defaults], [senpai doc][senpai-doc-tls], [network.h][q-ssl]) |
| STS strip on first connect | only possible with `tls: false` or port 6667; honk then holds the password until CAP LS (`src/irc/protocol/registration.ts:370-375`) | "bootstrap MITM", mitigated by user-declared and preloaded policies ([sts.md:117-123][v3-sts-strip]) | |
| STS not saved | **fixed**: `fileStsStore` is wired (`src/index.tsx:169`); capped at one year (`src/irc/protocol/registration.ts:160`); refreshed while connected (`src/irc/protocol/session.ts:144-156`, `:1128`) | clients MUST store and reschedule on disconnect ([sts.md:53][v3-sts-53], [:108-113][v3-sts-resched]) | Of 11 vendored clients, only The Lounge and girc have STS code; The Lounge stores it ([sts.ts][tl-sts]) |
| STS preload list | none | providers list only hosts with `preload` ([sts.md:83-93][v3-sts-preload]) | none ships one; girc only reads the key ([cap.go:264-267][girc-preload]) |
| Plain fallback after TLS failure | never; a plain probe only says "no TLS" and stops (`src/irc/protocol/session.ts:901-903`) | STS: "no immediate user recourse" ([sts.md:153-157][v3-sts-recourse]) | |
| STARTTLS strip | honk has no STARTTLS | the `tls` cap is in `deprecated/` and marked `deprecated: true` ([tls.md][v3-tls]); STS "is incompatible with servers that offer secure connections only via STARTTLS" ([sts.md:207][v3-sts-starttls]) | |
| PASS before CAP | on a public plain link, nothing secret goes before the CAP LS reply (`src/irc/protocol/registration.ts:238-241`). With `allowPlaintextPassword`, or a private address, PASS still goes at once | the PASS command must come before NICK/USER ([modern IRC][mirc-pass]) | |
| SASL over plain text | held as above (`src/irc/protocol/session.ts:761-767`, `:912-913`) | RFC 4616: PLAIN "should not be used without adequate data security protection" ([RFC 4616 section 5][rfc4616]); the IRCv3 SASL specs say nothing about TLS | |
| SCRAM -> PLAIN | `"sasl"` tries SCRAM-SHA-512, SCRAM-SHA-256, then PLAIN after a 904, never after the server's SCRAM proof (`src/irc/protocol/registration.ts:274-283`, `src/irc/protocol/session.ts:803-809`). `"scram"` never sends PLAIN | | WeeChat defaults to `plain` ([irc-server.c][wc-defaults]) |
| NickServ after SASL fails | never; a SASL failure is fatal and stops retries (`src/irc/protocol/session.ts:1425`) | servers MAY disconnect after a failure ([sasl-3.2.md:67-69][v3-sasl32]) | |
| SASL required | always, for the SASL methods | Libera suggests disconnecting on failure ([cloaks guide](https://libera.chat/guides/cloaks)) | WeeChat `sasl_fail` = `reconnect` ([irc-server.c][wc-defaults]); irssi `sasl_disconnect_on_failure` = true ([sasl.c][irssi-sasl]); senpai ends registration and goes on ([session.go:858-861][senpai-sasl]) |

Notes on the rows:

- A SCRAM -> PLAIN downgrade needs the server itself, since TLS stops a man in the middle. A hostile server can also just list only PLAIN. `"authMethod": "scram"` is the opt-out, and it exists. No change.
- An STS preload list would mean shipping and updating a host list with each release, and the spec warns that "Clients using preload lists SHOULD consider how their release cycle compares to any duration requirements" ([sts.md:93][v3-sts-preload]). honk's TLS-by-default already acts as a user-declared policy for every host. **Recommendation:** no preload list.
- **F-009, what is left.** `start()` sends `PASS` with `CAP LS` when there is no hold (`src/irc/protocol/registration.ts:238-241`). On a plain link to a private address, or with `allowPlaintextPassword`, a server that would offer an STS upgrade gets the password first:

  ```
  C: CAP LS 302
  C: PASS goose/libera:hunter2      <- already on the wire
  S: CAP * LS :sts=port=6697 ...
  ```

  Waiting for the CAP LS reply costs one round trip on plain links only.

- **F-030** is **fixed** (#513). `identify()` sends `WHOIS NickServ` first, and `IDENTIFY` goes only when the reply has a 313 ("is a Network Service" on Solanum with Atheme, "is a network service" on ergo and InspIRCd) or ngIRCd's 310 ("is an IRC service"). Atheme sets user mode `H` on its clients on UnrealIRCd, and on InspIRCd with hideoper, which hides the 313: there the NickServ method no longer logs in, and SASL is the way. Otherwise *status says why the password was not sent (`nickservReply` in `src/irc/protocol/session.ts`).

## TLS settings

honk passes host, port, SNI, and an optional `ca`, client certificate and pin to `tls.connect`, and nothing else (`src/irc/protocol/transport.ts:208-235`, `:288-299`). It has no key for TLS version, ciphers, or "verify off".

Bun's defaults, printed and tested on Bun 1.4.5:

```
$ bun -e "import tls from 'node:tls'; console.log(tls.DEFAULT_MIN_VERSION, tls.DEFAULT_MAX_VERSION)"
TLSv1.2 TLSv1.3

default options, unknown CA     -> error DEPTH_ZERO_SELF_SIGNED_CERT
ca given, default min           -> connected TLSv1.2 authorized: true
ca given, minVersion TLSv1.3    -> error ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION   (server capped at TLS 1.2)
```

So certificates are checked by default and TLS 1.0 and 1.1 are refused, as in Node ([Node tls docs](https://nodejs.org/api/tls.html#tlsdefault_min_version)). `minVersion` works if it is ever wanted.

| Client | Min version / ciphers | Verify off | Client cert (CertFP, EXTERNAL) | Custom CA |
|---|---|---|---|---|
| honk | Bun default | no switch (pin with `tlsFingerprint`) | `tlsCert`, `tlsKey`, `saslExternal` | not exposed (`Target.ca` exists) |
| WeeChat | `tls_priorities` = `NORMAL` (GnuTLS string), `tls_dhkey_size` | `tls_verify` ([irc-server.c][wc-defaults]) | `tls_cert` | global CA file |
| irssi | `-tls_ciphers` ([network-openssl.c][irssi-ciphers]) | `-notls_verify`, verify on by default ([session.c][irssi-verify]) | `-tls_cert`, `-tls_pkey` | `-tls_cafile`, `-tls_capath` |
| HexChat | not exposed | per network "accept invalid certificate"; the error line then ends with "-- Ignored" ([server.c][hc-verify]) | yes | no |
| senpai | Go default | `ircs+insecure://` ([doc][senpai-doc-tls]) | not checked | no |
| Quassel | not checked | `sslVerify`, on by default ([network.h][q-ssl]) | yes | not checked |

See [self-signed-certificates.md](self-signed-certificates.md) for pins and per-server CAs. **Recommendation:** add no TLS version or cipher keys. Bun's defaults are the ones a user would pick, and every extra knob is a way to weaken a link by mistake.

## C. Proxy and Tor

### What honk has

honk has SOCKS5 since `b4534ef` (#456), with its own client (`src/irc/protocol/socks5.ts`):

```json
{
  "proxy": "socks5h://127.0.0.1:9050",
  "servers": [
    { "id": "libera", "host": "palladium.libera.chat", "port": 6697, "nick": "goose",
      "authMethod": "saslExternal", "tlsCert": "~/.config/honk/libera.pem", "tlsKey": "~/.config/honk/libera.key" }
  ]
}
```

- `socks5h://` sends the host name to the proxy (ATYP 3), so your DNS server never sees it. `socks5://` looks the name up locally (`src/irc/protocol/socks5.ts:7-9`). A `.onion` host with `socks5://` is a config error (`src/irc/protocol/socks5.ts:99-102`, `src/config.ts:573-576`).
- Each server gets its own SOCKS user name, such as `honk-libera` (`src/irc/protocol/socks5.ts:84-91`). Tor's `IsolateSOCKSAuth` is "On by default": it does not "share circuits with streams for which different SOCKS authentication was provided" ([tor manual](https://2019.www.torproject.org/docs/tor-manual.html.en)). So the Tor exit can't link your nick on Libera to your nick on OFTC.
- TLS runs end to end over the proxied socket (`src/irc/protocol/transport.ts:234`), and a proxy error never falls back to a direct connection (`src/irc/protocol/transport.ts:205-206`).
- Through a proxy, the server's address counts as public, so a password without TLS needs `allowPlaintextPassword` (README "Proxy and Tor").
- Only `socks5` and `socks5h` URLs are accepted; `http://` is refused (`src/irc/protocol/socks5.ts:57`).

### Other clients

| Client | SOCKS5 | Remote DNS | HTTP CONNECT | Config |
|---|---|---|---|---|
| WeeChat | yes | always: it sends a domain name, ATYP 3 ([core-network.c:712][wc-socks]) | yes ([core-proxy.h][wc-proxytypes]) | `/proxy add tor socks5 127.0.0.1 9050`, then `irc.server.<name>.proxy` |
| HexChat | yes | yes: it resolves locally only for SOCKS4 and MS Proxy ([server.c:1462-1472][hc-socksdns]) | yes ([server.c:1335-1347][hc-proxytypes]) | `net_proxy_type`, `net_proxy_host`, `net_proxy_port`, global |
| irssi | no | n/a | a raw string: `proxy_string` = `CONNECT %s %d` ([servers-setup.c][irssi-proxy]) | `use_proxy`, `proxy_address`, `proxy_port` |
| senpai | from the environment (`ALL_PROXY`) through Go's `x/net/proxy` ([app.go:544][senpai-proxy]) | not verified | not verified | environment only |
| Quassel | yes; `Socks5Proxy` is the default proxy type ([network.h:132][q-ssl]) | not checked | yes (Qt `HttpProxy`) | per network |
| Halloy | yes | not checked | yes ([proxy.md][hl-proxy]) | `[proxy.socks5]`, `[proxy.http]`, `[proxy.tor]` (built-in Arti) |

### Tor on Libera and OFTC

- **Libera.Chat**: the onion is `libera75jm6of4wxpxt4aynol3xjmbtxgfyjpu34ss4d7r7q2v5zrpyd.onion`, used through `MapAddress palladium.libera.chat ...`. It "requires public-key SASL authentication using either the EXTERNAL or ECDSA-NIST256P-CHALLENGE" mechanism, "but not PLAIN" ([Libera connect guide](https://libera.chat/guides/connect)). honk supports EXTERNAL, not ECDSA-NIST256P-CHALLENGE (`src/irc/protocol/sasl.ts:1-6`).
- **OFTC**: `ircs://oftcnet6xg6roj6d7id4y4cu6dchysacqj2ldgea73qzdagufflqxrid.onion:6697`, or `irc.oftc.net:6697` through Tor. "OFTC does not require users to first connect in the clear and register with services". OFTC may refuse new Tor connections during abuse, and channels may block Tor ([OFTC Tor page](https://www.oftc.net/Tor/)). OFTC's CertFP page describes NickServ identifying a matching client certificate on connect, and does not mention SASL ([OFTC CertFP](https://www.oftc.net/NickServ/CertFP/)).

### TLS to an onion

Libera's onion serves the certificate of `palladium.libera.chat`. honk has two answers, both documented: Tor's `MapAddress` (README "A network's onion"), or `tlsServerName` (`5ae5c56`, #505), which checks the certificate against another name:

```json
{ "id": "libera", "host": "libera75jm6of4wxpxt4aynol3xjmbtxgfyjpu34ss4d7r7q2v5zrpyd.onion",
  "port": 6697, "tlsServerName": "palladium.libera.chat", "proxy": "socks5h://127.0.0.1:9050" }
```

An onion with a self-signed certificate works with `tlsFingerprint`.

### DNS leaks

With `socks5h://`, no IRC host name reaches your DNS server. Tor's `SafeSocks` option rejects clients "that only provide an IP address, meaning the application is doing a DNS resolve first" ([tor manual](https://2019.www.torproject.org/docs/tor-manual.html.en)); honk with `socks5h://` passes it. The leaks left are outside the IRC link, below.

### Bun: SOCKS5 and HTTP CONNECT

honk's SOCKS5 already does what question 9 asks: connect a `net.Socket` to the proxy, run the handshake, then `tls.connect({ ...tlsOptions, socket: raw })` (`src/irc/protocol/transport.ts:216-234`). It is tested against a fake SOCKS5 server (`src/irc/protocol/fakeSocks5.ts`, `src/irc/protocol/socks5.test.ts`, `src/irc/proxy.test.ts`).

HTTP CONNECT works the same way. A local test (`proxy-test/connect.ts`) ran a TLS server, a CONNECT proxy and a client on 127.0.0.1:

```
proxy got: "CONNECT img.test:51511 HTTP/1.1"
client got: "HTTP/1.1 200 Connection established"
authorized: true protocol: TLSv1.3
line: :img.test NOTICE * :hello over TLS TLSv1.3
```

The client side is about 30 lines: write `CONNECT host:port HTTP/1.1`, an optional `Proxy-Authorization: Basic ...`, read until `\r\n\r\n`, check for status 200, then hand the socket on.

Bun's `fetch()` has a `proxy` option, and with none it reads `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` (`node_modules/bun-types/bun.d.ts:9056-9062`). Its docs show only `http://` and `https://` proxy URLs; whether it takes `socks5h://` is not verified.

**Dependencies.** honk has three runtime dependencies, all UI (`package.json`). `bunfig.toml` holds every install back 7 days (`minimumReleaseAge = 604800`) and turns off auto-install. A proxy package (`socks`, `proxy-agent`) would add code to the network path for something honk already does in under 300 lines. **Recommendation:** keep writing it in-house.

## Leaks around a proxy

| Leak | With a proxy set, today | Where |
|---|---|---|
| Update check | off: "a proxy is set, and the check would not go through it" | `src/updateCheck.ts:65`, `src/index.tsx:260-261` |
| Image preview (after a click) | **direct** from your machine, with local DNS (`node:http` with its own `lookup`) | `src/images/fetchImage.ts:1-24`, README "Proxy and Tor" |
| Clicked link | your normal browser, outside the proxy, unless `linkCommand` names another (#515) | `src/openUrl.ts` (linkOpener) |
| DCC (off by default) | direct; an offer through a proxy is passive and names no address | README "Proxy and Tor" |
| CTCP VERSION | sent through the proxy, tells the honk version | `src/irc/ctcpReplies.ts:52` |
| Notifications | local terminal only | `src/notify.ts` |

Halloy's rule is the closest prior art: "Preview requests will be routed through the same proxy that the corresponding message is routed through ... Except for the Tor proxy; when utilizing the Tor proxy preview requests are disabled", and its update check uses the default proxy ([proxy.md:5-7][hl-proxy], [check-for-update-on-launch.md:14][hl-update]).

**Recommendations:**

- **Image previews** should go through the server's proxy, with `socks5h` so the image host name is looked up by the proxy. The address checks in `fetchImage.ts` run on the resolved address, which honk no longer sees through `socks5h`; the proxy then decides where the request goes. For a `.onion` server, previews should stay off, as in Halloy: a Tor user did not choose to fetch from the clear web.
- **Links** can't be forced through the proxy, since the browser is a separate program. A key that names the command to open links with (Tor Browser, `torsocks`, or nothing) gives the user the choice.
- **Update check**: leave it off with a proxy. Running it through Tor would tell GitHub when a honk user starts, from an exit, and `honk upgrade` still works by hand.
- **CTCP VERSION** over Tor tells a little. ADR 0007 keeps it on by default, and `"ctcpReplies": false` turns it off. A line in the README "Proxy and Tor" section that suggests it is enough.

## Candidate changes

Ranked, most important first. Fixes are on by default and add no key. Features are off by default, one key each, per ADR 0007.

### Fixes

1. **`fix: load image previews through the proxy, and never for a .onion server`**
   - Problem: with `proxy` set, a clicked preview goes straight from your machine and looks up the host with your DNS. A Tor user who clicks shows the image host their real IP.
   - Key: none; it follows the server's `proxy`. With a `.onion` host, the preview line says previews are off for this server.
   - Cost: the preview connects through SOCKS5 (reuse `socks5Connect`), so it is slower over Tor. The private-address check moves from honk's own DNS answer to the proxy.
   - Relates to: [Leaks around a proxy](#leaks-around-a-proxy), Libera cloaks guide warning.

2. **`fix: send your NickServ password only to the network's services`**
   - Problem: F-030. `PRIVMSG NickServ :IDENTIFY ...` goes to whoever holds the nick, for example during a services outage.
   - Key: none. One way: send IDENTIFY only after a NOTICE from `NickServ` whose host is the server's services host, or after a WHOIS that shows NickServ as a service. Which check works on Atheme, Anope and OFTC's services needs the lab (`vendor/lab/`).
   - Cost: up to one round trip before IDENTIFY; on a network where the check can't pass, the login waits and then says why.
   - Relates to: F-030, [B. Downgrade paths](#b-downgrade-paths).

3. **`fix: wait for the server's CAP LS reply before sending a server password on a plain link`**
   - Problem: the rest of F-009. With `allowPlaintextPassword`, or a private address, PASS goes out before honk knows whether the server offers an STS upgrade.
   - Key: none.
   - Cost: one round trip at login, on plain links only. A server without CAP answers 421 or nothing, which the hold already handles (`src/irc/protocol/registration.ts:370-375`).
   - Relates to: F-009.

### Opt-in features

4. **`feat: open links with a command you choose, such as Tor Browser`**
   - Problem: a clicked link opens in your normal browser, outside the proxy, and shows your IP to the site.
   - Key: `"linkCommand": ["open", "-a", "Tor Browser"]`, default unset (honk uses `open` or `xdg-open` as today). `"linkCommand": false` opens nothing on click.
   - Cost: one more place where honk runs a program from the config. The URL still passes `safeLinkUrl` and goes as one argument.
   - Relates to: [Leaks around a proxy](#leaks-around-a-proxy), F-019.

5. **`feat: connect through an HTTP proxy with http:// in proxy`**
   - Problem: some networks allow only an HTTP proxy. WeeChat, HexChat, irssi and Halloy support one.
   - Key: no new key; `proxy` also takes `http://user:pass@host:port`. Off unless set.
   - Cost: about 30 lines and a fake CONNECT proxy for tests. The proxy always sees the host name, like `socks5h`. No per-server circuit, since this is not Tor.
   - Relates to: [Bun: SOCKS5 and HTTP CONNECT](#bun-socks5-and-http-connect).

6. **`feat: drop the text of a deleted message from the log`**
   - Problem: F-010. A REDACT keeps the text on disk forever.
   - Key: `"logs": { "keepDeletedText": false }`; default `true`, so honk keeps today's record (THREAT_MODEL T11).
   - Cost: with it off, you can no longer see what was deleted, and a hostile REDACT erases a line for good.
   - Relates to: F-010, [Logs at rest](#logs-at-rest).

7. **`feat: log in with ECDSA-NIST256P-CHALLENGE`** (only if someone asks)
   - Problem: Libera's onion takes EXTERNAL or ECDSA-NIST256P-CHALLENGE. honk has EXTERNAL, which is enough today.
   - Key: `"authMethod": "ecdsa"` with `"saslKey"`.
   - Cost: a second key file format to support.

Not proposed: an STS preload list, TLS version or cipher keys, a switch to turn certificate checks off, log encryption, and the update check through the proxy. The reasons are in the sections above.

**Docs only** (no changelog line): update `THREAT_MODEL.md`, which still says "no STARTTLS, no proxy, no per-server CA or pin", "there is no DCC code", and calls `fileStsStore` unwired; mark F-002, F-007, F-016 and F-031 as fixed in `VULN-FINDINGS.md`; in README "Proxy and Tor", suggest `"ctcpReplies": false` for Tor users.

## Not verified

- Whether honk's autojoin waits for NickServ's 900 before JOIN.
- senpai: whether Go's `x/net/proxy` from `ALL_PROXY` sends the host name to the proxy, and whether it supports HTTP proxies.
- Quassel: how its SOCKS5 resolves names, its TLS version settings, and whether it has typing notices.
- WeeChat: the file mode of its log files.
- OFTC: whether it offers SASL at all, and whether its cloak applies before the first JOIN.
- Bun `fetch()`: whether its `proxy` option takes `socks5h://`.
- Which services check (NOTICE host, WHOIS, a services alias) works on every lab network, for candidate 2.

[senpai-doc-names]: https://github.com/delthas/senpai/blob/7a4cc472922d/doc/senpai.5.scd#L34-L41
[senpai-doc-typing]: https://github.com/delthas/senpai/blob/7a4cc472922d/doc/senpai.5.scd#L125-L127
[senpai-doc-tls]: https://github.com/delthas/senpai/blob/7a4cc472922d/doc/senpai.5.scd#L16-L28
[senpai-typing]: https://github.com/delthas/senpai/blob/7a4cc472922d/config.go#L148
[senpai-quit]: https://github.com/delthas/senpai/blob/7a4cc472922d/commands.go#L692-L698
[senpai-ctcp]: https://github.com/delthas/senpai/blob/7a4cc472922d/app.go#L2350-L2358
[senpai-markread]: https://github.com/delthas/senpai/blob/7a4cc472922d/irc/session.go#L584-L585
[senpai-sasl]: https://github.com/delthas/senpai/blob/7a4cc472922d/irc/session.go#L858-L861
[senpai-proxy]: https://github.com/delthas/senpai/blob/7a4cc472922d/app.go#L544
[gamja-user]: https://codeberg.org/emersion/gamja/src/commit/59ed8b13efad/components/connect-form.js#L61
[gamja-real]: https://codeberg.org/emersion/gamja/src/commit/59ed8b13efad/components/app.js#L119-L120
[gamja-ctcp]: https://codeberg.org/emersion/gamja/src/commit/59ed8b13efad/components/app.js#L1026-L1040
[gamja-markread]: https://codeberg.org/emersion/gamja/src/commit/59ed8b13efad/lib/client.js#L1096
[wc-defaults]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/irc/irc-server.c#L72-L116
[wc-user]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/irc/irc-server.c#L401
[wc-real]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/irc/irc-server.c#L4685-L4696
[wc-ctcp]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/irc/irc-ctcp.c#L33-L39
[wc-time]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/irc/irc-config.c#L3306-L3312
[wc-typing]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/typing/typing-config.c#L160-L172
[wc-autolog]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/logger/logger-config.c#L553-L558
[wc-rotation]: https://github.com/weechat/weechat/blob/243613caadb2/src/plugins/logger/logger-config.c#L56-L57
[wc-socks]: https://github.com/weechat/weechat/blob/243613caadb2/src/core/core-network.c#L712
[wc-proxytypes]: https://github.com/weechat/weechat/blob/243613caadb2/src/core/core-proxy.h#L26-L28
[irssi-names]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/core/servers.c#L415-L428
[irssi-quit]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/core/chat-commands.c#L468
[irssi-part]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/irc/core/irc-commands.c#L970
[irssi-ctcp]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/irc/core/ctcp.c#L175-L188
[irssi-asctime]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/core/misc.c#L582-L592
[irssi-sasl]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/irc/core/sasl.c#L412
[irssi-verify]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/core/session.c#L277
[irssi-ciphers]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/core/network-openssl.c#L457-L479
[irssi-proxy]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/core/servers-setup.c#L778-L783
[irssi-autolog]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/fe-common/core/fe-log.c#L751
[irssi-mode]: https://github.com/irssi/irssi/blob/43f1727ef9fe/src/core/log.c#L36
[hc-names]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/cfgfiles.c#L724-L735
[hc-quit]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/cfgfiles.c#L882-L883
[hc-version]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/ctcp.c#L136-L145
[hc-ctcpconf]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/hexchat.c#L722-L724
[hc-log]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/cfgfiles.c#L785
[hc-mode]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/text.c#L570
[hc-verify]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/server.c#L620-L645
[hc-socksdns]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/server.c#L1462-L1472
[hc-proxytypes]: https://github.com/hexchat/hexchat/blob/b544ac3350e8/src/common/server.c#L1335-L1347
[q-real]: https://github.com/quassel/quassel/blob/c63fc1eecc4a/src/common/identity.cpp#L139-L157
[q-defaults]: https://github.com/quassel/quassel/blob/c63fc1eecc4a/src/common/identity.cpp#L167-L189
[q-ctcp]: https://github.com/quassel/quassel/blob/c63fc1eecc4a/src/core/coresessioneventprocessor.cpp#L1654-L1679
[q-ssl]: https://github.com/quassel/quassel/blob/c63fc1eecc4a/src/common/network.h#L127-L132
[q-sql]: https://github.com/quassel/quassel/tree/c63fc1eecc4a/src/core/SQL/SQLite
[soju-real]: https://github.com/emersion/soju/blob/8bff925bd7b9/doc/soju.1.scd#L350-L352
[soju-ctcp]: https://github.com/emersion/soju/blob/8bff925bd7b9/xirc/xirc.go#L56-L58
[hl-proxy]: https://github.com/squidowl/halloy/blob/ac6f34749562/docs/configuration/proxy.md
[hl-update]: https://github.com/squidowl/halloy/blob/ac6f34749562/docs/configuration/check-for-update-on-launch.md#L14
[tl-sts]: https://github.com/thelounge/thelounge/blob/70db8bcb6faf/server/plugins/sts.ts#L62-L67
[girc-preload]: https://github.com/lrstanley/girc/blob/806817998f37/cap.go#L264-L267
[v3-rm-30]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/read-marker.md#L30
[v3-rm-143]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/read-marker.md#L143
[v3-typing]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/client-tags/typing.md#L50-L54
[v3-tags-sec]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/message-tags.md#L251-L253
[v3-tags-deny]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/message-tags.md#L215
[v3-xmon]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/extended-monitor.md#L41-L57
[v3-ch]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/chathistory.md#L247
[v3-redact]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/message-redaction.md#L139-L140
[v3-whox]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/whox.md#L74-L75
[v3-acct]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/account-tag.md#L40-L47
[v3-sts-53]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sts.md#L53
[v3-sts-resched]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sts.md#L108-L113
[v3-sts-preload]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sts.md#L83-L93
[v3-sts-strip]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sts.md#L117-L123
[v3-sts-recourse]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sts.md#L153-L157
[v3-sts-user]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sts.md#L159-L161
[v3-sts-starttls]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sts.md#L201-L207
[v3-tls]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/deprecated/tls.md
[v3-sasl32]: https://github.com/ircv3/ircv3-specifications/blob/9ff58d1342af/extensions/sasl-3.2.md#L67-L69
[mirc-pass]: https://modern.ircdocs.horse/#pass-message
[rfc4616]: https://www.rfc-editor.org/rfc/rfc4616#section-5
