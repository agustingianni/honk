# What the IRC specs mean for honk

Research notes, 2026-11-28. We read the IRC specs and checked honk's code
(as of `feac38f`) and irc-client-ts 0.23.1 against them. Every finding below
was checked in the code. Most were also run against `dev/fakeircd` or with a
small Bun script. Text marked **Recommendation** is advice, not fact.

## Summary

1. The biggest risks are in irc-client-ts, not in honk's own code. Ten of the
   findings below come from the library: it drops lines in batches it does not
   know, decodes UTF-8 per 4 KB read, throws away capability values, and gets
   the NickServ login order wrong.
2. Lines inside a batch type honk does not handle are lost. That means all
   ZNC playback (`znc.in/playback`), every netsplit and netjoin, and any
   future batch type. After a netsplit the user list is wrong until the next
   NAMES.
3. A multi-byte character that falls on a 4096-byte read edge becomes two
   U+FFFD characters, on screen and in the Log, for good. A History batch or a
   big NAMES reply is enough to hit it.
4. Login has several dead ends: no SASL on the server gives an endless
   "Connection timed out" loop, the NickServ method never logs in, a
   non-Latin-1 password breaks SASL PLAIN, and `saslExternal` has no way to
   give a certificate.
5. Security: honk sends a SASL password or a server password over plain TCP
   with no warning, ignores STS, and keeps `NickServ IDENTIFY` lines in the
   Log forever.
6. **Recommendation:** fix the library problems in
   `patches/irc-client-ts@0.23.1.patch` (or upstream), one pull request per
   user-visible fix. In the long run, think about owning the protocol layer
   (parsing, batches, CAP, SASL). honk already has its own line splitter and
   its own parser in `src/irc/ircLine.ts`, and it works around the library in
   many places.

## Contents

- [Sources](#sources)
- [Root causes in irc-client-ts](#root-causes-in-irc-client-ts)
- [Findings](#findings)
  - [Text and encoding](#text-and-encoding)
  - [Batches and History](#batches-and-history)
  - [Login and security](#login-and-security)
  - [Sending](#sending)
  - [What honk shows](#what-honk-shows)
  - [Missing features](#missing-features)
- [Things to keep in mind](#things-to-keep-in-mind)
- [What honk already does right](#what-honk-already-does-right)
- [Proposed issues](#proposed-issues)

## Sources

- RFC 1459, RFC 2810, RFC 2811, RFC 2812, RFC 2813 and RFC 7194 (TLS on
  6697), from <https://www.rfc-editor.org/>.
- Modern IRC client protocol, formatting, CTCP and DCC docs:
  <https://modern.ircdocs.horse/> (source: <https://github.com/ircdocs/modern-irc>).
- Numerics, ISUPPORT tokens and modes: <https://defs.ircdocs.horse/>
  (source: <https://github.com/ircdocs/irc-defs>).
- All IRCv3 specs, including client tags and batch types:
  <https://ircv3.net/irc/> (source: <https://github.com/ircv3/ircv3-specifications>).
- soju's bouncer-networks extension:
  <https://codeberg.org/emersion/soju/src/branch/master/doc/ext/bouncer-networks.md>.
- ZNC source, `src/Chan.cpp` `SendBuffer`, for the `znc.in/playback` batch.

The earlier report [message-log.md](message-log.md) covers the Log, msgid,
Replays and CHATHISTORY storage. This report does not repeat it.

## Root causes in irc-client-ts

Paths are under `node_modules/irc-client-ts/dist/`.

| Problem | Where | Findings |
|---|---|---|
| Lines with a `batch` tag are held back until `BATCH -`, and only `batch_end` sees them | `plugins/batch.js:8-19` | B1, B2, B4 |
| Each read is decoded alone, without `{ stream: true }` | `core/client.js:139` | T1 |
| Capability values are thrown away (`sasl=PLAIN,EXTERNAL` becomes `sasl`) | `plugins/cap.js:35`, `:84` | L1, L5, L7, M6 |
| NickServ identify is sent before registration ends | `plugins/registration.js:104-108` | L2 |
| SASL PLAIN uses `btoa`, which is Latin-1 and throws above U+00FF | `plugins/registration.js:40` | L4 |
| ACTION is sent with `client.send`, so `message_split` never splits it | `plugins/ctcp.js:15`, `plugins/message_split.js:60` | S1 |
| A CTCP needs a closing `\x01`, and the command is case sensitive | `plugins/ctcp.js:24`, `:45` | W5 |
| Numerics missing from its table parse to `undefined` and are dropped | `core/parsers.js:96` | W3 |
| A last parameter gets `:` only if it has a space after index 0 | `core/client.js:182`, `:195` | S5 |
| ISUPPORT values are not unescaped (`\x20`) | `plugins/isupport.js:10` | W8 |
| A whole `CAP REQ` that gets NAK is not retried cap by cap | `plugins/cap.js:74-80` | L9 |

## Findings

Each finding names what the user sees, the spec, the code, and a concrete
case. IDs (T1, B2, ...) are used in the issue table at the end.

### Text and encoding

**T1. Accented letters and emoji sometimes turn into two "?" boxes.**
`NodeSocketConn.read` (`src/irc/runtime.ts:155`) copies at most 4096 bytes
per read, and the cut can fall inside a character. The library then decodes
each read on its own (`core/client.js:139`). honk's own `LineSplitter` sees the
right text, but the screen and the Log get the damaged text. Spec: Modern IRC,
"Character encodings": software SHOULD use UTF-8.

```
fakeircd writes 001 + 40 lines of "é" x 60 in one write
$ PAD=30 bun split.ts
read 4096 buf 4096
read 1781 buf 4096
messages: 40, with U+FFFD: 1
```

Fix: make `read` return only whole lines (stop at the last `\n` that fits).
Or decode with `{ stream: true }` in the patch. Priority: high.

**T2. A mention in color gets no highlight and no notification.**
`mentionsNick` (`src/irc/manager.ts:467`) runs on the raw text. In
`\x0304goose: hi`, the digit `4` touches the nick, and `4` is a nick
character, so the match fails. `missed.ts:59` uses it too.

```
"goose: hi"               true
"\x02goose\x02: hi"       true
"\x0304goose\x03: hi"     false
"\x04ff0000goose: hi"     false
```

Fix: call `stripIrcFormatting` (`src/notify.ts:44`) first. Priority: high.

**T3. Text from Latin-1 or cp1252 users shows replacement characters.**
Both decoders replace bad bytes (`src/irc/ircLine.ts:26`, `core/client.js:23`).
Spec: Modern IRC appendix, "Character Encodings": "When decoding, we generally
recommend trying UTF-8 and falling back to Latin-1". `caf\xE9` shows as
"caf" plus U+FFFD. Fix: decode each line with `fatal: true`, and on failure as
windows-1252; skip that when ISUPPORT has `UTF8ONLY`. Needs T1 first.
Priority: low.

**T4. Other people's colors can be unreadable in light themes.**
`IRC_COLORS_16` and `IRC_COLORS_EXT` (`src/ui/format.tsx:8`, `:28`) are one
palette for dark backgrounds. Color 0 (white, `#e2e8ff`) on
atelier-forest-light has a contrast of 1.06. Colors 88-91 (near black) are
almost invisible on dark themes. Fix: when the sender set only a foreground,
raise its contrast against the background; keep explicit fg+bg pairs (spoilers
use them). Priority: medium.

**T5. Strikethrough (`\x1E`) and monospace (`\x11`) show as plain text.**
`parseIrcText` drops them (`src/ui/format.tsx:181`). OpenTUI has
`TextAttributes.STRIKETHROUGH`. People write "I \x1Ehate\x1E love this" to
correct themselves. Priority: low.

### Batches and History

**B1. ZNC playback never shows: the lines you missed are dropped.**
ZNC 1.7 and newer wraps playback in a `znc.in/playback` batch when the client
has `batch`. `batch.js` holds those lines back, and honk handles `batch_end`
only for `chathistory` (`manager.ts:1602`) and the TARGETS batch
(`manager.ts:1342`). Spec: batch.md: "Client MAY ignore the type and process
messages one by one ... if the type is unknown to the client."

```
:znc.in BATCH +zp znc.in/playback #honk
@batch=zp;time=2026-11-27T10:00:00.000Z :dave!d@h PRIVMSG #honk :old line
:znc.in BATCH -zp
```

#honk shows only "You joined #honk". Nothing reaches the Log. The Replay
rules in ADR 0003 for ZNC never run. Fix: in `batch_end` of a type honk does
not handle, send each held line through the normal event path, in order.
This also helps #44. Priority: high.

**B2. After a netsplit, people who left stay in the user list.**
Same cause as B1. Spec: batches/netsplit.md: clients "can safely interpret the
batched QUITs and JOINs as standard QUITs and JOINs".

```
:irc.host BATCH +ns1 netsplit irc.a irc.b
@batch=ns1 :bob!b@h QUIT :irc.a irc.b
:irc.host BATCH -ns1
```

bob stays in the list and in tab completion, and no line shows. People in a
later `netjoin` batch never appear. Fix: B1's fix, and then one Event per
channel, such as "12 people left (netsplit irc.a <-> irc.b)". Priority: high.

**B3. In a busy channel, History after a join is empty, and /history says
"no older messages" while there are some.** honk asks for
`draft/event-playback` (`manager.ts:1058`). Events count toward the limit of
50 (`src/log/logSync.ts:33`) but never reach the screen
(`manager.ts:1636-1640`). The "no older messages" check looks only at PRIVMSG
and NOTICE (`manager.ts:1620-1631`). The next /history anchors on the oldest
chat Line on screen (`manager.ts:3405-3416`); with none, it sends
`LATEST * 50` again and gets the same Events. Tested: 5 messages, then 30
join/part pairs; the screen stays empty and `/history` twice says "no older
messages". Fix: anchor on the oldest line of the last batch, Event or not, and
say "no older messages" only for an empty batch. Close to #134 and #147.
Priority: high.

**B4. A batch the server never closes hides its lines and grows memory.**
`batch.js:41` stores each `BATCH +ref`, and `batch.js:16` adds lines to it,
with no size or time limit, until disconnect. Fix: cap each batch (for
example 1000 lines or 60 seconds, and 50 open batches), then flush it as
normal lines. Priority: medium.

**B5. /history can skip the lines of the second where the screen begins.**
/history always sends `BEFORE <buffer> timestamp=<oldest ms>`
(`manager.ts:3412-3416`), never `msgid=`, and ignores ISUPPORT `MSGREFTYPES`.
Stores with whole seconds (soju fs, ZNC) put many lines in one second, so
`BEFORE 12:00:05.000Z` drops the lines of 12:00:05 that were not on screen.
Fix: use `msgid=` when the oldest Line has one and MSGREFTYPES allows it.
Close to #140. Priority: low.

**B6. Note for #110: multiline lines vanish unless the batch is handled,
also when nested in a History batch.** Once honk asks for `draft/multiline`,
B1 drops every multiline message. In History, Ergo nests the multiline batch
inside the chathistory batch, so its PRIVMSGs land in the inner batch's list,
not in the list that `manager.ts:1634` reads. Add this to #110.

### Login and security

**L1. honk sends your password in plain text, with no warning, when TLS is
off.** `--no-tls`, or `tls: false` in the config, keeps `password` and
`serverPassword` (`src/config.ts:270-276`). The only sign is "(no TLS)" in
the "Connecting to ..." line. Then `AUTHENTICATE AGdvb3NlAGh1bnRlcjI=` goes to
port 6667, which anyone on the path can decode to `goose / hunter2`. Fix:
refuse to send a password over a plain connection unless the user sets a
flag such as `"allowPlaintextPassword": true`. Priority: high.

**L2. `authMethod: "NickServ"` never logs you in.** The library sends
`PRIVMSG NickServ :identify ...` right after NICK and USER, before CAP END
(`registration.js:104-108`). The server answers 451, and the library sends
NICK and USER again but not the identify (`registration.js:117`). Tested with
fakeircd:

```
honk -> CAP LS 302 / NICK goose / USER goose 0 * goose
honk -> PRIVMSG NickServ :identify goose secret
server -> 451 :You have not registered
honk -> NICK goose / USER goose 0 * goose / CAP END
```

`saslThenNickServ` has the same problem. Auto-join also goes out before any
identify, so +r channels fail with 477. Fix: send identify after 001, and
only over TLS. Or drop the method and point users to SASL. Priority: high
(README.md:213 documents it).

**L3. With a password, honk loops on "Connection timed out" when the server
does not offer SASL.** When `sasl` is missing from CAP LS (services down,
old ircd, bouncer), the library never sends CAP END or NICK. honk's 15 s
timer (`manager.ts:110`, `:1080`) starts before the library's 15 s SASL timer,
so it always wins and reconnects forever. 902, 905 and 907 are not listened
to either (`registration.js:122` handles 904 and 906). Tested:

```
honk -> CAP REQ :batch labeled-response echo-message ...   (no sasl, no CAP END)
*status: Connection timed out after 15s.
*status: Reconnecting in 2s (attempt 1)...
```

Spec: sasl-3.1.md: "Clients SHOULD be prepared for timeouts at all times
during the SASL authentication." Fix: when CAP LS has no `sasl`, stop with
"This server does not offer SASL login". Treat 902, 905 and 907 like 904.
Priority: high.

**L4. A password with a non-ASCII character can't log in with SASL.**
`btoa` (`registration.js:40`) encodes Latin-1. "pässwörd" sends `0xE4` instead
of `C3 A4`, and honk says "the server rejected the account name or password".
"密码123" throws, shows "A bug in honk ...", and then loops on timeouts. Fix:
`Buffer.from(s, "utf8").toString("base64")` in the patch. Priority: medium.

**L5. `saslExternal` (CertFP) can't work: honk has no setting for a client
certificate.** The library takes `certFile` and `keyFile`
(`core/client.js:59-76`), but `manager.ts:1092` passes only port and tls, and
`ServerConfig` (`src/types.ts:6-23`) has no certificate key. The server
answers 904, and honk says "rejected the account name or password". A typo
such as `"authMethod": "external"` falls into SASL PLAIN, and `--sasl` without
`--password` silently logs in without an account. honk also ignores the
mechanism list, so a server with `sasl=EXTERNAL` only still gets
`AUTHENTICATE PLAIN`. Fix: add `tlsCert` and `tlsKey`, reject unknown
`authMethod` values, and stop with a clear message when PLAIN is not offered.
Priority: medium.

**L6. honk can't connect with TLS to an IP address, and retries forever.**
`runtime.ts:263` always sets `servername`, and Bun throws
`ERR_INVALID_ARG_VALUE` for an IP. A soju at `192.168.1.10:6697` shows
"Setting the TLS ServerName to an IP address is not permitted" and then
reconnects with backoff. Fix: leave out `servername` when `net.isIP(host)`
is not 0. Priority: medium.

**L7. honk ignores STS, so a plain connection is never moved to TLS.**
Spec: sts.md: "When a client sees an STS upgrade policy over an insecure
connection, it MUST first establish a secure connection". The library throws
away the `port=` and `duration=` values (`cap.js:35`). Fix: keep cap values;
on a plain connection with `sts=port=6697`, reconnect with TLS before
`CAP REQ`; store the policy with its expiry under the data folder. Priority:
medium (TLS is the default, but the users who turn it off need this most).

**L8. `/msg NickServ identify <password>` stays in the Log forever.**
`DEFAULT_LOG_SETTINGS.exclude` is empty and `retentionDays` is 0
(`src/log/log.ts:60-65`). Ctrl+F "hunter2" finds it. Fix: hide the arguments
of `identify`, `register` and `ghost` to services in the Log, or exclude the
usual service nicks by default. Priority: medium.

**L9. If the server refuses one capability, honk gets none.** The library
sends all caps in one `CAP REQ`, and on NAK only sends CAP END
(`cap.js:74-80`). Spec: capability-negotiation.md: the set "must be accepted
as a whole, or rejected entirely." Then honk runs with no echo-message, no
server-time and no History. Fix: on NAK, retry one cap at a time. Priority:
low.

**L10. Self-signed certificates have no setting.** Certificate checks are on
and can't be turned off, which is right. But a personal bouncer with its own
certificate needs `NODE_EXTRA_CA_CERTS`, which only `dev/fakeircd/README.md`
mentions. Fix: a per-server `tlsCa` file or a `tlsFingerprint` (SHA-256) to
pin. Priority: low.

**L11. A banned user keeps reconnecting.** 465 ERR_YOUREBANNEDCREEP is shown
(`src/irc/replies.ts:125`), but only words in the ERROR text stop the
reconnects (`manager.ts:209-220`). Retrying can make a ban longer. Fix: make
465 fatal. Priority: low.

### Sending

**S1. A long /me is sent as one line over 512 bytes, so the server cuts it.**
Spec: ctcp.md: "The final <delim> MUST be sent". `client.action("#c",
"x".repeat(1000))` sends one PRIVMSG of 1021 bytes. Others see the action cut
off, and some clients then show "ACTION ...". Fix: split the text with the
same budget, minus 9 bytes, and wrap each part. Priority: medium.

**S2. Pasting long text can get you disconnected for flooding.** There is
no send limit: `floodDelay` is not set, so the antiflood plugin is off
(`antiflood.js:5`). 10 pasted lines of 2000 characters become about 50
PRIVMSGs plus 10 delivery PINGs (`src/irc/delivery.ts:91`) in one
millisecond. Spec: RFC 2812 5.8 (flood control); the typical result is
"Excess Flood". Fix: a token bucket (a burst of 4 or 5, then one line per 1
or 2 seconds), and one delivery PING per burst. Priority: medium.

**S3. With many channels, the rejoin line is cut and you join the wrong
channel.** All channels go in one `JOIN` (`join_on_register.js:10`). 45
channels of about 12 characters make a 560-byte line; the server cuts it at
510, so you join `#types` instead of `#typescript` and miss the rest. Fix:
several JOIN lines under 510 bytes, honoring TARGMAX. Priority: medium.

**S4. A channel with a key can't be rejoined after a reconnect.** `/join
#secret pass` sends the key once (`manager.ts:3276-3296`) and does not keep
it. `channels` in the config holds only names (`src/config.ts:184`). Fix:
remember the key from /join and from `MODE +k`, and allow `"#chan key"` in the
config. Priority: medium.

**S5. A message that starts with a space loses it, and an empty last
parameter is dropped.** Spec: Modern IRC: parameters that "contain spaces, are
empty, or begin with a ':' character MUST be sent with a preceding ':'".
Typing " ok" sends `PRIVMSG #c  ok`. `"realname": ""` sends `USER goose 0 *`,
which fails with 461. `TOPIC #c :` (clear the topic) can't be sent. Priority:
low.

**S6. A long message with no spaces can break an emoji or a Thai letter at
the split.** `splitMessage` cuts at a UTF-16 index (`message_split.js:27`,
`:38`). A surrogate pair split becomes `EF BF BD` on both sides; a Thai vowel
can start the next message. Spec: utf8-only.md: do not cut "in the middle of a
UTF-8-encoded codepoint". Fix: move the cut back to a grapheme boundary with
`Intl.Segmenter`. Priority: low.

**S7. Nick refused at login means an endless reconnect loop.** Only 433 and
437 are retried, 3 times, with `_` (`manager.ts:122`, `:2170-2184`). A 432
(the default nick is `$USER`, which can be `john.smith`), a 436, or a fourth
433 hangs registration until "Connection timed out", then repeats. Fix: on
432/436 or when retries run out, stop and tell the user to set `nick`.
Priority: medium.

### What honk shows

**W1. Mode changes in a channel are never shown.** The library emits
`mode:channel`, `mode:user` and `mode_reply` (`mode.js:85-110`), and honk
listens to none. `:ChanServ MODE #honk +o goose`, a ban, `+m` or `+k` show
nothing, and `/raw MODE #honk +b ...` gives no sign that it worked.
Priority: high.

**W2. Messages to channel operators (`@#channel`) open a DM.**
`isChannelName` accepts only `#&+!` at the start (`src/irc/names.ts:19`), so
`PRIVMSG @#honk` goes to a DM with the sender, and `NOTICE @#honk` goes to
*status. Spec: Modern IRC, PRIVMSG, and ISUPPORT `STATUSMSG`. Fix: strip the
STATUSMSG characters, show the line in the channel, and mark it `[@]`.
Priority: medium.

**W3. Server replies honk does not know are dropped without a word.** The
library drops numerics missing from its table (`parsers.js:96`), and honk adds
back only 9 (`src/irc/replies.ts:16`). 417 (input too long), 435 (can't change
nick while banned), 480 (throttled), 520 and others show nothing. Replies to
`/raw AWAY` (305/306), `/raw LIST` (322/323) and `/raw WHO` show nothing,
which makes `/raw` look broken. Fix: show any unknown 4xx/5xx/7xx/9xx with the
generic error text, and print the trailing text of other unhandled replies to
the active buffer. Priority: medium.

**W4. invite-notify says "alice invited you" when alice invited someone
else.** `manager.ts:1844-1852` ignores the invited nick. Spec:
invite-notify.md sends `:<inviter> INVITE <target> <channel>` to channel
members. `:alice!a@h INVITE bob #honk` shows "alice invited you to #honk".
Priority: medium.

**W5. CTCP edge cases show the wrong thing.**
- `PRIVMSG #c :\x01ACTION waves` (no closing `\x01`) shows as `<bob> ACTION
  waves` live, but as an action in History (`manager.ts:1649`). Spec: ctcp.md:
  parsers "SHOULD accept incoming messages which lack it (particularly for CTCP
  ACTION)".
- `\x01ACTION\x01` (an empty /me) and `\x01action waves\x01` are dropped.
- A CTCP query in History, such as `\x01VERSION\x01`, shows as `<bob> VERSION`
  (`manager.ts:1640-1653`).

Fix: one honk function that reads ACTION (case-insensitive, closing `\x01`
optional) for live lines and History, and skips other CTCP queries.
Priority: medium.

**W6. /topic shows nothing when the topic did not change, or when there is
none.** `topic_reply` prints only a changed topic (`manager.ts:1563`); 331
gives nothing, and 333 (who set it, when) is ignored. Priority: low.

**W7. The user list sorts capital letters first.** The list comes from the
library sort (`nicklist.js:39`, `a < b`): "Bob, Zed, alice, carol". Priority:
low.

**W8. A network name with a space shows as `Example\x20Network`.** Spec:
Modern IRC, RPL_ISUPPORT: values "MAY contain escape sequences". The library
does not unescape them (`isupport.js:10`), and the escaped name is also in the
Log's network key. Priority: low.

### Missing features

**F1. Common commands are missing.** `src/irc/commands.ts` has no `/away`,
`/notice`, `/invite`, `/kick`, `/mode` (`/op`, `/voice`, `/ban`), `/list`,
`/names`, `/ctcp` or `/ignore`. The README already lists some. `/away` is the
most expected, and `pre-away` and `away-notify` only help once it exists.
Moderation commands need W1 and W3 so the user sees the result.

**F2. away, account, chghost and setname changes are never shown.** honk
gets them (the library requests the caps and emits `away_notify`, `account`,
`chghost`, `setname`), but has no listeners. Idea: dim away users in the user
list.

**F3. soju networks can't be listed or added from honk.** honk reads only
`BOUNCER_NETID` (`manager.ts:1359-1362`). With `soju.im/bouncer-networks`,
one config entry could list the networks (`BOUNCER LISTNETWORKS`), open one
connection per network with `BOUNCER BIND <netid>`, and show when an upstream
network is down. Needs B1 for the `soju.im/bouncer-networks` batch.

**F4. Send a paste as one message with `draft/multiline`.** Today a paste
of more than 10 lines is refused (`manager.ts:96`, `:3107-3115`). Needs #110
and B6.

**F5. Show replies, reactions and typing.** `TAGMSG` has no listener, so
`+draft/react` and `+typing` vanish, and `+draft/reply` shows as a plain line.
Sending typing must be opt-in, for privacy.

**F6. Tell the user when a DM partner goes offline (MONITOR).** The library
has `client.monitor`, and honk never calls it.

**F7. Channel rename (`draft/channel-rename`).** Today a rename arrives as a
PART plus a JOIN. The old Buffer, its badge and its Log rows keep the old
name, and the config still joins the old name.

**F8. Smaller ones:** `+draft/channel-context` (show a bot's private reply in
the channel), sending `REDACT` for your own lines (after #113), rate-limited
replies to CTCP PING and VERSION, and one *status line for a DCC offer that
says honk does not support DCC.

## Things to keep in mind

- **Server time must be strict.** `Date.parse` (`ircLine.ts:183-188`) accepts
  `2026-11-28T10:00:00` without `Z` as local time and `1` as the year 2001.
  Accept only `YYYY-MM-DDThh:mm:ss(.sss)Z`. Close to #142 and #143.
- **Tag values:** a lone `\` at the end must be dropped (message-tags.md); the
  library keeps it (`parsers.js:30`). It matters once honk compares msgid or
  reply values.
- **The real line budget** is 512 bytes minus what the server adds:
  `:nick!user@host PRIVMSG #chan :` and CRLF. The library counts nick and
  target in UTF-16 units, not bytes, and does not count a `~` the server may
  add to the ident. `LINELEN`, `TOPICLEN`, `KICKLEN` and `AWAYLEN` are not
  read, so long topics and reasons are cut by the server with no warning.
- **Formatting does not carry across a split.** A colored long message is
  plain in its second part. Most clients do the same.
- **CHANTYPES:** honk's `isChannelName` uses a fixed `#&+!`; the library uses
  CHANTYPES. Fine on today's networks.
- **`/join 0`** becomes `#0` instead of "leave all channels". That is safer,
  but irssi users may expect the other.
- **A NOTICE from a person goes to *status** even when a DM with them is open
  (`manager.ts:1758`).
- **`--password`** is visible in `ps` and in shell history. The README could
  say to use the config file.
- **Requesting `no-implicit-names` would be wrong** while the user list comes
  from NAMES. whox, webirc, websocket and account-registration are not needed
  now.
- **CTCP replies are off on purpose** (`manager.ts:1001-1005`). If honk ever
  answers, keep one global rate limit, and answer TIME in UTC or not at all
  (the CTCP appendix says "New implementations SHOULD default to UTC time for
  privacy reasons").
- **DCC is never accepted.** The library only parses offers. Keep it that
  way: a client that connects to a DCC SEND address leaks the user's IP.

## What honk already does right

- TLS on 6697 by default (RFC 7194) for the config, `--server` and
  `/connect`; certificate checks are always on; a rejected certificate stops
  reconnecting with a clear reason.
- `CAP LS 302` goes before NICK/USER (the local patch); multi-line CAP LS,
  cap-notify NEW/DEL, and a REQ only for offered caps.
- SASL PLAIN by default with a password. On 904 or 906 honk stops and never
  falls back to sending the password elsewhere. AUTHENTICATE is cut into
  400-byte chunks with a closing `+`.
- PING is answered at once, also before registration. Its own idle PING
  finds a dead link, and wake from sleep and network changes are watched.
- 433 and 437 at login are retried; a 001 nick that differs is used.
- Error numerics 401, 403, 404, 405, 421, 437, 438, 465, 471-477 and 482 have
  clear texts, and join errors go to the right Buffer. 470 forwards are
  followed.
- CASEMAPPING, CHANMODES types A-D and PREFIX are parsed right;
  multi-prefix and userhost-in-names work.
- Long PRIVMSG and NOTICE are split by bytes on word boundaries, without
  breaking emoji at a space.
- Lines up to 64 KB are accepted and longer ones are dropped with one notice.
- Color parsing follows every edge case in formatting.md (`\x0312,`,
  `\x03,2`, `\x03100`, 99, hex colors, reverse).
- Terminal escapes are blocked: OpenTUI drops ESC, DEL, C1 and bidi controls,
  and notifications replace ESC and BEL.
- No automatic CTCP replies, so a CTCP flood can't get honk killed.
- CHATHISTORY requests use the right forms, labels when labeled-response is
  on, the label of a nested batch, FAIL routing, and TARGETS once per
  connection.
- A REDACT for a Line honk does not have yet is kept until the Line arrives.

## Proposed issues

None of these repeats an open issue. "Close to" names the nearest one. Each
title is written as the user sees the problem.

| ID | Title | Kind | Priority |
|---|---|---|---|
| T1 | Accented letters and emoji sometimes turn into two "?" boxes when a lot of text arrives at once | bug | high |
| B1 | ZNC playback never shows: the lines you missed are dropped | bug | high |
| B2 | After a netsplit, people who left stay in the user list | bug | high |
| B3 | In a busy channel, History is empty and /history says "no older messages" while there are some (close to #134, #147) | bug | high |
| L1 | honk sends your password in plain text, with no warning, when TLS is off | security | high |
| L2 | The NickServ login method never logs you in | bug | high |
| L3 | With a password, honk loops on "Connection timed out" when the server has no SASL | bug | high |
| T2 | A mention in color gets no highlight and no notification | bug | high |
| W1 | Mode changes in a channel are never shown (op, voice, bans, +m, +k) | missing feature | high |
| S1 | A long /me is cut off by the server | bug | medium |
| S2 | Pasting long text can get you disconnected for flooding | bug | medium |
| S3 | With many channels, honk joins the wrong channel after a reconnect | bug | medium |
| S4 | A channel with a key can't be rejoined after a reconnect | bug | medium |
| S7 | honk keeps reconnecting when the server refuses your nick at login | bug | medium |
| L4 | A password with a non-ASCII character can't log in with SASL | bug | medium |
| L5 | saslExternal can't work: there is no setting for a client certificate | bug | medium |
| L6 | honk can't connect with TLS to a server given by IP address | bug | medium |
| L7 | honk ignores STS, so a plain connection is never moved to TLS | security | medium |
| L8 | Passwords sent to NickServ stay in the Log forever | security | medium |
| B4 | A batch the server never closes hides its lines and grows memory | robustness | medium |
| W2 | Messages to channel operators (@#channel) open a DM | bug | medium |
| W3 | Server replies honk does not know are dropped without a word | bug | medium |
| W4 | "alice invited you" shows when alice invited someone else | bug | medium |
| W5 | An action without its closing \x01 shows as "ACTION waves" | bug | medium |
| T4 | Other people's colors can be unreadable in light themes | bug | medium |
| F1 | Add /away and /notice | missing feature | medium |
| F1b | Add /kick, /mode, /op, /voice, /ban and /invite (after W1, W3) | missing feature | medium |
| F3 | List and add soju networks from honk | missing feature | medium |
| L9 | If the server refuses one capability, honk gets none | robustness | low |
| L10 | Trust a self-signed certificate for one server | missing feature | low |
| L11 | A banned user keeps reconnecting | bug | low |
| B5 | /history can skip the lines of the second where the screen begins (close to #140) | bug | low |
| S5 | A message that starts with a space loses it | bug | low |
| S6 | A long message with no spaces can break an emoji or a Thai letter | bug | low |
| T3 | Text from Latin-1 users shows replacement characters | missing feature | low |
| T5 | Show strikethrough and monospace text | missing feature | low |
| W6 | /topic shows nothing when the topic did not change | bug | low |
| W7 | The user list sorts capital letters first | bug | low |
| W8 | A network name with a space shows as Example\x20Network | bug | low |
| F2 | Show away, account and host changes | missing feature | low |
| F5 | Show replies, reactions and typing | missing feature | low |
| F6 | Tell the user when a DM partner goes offline | missing feature | low |
| F7 | Follow a channel rename | missing feature | low |

Also add B6 as a comment on #110, and mention B1 on #44, because the same fix
helps both.

**Recommendation:** start with T1, B1/B2 (one fix), L3, L2 and T2. They are
small, they lose data or block login, and most are a few lines in the patch
or in `manager.ts`.
