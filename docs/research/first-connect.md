# Making the first connection to a new server easy

Research notes, 2026-11-30. Every fact has a link. Text marked
**Recommendation** is advice, not fact.

The example user has never used IRC. They read the OverTheWire chat page and
want to talk about the wargames in `#wargames`. Network tests were run from a
Mac on 2026-11-30 with a small Python script (CAP LS, NICK, USER, then the
replies up to the MOTD) and with Bun's `node:tls`.

## Summary

1. honk already does the hard parts for a user who types only a host:
   `/connect ircs.overthewire.org` uses TLS on 6697, picks `$USER` as the nick,
   adds `_` when the nick is taken, follows STS, and names the server by its
   ISUPPORT `NETWORK` ("OverTheWire"). The friction is in what people copy from
   web pages. The OverTheWire page says `/connect -ssl ircs.overthewire.org 6697`
   (irssi syntax), and honk reads `-ssl` as the host. An `ircs://` URL gets
   "Invalid port". There is no way to give a channel to `/connect`.
2. Clients split into two groups. Form clients (HexChat, Textual, Quassel,
   The Lounge, KiwiIRC, gamja) show a host, a nick and a channel field with
   values filled in. Command clients (irssi, WeeChat, Halloy, senpai) show a
   command or a config file. senpai is the one terminal client with a first-run
   assistant: it asks five questions and writes the config.
3. Nobody falls back from TLS to plain text by themselves, and the specs say
   not to: the IRC URL draft forbids it for `ircs`, and the STS spec calls the
   first plain-text connection open to a man-in-the-middle. Libera and
   OverTheWire do not offer STS at all, so STS does not help them.
4. Every client handles 433 during registration without asking the user. They
   differ only in the new nick: `nick_` (irssi, senpai, honk), a random digit
   (The Lounge), a number 1 to 99 (KiwiIRC), a list of alternatives (HexChat,
   WeeChat, Halloy). gamja is the exception: it disconnects.
5. `draft/account-registration` lets a client offer a "register" button. gamja
   does this. Few networks offer it: Ergo does, Libera and OverTheWire do not.
   OverTheWire's services send a NickServ notice instead.
6. Clients that add a server at runtime almost all keep it: WeeChat and irssi
   save it with their whole config, The Lounge saves it in the user's file,
   Quassel in its core, gamja on the bouncer. Halloy keeps a server from an
   `ircs://` link only in memory, as honk does with `/connect`.
7. Built-in network lists go stale. Quassel still lists Freenode; irssi and
   Quassel list hosts that no longer resolve; the HexChat repository is archived.
8. `irc://` and `ircs://` URLs come from drafts that expired in 1996 and 2004,
   but most clients accept them, and Halloy, Textual, HexChat, senpai, gamja and
   The Lounge register as handlers. Libera's connect page has one `ircs://` link;
   OverTheWire's has none.
9. **Recommendation:** accept the forms people paste (`-ssl`, `-tls`, `ircs://`,
   `host/port`), take channels in `/connect`, explain a failed TLS connection
   with the exact plain-text command instead of falling back, word the nick
   error for a server that is not in the config, and remember servers added at
   runtime in honk's state directory, which keeps the rule that honk never
   edits the config. Do not ship a network list.

## Contents

- [What happens today in honk](#what-happens-today-in-honk)
- [The OverTheWire server](#the-overthewire-server)
- [What other clients show first](#what-other-clients-show-first)
- [What can be detected](#what-can-be-detected)
- [Keeping a server added at runtime](#keeping-a-server-added-at-runtime)
- [Built-in network lists](#built-in-network-lists)
- [irc and ircs URLs](#irc-and-ircs-urls)
- [Recommendations for honk](#recommendations-for-honk)

## What happens today in honk

Checked against the code on branch `channel-list-cleanup`, 2026-11-30.

- With no servers, `*status` shows "Welcome to honk, a terminal IRC client.",
  "Connect to a server with: /connect irc.libera.chat 6697 yournick", a line
  about `honk.json`, and "To look around without connecting anywhere, type
  /demo." (`initWelcome` in `src/irc/manager.ts`).
- `/connect <host> [port|+tlsport] [nick]` (`src/irc/slashCommands.ts`,
  `src/irc/commands.ts`). No port means 6697 with TLS. Port 6697 is TLS, any
  other port is plain text unless written `+port` (`parsePortArg` in
  `src/config.ts`). `host:port` also works. The nick defaults to the current
  server's nick, then `$USER`, then `guest` (`defaultNick`).
- The arguments are split on spaces and read by position, so flags are not
  known. `/connect -ssl ircs.overthewire.org 6697` takes `-ssl` as the host and
  `ircs.overthewire.org` as the nick.
- A server added with `/connect` is not saved. A server closed in this run
  comes back with its settings on the next `/connect` to the same host
  (`reopenServer`). honk keeps STS policies in `~/.local/state/honk/sts.json`
  and pins in `~/.local/state/honk/state.json`, and "never edits your config"
  (README.md, "Pinned rows" and "Configuration").
- The Ctrl+K omnibox item "Server: Connect to a New Server..." only fills
  `/connect ` into the input (`src/ui/Omnibox.tsx`).
- 433, 436 or 437 during registration: honk tries `nick_`, `nick__`,
  `nick___` (3 tries, `NICK_RETRIES` in `src/irc/protocol/registration.ts`),
  and shows "Nick goose is not available, trying goose_..." in `*status`
  (`onNickRetry` in `src/irc/manager.ts`). If NICKLEN makes `_` too long, it
  keeps the length: `goose` -> `goos_` -> `goo__`. After 3 tries it stops with
  "The server refused the nick goose___. honk stopped reconnecting. Set another
  nick in your config, then type /connect." (`describeEnd` in
  `src/irc/replies.ts`). For a server added with `/connect` there is no config
  to edit.
- ISUPPORT `NETWORK` replaces the server's name in the UI and in the log
  (`onIsupport` in `src/irc/manager.ts`).
- A rejected certificate is fatal: "The TLS certificate of host:6697 was
  rejected: it is for a different host name. honk stopped reconnecting. Check
  the host and port, then type /connect." Every other socket error, including
  `ECONNREFUSED`, `ENOTFOUND`, a timeout, and a TLS error that is not about the
  certificate, backs off and retries (`src/irc/protocol/session.ts`,
  `isCertError` in `src/irc/protocol/transport.ts`). A refused connection
  shows "host:6697 refused the connection. Check the host and port." honk never
  tries another port or plain text by itself.

## The OverTheWire server

The OverTheWire chat page lists two hosts: `ircs.overthewire.org` port 6697
"with SSL" and `irc.overthewire.org` port 6667 without encryption, the channels
`#wargames` and `#social`, a Discord invite, the command
`/msg nickserv register mypassword my@email.whatever` (Cloudflare hides the
address in the page source), `/msg nickserv identify mypassword`, and the command
`/connect -ssl ircs.overthewire.org 6697`
(https://overthewire.org/information/chat.html). It names no client, and
`-ssl` is irssi syntax.

What the server did on 2026-11-30:

| What was typed or tried | Result |
|---|---|
| `ircs.overthewire.org:6697`, TLS | TLS 1.3, certificate for `ircs.overthewire.org`. `CAP LS`: `inspircd.org/poison inspircd.org/standard-replies multi-prefix setname`; no `sts`, no `sasl`, no `draft/account-registration`. `001 ... :Welcome to the OverTheWire IRC Network`. `NETWORK=OverTheWire`, `NICKLEN=31`. Then `NickServ!services@services.smashthestack.org NOTICE ... :Your nickname is not registered. To register it, use: /msg NickServ REGISTER password email` |
| `irc.overthewire.org:6697`, TLS | Same IP address. Bun: `ERR_TLS_CERT_ALTNAME_INVALID`, "Host: irc.overthewire.org. is not in the cert's altnames: DNS:ircs.overthewire.org". In honk: "rejected: it is for a different host name". |
| `irc.overthewire.org:6667`, plain | Works, but the server says `Welcome to the SmashTheStack IRC Network` and `NETWORK=SmashTheStack`. The same NickServ notice follows. |
| `irc.overthewire.org:6667`, TLS | Bun: `ERR_SSL_WRONG_VERSION_NUMBER` at once. |
| `ircs.overthewire.org:6697`, plain | No reply at all for 15 seconds. |

So the natural guess, `/connect irc.overthewire.org`, fails with a certificate
error, and the plain-text host shows a different network name. A user has to
type the `ircs` host exactly.

## What other clients show first

| Client | What the user sees first | What they must type | What is filled in |
|---|---|---|---|
| HexChat | The Network List dialog (https://hexchat.readthedocs.io/en/latest/getting_started.html) | Nothing to connect to Libera.Chat; for another server, Add, a name, then Edit for the server and channel | 74 networks, Libera.Chat selected, TLS on for most (`def[]` in https://github.com/hexchat/hexchat/blob/master/src/common/servlist.c) |
| Textual | A welcome sheet with nickname, server (a combo box of known networks), channels, and "Autoconnect" (https://github.com/blendbyte/Textual/blob/v7/Sources/App/Classes/Dialogs/TDCWelcomeSheet.m) | A server name or address | The default nickname (`[TPCPreferences defaultNickname]`), the network list from `IRCNetworks.plist` |
| Quassel | A wizard: "Welcome to Quassel IRC", "Setup Identity", "Setup Network Connection", then "Save && Connect" (https://github.com/quassel/quassel/blob/master/src/qtui/ircconnectionwizard.cpp) | A nick, a network | 16 networks from `networks.ini`; "Libera Chat" is the default with `#quassel` (https://github.com/quassel/quassel/blob/master/data/networks.ini) |
| The Lounge | A Connect form: Name, Server, port, Password, TLS, Nick, Username, Real name, Channels (https://github.com/thelounge/thelounge/blob/master/client/components/NetworkForm.vue) | Press Connect | Libera.Chat, 6697, TLS, nick `thelounge%%` (each `%` a random digit), `#thelounge` (https://github.com/thelounge/thelounge/blob/master/defaults/config.js). With `lockNetwork` the host fields are hidden. |
| KiwiIRC | A welcome screen with Nick, optional password, Channel (https://github.com/kiwiirc/kiwiirc/blob/master/src/components/startups/Welcome.vue) | A nick, or nothing | The server is set by whoever hosts it; nick `kiwi-n?` (each `?` a random digit), channel from the URL `#fragment` (https://github.com/kiwiirc/kiwiirc/blob/master/static/config.json) |
| gamja | "Connect to IRC": nickname, password, and more options (https://git.sr.ht/~emersion/gamja/tree/master/item/components/connect-form.js) | A nick | The server is set by whoever hosts it; `nick` with `*` becomes random; `?nick=`, `?channels=`, `?open=<irc URL>` in the page URL (https://git.sr.ht/~emersion/gamja/tree/master/item/doc/url-params.md) |
| irssi | "a blinking cursor behind `[(status)]`" (https://irssi.org/New-users/) | `/connect liberachat`; for another network, `/network add hackint` and `/server add -tls -network hackint irc.hackint.org 6697` | 13 networks in the default config (https://github.com/irssi/irssi/blob/master/irssi.conf) |
| WeeChat | An empty core buffer | `/server add libera irc.libera.chat/6697 -tls`, then `/connect libera` (https://weechat.org/files/doc/weechat/stable/weechat_quickstart.en.html) | Nicks from the login name: `${username},${username}2,...`; TLS on by default (https://weechat.org/files/doc/weechat/stable/weechat_user.en.html) |
| Halloy | "Welcome to Halloy!", "Halloy is configured through a config file", the config path, and buttons "Open Documentation Website" and "Reload Config File" (https://github.com/squidowl/halloy/blob/main/src/screen/welcome.rs) | Edit `config.toml` | A config made on first start with Libera, `#halloy`, and a nick `halloyNNNN` (https://github.com/squidowl/halloy/blob/main/config.toml, `create_initial_config` in https://github.com/squidowl/halloy/blob/main/data/src/config.rs) |
| senpai | A "Configuration assistant" in the terminal before the UI (https://git.sr.ht/~delthas/senpai/tree/master/item/cmd/senpai/main.go) | Answers to: host, port (optional), TLS (default yes), nickname (default the login name), password ("only enter if you already have an account") | Then it writes the config, says "Configuration saved to ...", and starts |
| Element (Matrix) | "Create account" or sign in, with the account provider shown and an "Edit" button (https://github.com/element-hq/element-web/blob/develop/apps/web/src/components/views/elements/ServerPicker.tsx) | A username and a password | `matrix.org` as the server, described as "Join millions for free at the largest public account provider" (https://github.com/element-hq/element-web/blob/develop/apps/web/config.sample.json, `en_EN.json` in the same repository) |
| Discord | An invite link; the app has a "+" button and "Join a Server" for pasting one (https://support.discord.com/hc/en-us/articles/360034842871; the page refuses automated reads, so this comes from its search summary) | Nothing but the link | Everything: the server, the channels, the name |

What a non-IRC user meets in Element and Discord is one thing to type or click:
a link that names the place, such as `https://matrix.to/#/%23somewhere:example.org`
(https://spec.matrix.org/latest/appendices/#matrixto-navigation) or
`https://discord.gg/CPDYM3G` (OverTheWire's own invite). IRC's closest thing is
an `ircs://` URL, see [below](#irc-and-ircs-urls).

## What can be detected

### TLS and the port

- The standard ports are "TCP/6667 for plaintext, and TCP/6697 for TLS
  connections" (https://modern.ircdocs.horse/#connection-setup). Libera also
  offers TLS on 7000 and 7070 and plain text on 6665 to 6667 and 8000 to 8002
  (https://libera.chat/guides/connect).
- A wrong guess fails in different ways. TLS to a plain port failed at once
  with `WRONG_VERSION_NUMBER`. Plain text to a TLS port got no answer for 15
  seconds (OverTheWire, table above). Ergo refuses 6667 outright
  (`ECONNREFUSED` from `irc.ergo.chat:6667` on 2026-11-30).
- Falling back from TLS to plain text by itself is unsafe. Someone on the path
  can block 6697 and so force plain text. The IRC URL draft says that when an
  `ircs` connection fails, the client "MUST NOT automatically default to an
  insecure" one (https://datatracker.ietf.org/doc/html/draft-butcher-irc-url-04).
  None of the clients above tries another port or plain text by itself: they
  take a port and a TLS switch, with TLS and 6697 as the default in HexChat,
  The Lounge, WeeChat, Halloy and senpai (sources in the table above).
- Trying plain text on 6697 makes no sense either: on every network above,
  6697 is TLS only.

### STS

- A server sends `sts=port=6697` on a plain connection; the client "MUST close
  the insecure connection and reconnect securely on the stated port". It keeps
  the policy only from a secure connection, and with a policy it "MUST refuse
  to connect if a secure connection cannot be established"
  (https://ircv3.net/specs/extensions/sts).
- The spec names the weak spot: an attacker can "remove the STS `port` value
  from an initial connection established via an insecure connection", and it
  suggests preloaded policies (https://ircv3.net/specs/extensions/sts).
- Few networks send it. On 2026-11-30, `irc.ergo.chat` sent
  `sts=duration=2765100,port=6697`. Libera (on 6667), OFTC, hackint and
  OverTheWire sent no `sts`. So STS helps a user who typed a plain port only on
  the few networks that send it. honk already supports it (README.md,
  "Configuration").

### Nick collisions (433)

`ERR_NICKNAMEINUSE` is `<client> <nick> :Nickname is already in use`
(https://modern.ircdocs.horse/#errnicknameinuse-433). The spec does not say
what a client should do. What clients do before `001`:

| Client | New nick after 433 | Source |
|---|---|---|
| honk | `nick_`, `nick__`, `nick___`, then stop | `src/irc/protocol/registration.ts` |
| irssi | `alternate_nick` once, then add `_` up to 9 characters, then count up digits at the end | `event_nick_in_use` in https://github.com/irssi/irssi/blob/master/src/irc/core/irc-nicklist.c |
| WeeChat | Each nick in `nicks` (default `${username}` to `${username}5`), then with `nicks_alternate` add `_` to 9 characters, then a number 1 to 99 | https://weechat.org/files/doc/weechat/stable/weechat_user.en.html |
| HexChat | Second choice, third choice, then a "nick failed" event | `inbound_next_nick` in https://github.com/hexchat/hexchat/blob/master/src/common/inbound.c |
| Halloy | Each of `alt_nicks`, if set | https://github.com/squidowl/halloy/blob/main/data/src/client.rs, https://github.com/squidowl/halloy/blob/main/docs/configuration/servers.md |
| senpai | `nick_`, each time | https://git.sr.ht/~delthas/senpai/tree/master/item/irc/session.go |
| The Lounge | The nick plus one random digit, while it fits NICKLEN; later takes the old nick back when its owner quits | https://github.com/thelounge/thelounge/blob/master/server/plugins/irc-events/error.ts |
| KiwiIRC | Trailing digits replaced by a random 1 to 99, if `changeNickOnCollision` | https://github.com/kiwiirc/kiwiirc/blob/master/src/libs/IrcClient.js |
| gamja | Shows the error and disconnects | https://git.sr.ht/~emersion/gamja/tree/master/item/lib/client.js |

A nick taken by someone else is common for a short login name such as `alex`,
so a user without a config needs the retry, and needs a clear message when the
retries run out.

### Accounts: draft/account-registration and NickServ

- `draft/account-registration` is a work-in-progress spec. The client sends
  `REGISTER {<account> | "*"} {<email> | "*"} <password>` and maybe
  `VERIFY <account> <code>`. Values on the cap say `before-connect`,
  `email-required` or `custom-account-name`. When a client gets
  `COMPLETE_CONNECTION_REQUIRED` it should retry after the welcome, and
  "clients should respond to both of these conditions by suggesting that the
  user register an account" (https://ircv3.net/specs/extensions/account-registration).
- gamja uses it. An unauthenticated user sees "You are unauthenticated on this
  server, login or register a Libera.Chat account" when the cap is offered,
  and "... login if you have a ... account" when it is not; "register" opens a
  dialog titled "Register a new <network> account"
  (`AccountNagger` in https://git.sr.ht/~emersion/gamja/tree/master/item/components/buffer.js,
  https://git.sr.ht/~emersion/gamja/tree/master/item/components/app.js).
- Who offers it on 2026-11-30: `irc.ergo.chat` offered
  `draft/account-registration=before-connect,email-required`. Libera and
  OverTheWire did not. Libera's guide says
  `/msg NickServ REGISTER YourPassword youremail@example.com`, then a
  verification command from the email, or the account is "automatically
  dropped after about 24 hours" (https://libera.chat/guides/registration).
- OverTheWire's services say how to register themselves, in a NOTICE right
  after the MOTD (table above).

### The network name

- `NETWORK=<string>` "is advertised for INFORMATIONAL PURPOSES ONLY"
  (https://modern.ircdocs.horse/#network-parameter). Clients use it as a
  display name: HexChat puts it on the server tab when the server is not from
  its list (`modes.c` and `server_get_network` in
  https://github.com/hexchat/hexchat/blob/master/src/common/server.c), gamja
  uses it as the server name (`getServerName` in
  https://git.sr.ht/~emersion/gamja/tree/master/item/state.js), and honk does
  the same.
- One IP address can give two names. OverTheWire's plain port says
  `NETWORK=SmashTheStack`, the TLS port `NETWORK=OverTheWire`. So the name can
  only be known after the connection, and it can surprise a user.

## Keeping a server added at runtime

| Client | Where a new server goes | Asks first? |
|---|---|---|
| WeeChat | `/connect host` adds a real server and prints "server added" (https://github.com/weechat/weechat/blob/main/src/plugins/irc/irc-command.c). "All settings are saved when WeeChat ends (or with the `/save` command...)", and the guide says not to edit the files by hand while it runs (https://weechat.org/files/doc/weechat/stable/weechat_quickstart.en.html) | No |
| irssi | `/server add` and `/network add` change the config; `settings_autosave` is on by default and writes it on exit, or to `config.autosave` if the file changed on disk (https://github.com/irssi/irssi/blob/master/src/core/settings.c) | No |
| The Lounge | `connectToNetwork` calls `client.save()`, which writes the user's own file, not the server config (https://github.com/thelounge/thelounge/blob/master/server/client.ts) | No |
| Quassel | The core keeps it; the wizard button says "Save && Connect" (https://github.com/quassel/quassel/blob/master/src/qtui/ircconnectionwizard.cpp) | The button is the question |
| gamja with soju | `BOUNCER ADDNETWORK` stores it on the bouncer (`createBouncerNetwork` in https://git.sr.ht/~emersion/gamja/tree/master/item/lib/client.js, https://codeberg.org/emersion/soju/src/branch/master/doc/ext/bouncer-networks.md) | No |
| senpai | Only at first run: the assistant writes a new config file | The assistant is the question |
| Halloy | An `ircs://` link opens "Connect to server?" with "Accept" and "Close" (https://github.com/squidowl/halloy/blob/main/src/modal/connect_to_server.rs); "Accept" adds it to the running servers only, not to `config.toml` (`AcceptNewServer` in https://github.com/squidowl/halloy/blob/main/src/main.rs) | Yes, to connect; never saved |
| honk | Running state only; a closed server comes back with `/connect` in the same run | No; never saved |

Clients that write their config also tell the user not to edit it by hand
while they run (WeeChat), or work around a file changed on disk (irssi's
`config.autosave`). honk's config is a file the user writes, so writing it
would bring the same problem.

## Built-in network lists

| List | Size | Signs of age, checked 2026-11-30 |
|---|---|---|
| HexChat `servlist.c` | 74 networks (68 without OpenSSL) | The repository is archived on GitHub (https://github.com/hexchat/hexchat) |
| irssi `irssi.conf` | 14 server entries, 13 networks | Last changed 2022 (https://github.com/irssi/irssi/commits/master/irssi.conf). `irc.netfuze.net` does not resolve. `ssl.efnet.org` has `tls_verify = "no"`. |
| Quassel `networks.ini` | 16 networks | Still lists `[Freenode]`; `irc.enterthegame.com` does not resolve; the EFnet entry has about 40 hosts, some from the 1990s such as `irc.mindspring.com` (https://github.com/quassel/quassel/blob/master/data/networks.ini) |
| Textual `IRCNetworks.plist` | about 35 networks | (https://github.com/blendbyte/Textual/tree/v7/Sources/App/Resources/Property%20Lists) |
| The Lounge, Halloy | One network, Libera | The project's own channel |

A list saves typing only for the networks on it. OverTheWire is on none of
them. Big lists also keep networks after they change hands (Freenode) or go
away. The one-network default of The Lounge and Halloy points at the client's
own support channel, which the project keeps up to date because it uses it.

## irc and ircs URLs

- The first draft, `draft-mirashi-url-irc-01`, is from 1996 and expired
  (https://datatracker.ietf.org/doc/draft-mirashi-url-irc/). The later
  `draft-butcher-irc-url-04` was last updated 2004-01-27 and expired; it is
  "not endorsed by the IETF" (https://datatracker.ietf.org/doc/draft-butcher-irc-url/).
- butcher-04: `irc://host[:port]/channel` and `ircs://...`; the default port is
  6667 for `irc` and 994 for `ircs`; a `#` in the channel may be left
  unencoded; a client should not "automatically initiate the connection
  specified by the URL without the knowledge and consent of the user"; and no
  plain-text fallback for `ircs`
  (https://datatracker.ietf.org/doc/html/draft-butcher-irc-url-04).
- Clients use 6697, not 994, for `ircs`: The Lounge (`parseIrcUri.ts` in
  https://github.com/thelounge/thelounge/tree/master/client/js/helpers),
  Halloy (`default_port` in https://github.com/squidowl/halloy/blob/main/data/src/url.rs),
  senpai (https://git.sr.ht/~delthas/senpai/tree/master/item/doc/senpai.5.scd).
- What a link does:

| Client | Registers as handler | What opening a link does |
|---|---|---|
| Halloy | `irc`, `ircs` in `Info.plist` and the `.desktop` file (https://github.com/squidowl/halloy/tree/main/assets) | "Connect to server?" dialog; channels after the host, several with commas: `ircs://irc.oftc.net:9999/#oftc,#asahi-dev` (https://halloy.chat/guides/url-schemes) |
| Textual | `irc`, `ircs` (https://github.com/blendbyte/Textual/blob/v7/Sources/App/Resources/Property%20Lists/Application%20Properties/Info.plist) | Hands the link to `parseIRCProtocolURI` (`handleURLEvent` in https://github.com/blendbyte/Textual/blob/v7/Sources/App/Classes/Controllers/TXMasterController.m); what it shows next was not checked |
| HexChat | `x-scheme-handler/irc;x-scheme-handler/ircs` (https://github.com/hexchat/hexchat/blob/master/data/misc/io.github.Hexchat.desktop.in.in) | If already connected to that network, joins the channel; else opens a new server tab (`cmd_url` in https://github.com/hexchat/hexchat/blob/master/src/common/outbound.c) |
| senpai | `x-scheme-handler/irc;x-scheme-handler/ircs`, with `Terminal=true` (https://git.sr.ht/~delthas/senpai/tree/master/item/contrib/senpai.desktop) | Passes the link to a running senpai, or starts one (https://git.sr.ht/~delthas/senpai/tree/master/item/cmd/senpai/main.go) |
| The Lounge | A "Register as irc:// handler" button in settings (https://github.com/thelounge/thelounge/blob/master/client/components/Settings/General.vue) | Fills the Connect form; the user still presses Connect |
| gamja | A "Register our protocol handler" line in the chat (https://git.sr.ht/~emersion/gamja/tree/master/item/components/buffer.js) | Opens the link given as `?open=` |
| WeeChat | No | `weechat irc://alice@irc.libera.chat/#weechat,#weechat-fr` on the command line, and `/connect irc://nick@irc.oftc.net/#channel` (https://weechat.org/files/doc/weechat/stable/weechat_user.en.html) |

- Links in the wild: Libera's connect page has `ircs://irc.libera.chat:6697`
  (https://libera.chat/guides/connect). OverTheWire's page has none; it gives
  the host, port and channels as text and a `discord.gg` link.
- A terminal program can only be a handler through something that starts a
  terminal: senpai's desktop file has `Terminal=true`. On macOS a handler is
  declared in an app bundle's `Info.plist`, which Halloy and Textual have and
  honk does not.

## Recommendations for honk

Each one says what the user types and what `*status` shows. Lines in
`*status` are shown here without their time stamps.

### 1. Accept what people paste into /connect

**Recommendation:** read flags and URLs in `/connect` and in the CLI instead of
taking them as a host or a nick. Accept `-ssl` and `-tls` (irssi), `-notls`,
`host/port` (WeeChat and HexChat), and `irc://` and `ircs://` URLs. An unknown
word that starts with `-` is an error, never a host.

Today:

```
/connect -ssl ircs.overthewire.org 6697
Could not find the host -ssl. Check the name and your network.
```

After:

```
/connect -ssl ircs.overthewire.org 6697
Connecting to ircs.overthewire.org:6697 (TLS) as goose...
```

```
/connect ircs://ircs.overthewire.org/#wargames
Connecting to ircs.overthewire.org:6697 (TLS) as goose...
```

```
/connect -sssl ircs.overthewire.org
Unknown option -sssl. Usage: /connect <host> [port|+tlsport] [nick] [#channel]
```

The CLI takes the same URL, as WeeChat does:

```sh
honk ircs://ircs.overthewire.org/#wargames
```

An `ircs://` URL without a port means 6697, as The Lounge, Halloy and senpai
do, not the draft's 994. `irc://` without a port means 6667, plain text; the
next recommendation covers what honk says about it.

### 2. Take channels in /connect

**Recommendation:** a word that starts with a channel prefix is a channel to
join after `001`, so a user types one line:

```
/connect ircs.overthewire.org #wargames
Connecting to ircs.overthewire.org:6697 (TLS) as goose...
Connected to OverTheWire.
```

and the `#wargames` buffer opens. This matches `--channel` on the command
line and the `#channel` part of a URL. Before `001`, `CHANTYPES` is not known,
so honk uses `#` and `&`, the default.

### 3. No silent plain-text fallback; say the exact command instead

**Recommendation:** keep TLS on 6697 as the default and never fall back by
itself (the URL draft and STS both say so). When a connection to 6697 is
refused, times out, or fails TLS, and the user gave no port, add one line with
the command for plain text and say what it costs:

```
/connect irc.example.org
irc.example.org:6697 refused the connection. Check the host and port.
If this server has no TLS, type /connect irc.example.org 6667 (plain text: anyone on the network path can read your messages).
```

For the certificate error that the natural OverTheWire guess gets, a hint is
only possible when the host name looks close. Saying which names the
certificate holds is enough for the user to see it:

```
/connect irc.overthewire.org
The TLS certificate of irc.overthewire.org:6697 was rejected: it is for a different host name (it is for ircs.overthewire.org). honk stopped reconnecting. Check the host and port, then type /connect.
```

A TLS error that is not about the certificate, such as `WRONG_VERSION_NUMBER`
after `/connect host +6667`, means the port has no TLS. honk retries it today;
it never works, so it could stop at once with the same plain-text hint.

### 4. Word the nick errors for a server that is not in the config

**Recommendation:** keep the `_` retries. When they run out on a server added
with `/connect`, name the command, not the config:

```
Nick alex is not available, trying alex_...
Nick alex_ is not available, trying alex__...
Nick alex__ is not available, trying alex___...
The server refused the nick alex___. honk stopped reconnecting. Type /connect ircs.overthewire.org alex2 to try another nick.
```

After a retry that worked, one more line helps a new user:

```
Nick goose is not available, trying goose_...
You are goose_ on OverTheWire. Type /nick to choose another nick.
```

### 5. Say where you are, and how to keep your nick

**Recommendation:** when the first `005` with `NETWORK` arrives on a server the
user typed by host, print one line that joins the host to the name, so the
SmashTheStack surprise is visible:

```
Connected to OverTheWire (ircs.overthewire.org:6697, TLS) as goose.
```

When the server offers `draft/account-registration` and you are not logged
in, say so once, as gamja does, with a honk command that sends `REGISTER`:

```
You are not logged in. To keep the nick goose on ergo, type /register <email> <password>.
```

When it does not offer it, honk does not need its own words: services such as
OverTheWire's already send "Your nickname is not registered. To register it,
use: /msg NickServ REGISTER password email". `/register` is new work, and few
networks offer the cap; it can wait.

### 6. Remember servers added at runtime

Three options. Only option C changes the rule that honk never edits the config.

**Option A, keeps the rule (recommended):** honk keeps the servers added with
`/connect` in its state directory, as it keeps `sts.json` and `state.json`, for
example `~/.local/state/honk/servers.json`. They come back in the omnibox and
in `/connect` completion, and `/connect ircs.overthewire.org` reuses their
nick and channels. They do not connect at startup unless the user says so.

```
/connect ircs.overthewire.org #wargames
Connecting to ircs.overthewire.org:6697 (TLS) as goose...
honk will remember OverTheWire. To connect to it at every start, type /autoconnect on. To forget it, type /forget.
```

Next start, Ctrl+K, type `over`:

```
Server: Connect to OverTheWire (ircs.overthewire.org, #wargames)
```

**Option B, keeps the rule:** print the JSON to paste into the config, and the
config path:

```
/config show
To keep this server, add this to "servers" in /Users/goose/.config/honk/config.json:
{ "id": "overthewire", "host": "ircs.overthewire.org", "nick": "goose", "channels": ["#wargames"] }
```

This is honest about who owns the file, but the user must edit JSON.

**Option C, changes the rule:** a `/save` command, or a question after the
first connection, that writes the server into the config file:

```
Save OverTheWire to /Users/goose/.config/honk/config.json? Type /save to add it.
```

This is what WeeChat, irssi and senpai do. It brings their problem: the file
can change on disk while honk runs, and honk would have to keep the user's
formatting and comments in JSON that has neither.

A first-run assistant like senpai's (questions in the terminal, then a new
config file) also changes the rule, since honk would write the config.
Option A gives the same result without writing the user's file.

### 7. Make the welcome text match the short form

**Recommendation:** show the shortest command that works and the defaults
honk will use, so a new user does not type a port and nick they do not need:

```
Welcome to honk, a terminal IRC client.
Connect to a server with: /connect irc.libera.chat #libera
honk uses TLS on port 6697 and the nick goose. Add a nick to choose another: /connect irc.libera.chat #libera alex
To look around without connecting anywhere, type /demo.
```

The omnibox item "Server: Connect to a New Server..." can fill the same
example as a hint.

### 8. Do not ship a network list; maybe register the URL handler later

**Recommendation:** do not ship a list of networks. The lists above are stale,
and the networks a new user is sent to, such as OverTheWire, are on none of
them. The welcome text's one example is enough.

Registering honk as the `ircs://` handler is worth doing only after
recommendation 1, and only on Linux with a desktop file like senpai's
(`Terminal=true`, `Exec=honk %u`). On macOS it needs an app bundle. Following
the URL draft, opening a link shows what will happen before it connects:

```sh
honk ircs://irc.libera.chat:6697/#honk
```

```
Connect to irc.libera.chat:6697 (TLS) as goose and join #honk? Press Enter to connect, Esc to cancel.
```
