# Live results from the IRC lab

Every result below comes from a real run against the servers in
`dev/lab/` (see `dev/lab/README.md`). The full transcripts are in
`dev/lab/results/`. Each section names its files. Runs were made on
2026-11-28.

Servers: ergo 2.19.1, InspIRCd 4.12.1 (two linked servers, insp-a and
insp-b), UnrealIRCd 6.2.8, Solanum (git b87fc7b), soju (source in
`vendor/servers/soju`) in front of ergo. No server has services, except
ergo, which has NickServ built in.

Words in the table:

- CONFIRMED: the claim is true on this server.
- REFUTED: the claim is false on this server; the section says what happens.
- N/A: the claim does not apply (for example, no such feature).
- NOT RUN: not tested; the section says why.
- A short value (such as "60 s") answers a question-type claim.

## Table

| # | Claim | ergo | InspIRCd | UnrealIRCd | Solanum | soju |
|---|---|---|---|---|---|---|
| 1 | CAP REQ with one unknown cap is NAKed as a whole | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED |
| 2 | CAP LS 302 has values; LS is multi-line | values; 2 lines | values (sts only); 1 line | values; 2 lines | no values; 1 line | values; 1 line of 589 bytes |
| 3 | NickServ identify before registration ends gets 451 | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | REFUTED (no reply) |
| 4 | No CAP END: server closes after | 60 s | 21 s | 41 s | 45 s | 30 s |
| 5 | SASL PLAIN with a UTF-8 password | CONFIRMED (903) | N/A | N/A | N/A | N/A |
| 6 | Client line over 512 bytes | 417, not relayed | cut to 512 | cut to 512, with lag | cut to 512 | ergo's 417 |
| 7 | 50 PRIVMSG in a burst | fake lag, no kill | fake lag, no kill | fake lag, no kill | Excess Flood | queued, no kill |
| 8 | JOIN of 45 channels in 589 bytes | 417, none joined | 39 joined, last name cut | 10 joined, then 405 | 15 joined, then 405 | all 45 joined |
| 9 | +k channel rejoined without key gives 475 | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | N/A |
| 10 | netsplit/netjoin batches | N/A | REFUTED (plain QUIT/JOIN) | NOT RUN | NOT RUN | N/A |
| 11 | CHATHISTORY token, refs, limits | 1000; msgid,timestamp | N/A | 50; msgid,timestamp | N/A | 1000; timestamp |
| 12 | Reads split inside a UTF-8 char | see text | NOT RUN | NOT RUN | NOT RUN | NOT RUN |
| 13 | ISUPPORT escapes (NETWORK with a space) | refuses a space | `Insp\x20Lab` | `Unreal-Lab` | `Solanum` (cut) | passes ergo's |
| 14 | STS advertised | yes | yes | yes | N/A | N/A |
| 15 | Ban texts | see text | see text | see text | see text | N/A |
| 16 | Numerics not in irc-client-ts | 338 379 417 | 338 379 | 378 379 | 338 | 338 379 417 |
| 17 | draft/multiline send, receive, echo | CONFIRMED | N/A | CONFIRMED (also has it) | N/A | N/A |
| 18 | soju replay, BOUNCER_NETID, networks batch, TARGETS | N/A | N/A | N/A | N/A | CONFIRMED |
| 19 | NICK john.smith gets 432; long nick | 432; 432 | 432; 432 | 432; cut to 30 | 432; cut to 16 | NOT RUN |
| 20 | `USER u 0 * :` (empty realname) gets 461 | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | NOT RUN |
| 21 | server-time is always `YYYY-MM-DDThh:mm:ss.sssZ` | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED |
| 22 | A tag value ending in `\` | dropped | kept as `\` | tag removed | tag removed | NOT RUN |
| 23 | AUTHENTICATE without the sasl cap | accepted | 421 | ignored | ignored | NOT RUN |
| 24 | Leading spaces and `TOPIC #c :` survive | CONFIRMED | CONFIRMED | CONFIRMED | CONFIRMED | NOT RUN |

The claims from `vendor/notes/batches-send.md` (section 5) and
`vendor/notes/session.md` (section 5) have their own tables at the end.

## 1. CAP REQ with one unknown cap

Files: `results/01-cap-nak-<server>.txt`.

All five servers NAK the whole request and repeat the whole list. So one cap
that the server does not offer costs the client every cap in that request.

```
+   0.007 a -> CAP REQ :multi-prefix bogus.example/nope
+   0.008 a <- :ergo.lab CAP * NAK :multi-prefix bogus.example/nope
+   0.008 a -> CAP REQ :multi-prefix
+   0.009 a <- :ergo.lab CAP * ACK multi-prefix
```

Small differences a parser must handle:

- ergo and soju send a one-cap ACK without a colon: `CAP * ACK multi-prefix`.
- UnrealIRCd ends the ACK list with a space: `CAP * ACK :multi-prefix `.
- InspIRCd, UnrealIRCd, Solanum and soju turn on `cap-notify` by themselves
  after `CAP LS 302` (`CAP LIST` shows it); ergo does not.
- Solanum slows down the 5th and later CAP commands by about 1 s each.

## 2. CAP LS 302 output

Files: `results/02-14-caps-<server>.txt`.

- ergo: two lines, the first with `*`. Values:
  `sasl=PLAIN,EXTERNAL,SCRAM-SHA-256`,
  `draft/multiline=max-bytes=4096,max-lines=100`,
  `sts=duration=2765100,port=16697`, `draft/languages=17,en,...`.
- UnrealIRCd: two lines. Values: `sts=port=16700,duration=300`,
  `draft/multiline=max-bytes=1500,max-lines=7`,
  `unrealircd.org/plaintext-policy=user=allow,oper=deny,server=deny`. No
  `sasl` (no services).
- InspIRCd: one line. Only `sts` has a value (`sts=port=16698` on plain,
  `sts=duration=300` on TLS). No `sasl`: the module is loaded but no services
  server is linked.
- Solanum: one line, no values at all. It offers `sasl` with no value, even
  with no services.
- soju: one line of 589 bytes (more than 512), `sasl=PLAIN`. Each connection
  lists the caps in a different order.

```
+   0.008 a <- :ergo.lab CAP * LS * :account-notify account-tag ... draft/multiline=max-bytes=4096,max-lines=100 draft/persistence draft/pre-away
+   0.008 a <- :ergo.lab CAP * LS :draft/read-marker ... sasl=PLAIN,EXTERNAL,SCRAM-SHA-256 server-time setname standard-replies sts=duration=2765100,port=16697 userhost-in-names znc.in/playback znc.in/self-message
+   0.076 a <- :irc.solanum.lab CAP * LS :account-notify away-notify batch chghost extended-join multi-prefix sasl tls userhost-in-names account-tag cap-notify echo-message invite-notify labeled-response message-tags no-implicit-names server-time
```

## 3. NickServ identify before registration ends

Files: `results/03-identify-before-reg-<server>.txt`.

Variant 1 sends `PRIVMSG NickServ :identify ...` after NICK and USER but
before CAP END (what irc-client-ts does). ergo, InspIRCd, UnrealIRCd and
Solanum answer 451. soju answers nothing and drops it.

```
+   0.003 a -> PRIVMSG NickServ :identify someaccount somepassword
+   0.007 a <- :ergo.lab 451 * :You need to register before you can use that command
+   0.006 a <- :irc.a.lab 451 idfd531 PRIVMSG :You must be fully connected to use this command.
```

Variant 2 sends no CAP at all. Then registration ends at USER, and timing
decides: ergo handled the PRIVMSG after 001 (NickServ answered "Account does
not exist"); InspIRCd and UnrealIRCd still answered 451; Solanum gave no
reply within 1 s (it has `post_registration_delay = 2 seconds`).

## 4. CAP LS 302 and no CAP END

Files: `results/04-no-cap-end-<server>.txt`. Server PINGs were answered.

```
ergo:     +  60.007 a <- ERROR :Registration timeout: 1m0s
InspIRCd: +  21.072 a <- ERROR :Closing link: (ncep461@172.18.0.1) [Connection timeout]
Unreal:   +  40.754 a <- ERROR :Closing Link: ncep472[172.18.0.1] (Registration Timeout)
Solanum:  +  44.154 a <- ERROR :Closing Link: 172.18.0.1 (Connection timed out)
soju:     +  30.031 a <- :soju.lab ERROR :Connection registration timed out
```

soju's ERROR has a prefix. UnrealIRCd sent a PING cookie at once; it was
answered, and that did not end registration.

## 5. SASL PLAIN with a UTF-8 password (ergo)

File: `results/05-sasl-utf8-ergo.txt`.

Accounts were made with `PRIVMSG NickServ :REGISTER <password>`. The password
`pässwörd-日本` as UTF-8 logs in. `pässwörd` as UTF-8 logs in, but the same
password as Latin-1 (what `btoa` makes) fails. `btoa` of the `日本` payload
throws in Bun.

```
# a: utf10wi0 with "pässwörd-日本" as UTF-8; payload bytes: ...70c3a4737377c3b672642de697a5e69cac
+  10.023 a <- :ergo.lab 903 * :Authentication successful
# c: lat10wi1 with "pässwörd" as Latin-1 (btoa); payload bytes: ...70e4737377f67264
+  10.440 c <- :ergo.lab 904 * :SASL authentication failed: Invalid account credentials
# btoa() of the "pässwörd-日本" payload in Bun: InvalidCharacterError: The string contains invalid characters.
```

## 6. A line longer than 512 bytes from the client

Files: `results/06-long-line-<server>.txt`. Client a sent PRIVMSG lines of
505, 512, 513, 600, 1000 and 3000 bytes (with CRLF) to a channel; b listened.

- ergo refuses every one with 417 and relays nothing. Lines of 505 and 512
  bytes fit as sent but not with the relay prefix, so they get a different
  417 text.
- InspIRCd and Solanum relay all six, cut: b gets six lines of exactly 512
  bytes. No error goes to the sender.
- UnrealIRCd also cuts to 512, but it adds fake lag for long input: the 3000
  byte line reached b after 22 s, and a's PING was answered after 28 s.
- soju passes the line to ergo, and gives back ergo's 417.

```
+   0.315 a <- :ergo.lab 417 pa24iq0 :Line too long to be relayed without truncation
+   3.317 a <- :ergo.lab 417 pa24iq0 :Input line too long
# b received: 512 bytes, 512 bytes, 512 bytes, 512 bytes, 512 bytes, 512 bytes   (InspIRCd)
```

## 7. Flood: 50 PRIVMSG in a burst

Files: `results/07-flood-<server>.txt`. a sent 50 short PRIVMSG lines at once,
then a PING; b counted the lines.

| Server | Result | Time to deliver 50 | Rate after the burst |
|---|---|---|---|
| ergo | no disconnect | 23.6 s | 5 at once, then 2 per s |
| InspIRCd | no disconnect | 41.9 s | about 1 per s |
| UnrealIRCd | no disconnect | 41.5 s | about 1 per s |
| Solanum | `ERROR :Closing Link: 172.18.0.1 (Excess Flood)`; b got 11 | - | - |
| soju | no disconnect; soju queues | 99 s | 0.5 s apart, then 2 s apart |

ergo with 200 lines: no disconnect, 99.2 s. soju answers PING itself at once,
so a PING does not measure soju's queue. A safe rate for every server here is
1 line per 2 s after a burst of 4. On Solanum the limit is
`client_flood_max_lines = 20` lines in the receive queue
(`client_flood_burst_max = 5`, then 2 per s).

```
# 50 short PRIVMSG at once: a WAS DISCONNECTED; PONG for the burst never came; b got 11 PRIVMSG
# 50 short PRIVMSG at once: a got: ERROR :Closing Link: 172.18.0.1 (Excess Flood)
```

## 8. JOIN with 45 channels of 12 characters (589 bytes)

Files: `results/08-join-many-<server>.txt`.

- ergo: `417 :Input line too long`; no channel joined.
- InspIRCd: cuts the line at 512 bytes and joins 39 channels. The 39th is a
  channel nobody asked for, with a cut name: `#j88438xxxx` instead of
  `#j88438xxxxx`. This is honk issue S3.
- UnrealIRCd: joins 10, then `405 ... :You have joined too many channels`
  (default `maxchannelsperuser 10`; CHANLIMIT=#:10).
- Solanum: joins 15 (`max_chans_per_user = 15`), then 405 for the rest of the
  cut line; its last 405 names the cut channel `#j75238xxxx`.
- soju: takes the 589-byte line (its LINELEN is 4096) and joins all 45 on
  ergo, one by one, over about 90 s.

A JOIN of 15 short channels (under 512 bytes) joins all 15 on ergo,
InspIRCd and Solanum, and 10 on UnrealIRCd.

## 9. Rejoining a +k channel without the key

Files: `results/09-key-rejoin-<server>.txt`.

```
ergo:     +   1.026 b2 <- :ergo.lab 475 kb1fsd4 #key1fs4 :Cannot join channel (+k)
InspIRCd: +   4.058 b2 <- :irc.a.lab 475 kb1gkl6 #key1fs5 :Cannot join channel (incorrect channel key)
Unreal:   +   1.614 b2 <- :irc.unreal.lab 475 kb1g8p5 #key1fs5 :Cannot join channel (+k)
Solanum:  +   7.261 b2 <- :irc.solanum.lab 475 kb1hfn7 #key1fs5 :Cannot join channel (+k) - bad key
```

soju: the bouncer stays in the channel when the client goes away. After a
client reconnect, a JOIN without the key gets soju's own JOIN and NAMES, not
475. The soju file also has a second part where an oper KILLs soju's
connection to ergo, so soju itself must rejoin; see the note at the end of
this section.

The second part worked: an oper KILLed soju's connection, soju connected
again at once and rejoined the +k channel with the key it had stored from
the client's `JOIN #key2w4 sekrit`:

```
+  10.099 op -> KILL goose :lab reconnect test
+  10.100 op <- :goose!~u@izsqe3sa8e9w2.irc QUIT :Killed by ko2w40: lab reconnect test
+  10.104 op <- :goose!~u@izsqe3sa8e9w2.irc JOIN #key2w4
```

So behind soju, a client never needs the key again.

## 10. Netsplit and netjoin batches

File: `results/10-netsplit-insp-a.txt`. Client a on insp-a (with `batch`),
three clients on insp-b, all in one channel. An oper sent `SQUIT irc.b.lab`;
autoconnect linked the servers again 3 s later.

InspIRCd sends no `netsplit` or `netjoin` batch. a gets plain QUIT lines with
the two server names, then plain JOIN lines:

```
+   5.630 a <- @time=2026-11-28T12:38:07.041Z :sb1t763!sb1t763@172.18.0.1 QUIT :irc.a.lab irc.b.lab
+   8.703 a <- @time=2026-11-28T12:38:10.113Z :sb1t763!sb1t763@172.18.0.1 JOIN #split1qti * :sb1t763 probe
```

ergo cannot link servers. UnrealIRCd and Solanum run as one server each in
the lab, so they were NOT RUN (a second linked copy of each was not set up).

## 11. CHATHISTORY

Files: `results/11-chathistory-<server>.txt`, and `13-16-session-*.txt` for
ISUPPORT.

| | ergo | soju | UnrealIRCd |
|---|---|---|---|
| ISUPPORT | `CHATHISTORY=1000` and `draft/CHATHISTORY=1000` | `CHATHISTORY=1000` | `CHATHISTORY=50` |
| MSGREFTYPES | `msgid,timestamp` | `timestamp` | `msgid,timestamp` |
| `msgid=` reference | works | `FAIL CHATHISTORY INVALID_PARAMS ... :Invalid first bound` | works |
| `LATEST * 2000` | answered, no FAIL | `FAIL CHATHISTORY INVALID_PARAMS LATEST 2000 :Invalid limit` | unclear (see below) |
| `LATEST * 0` | all messages | empty batch | all messages |
| labeled request | `@label=L1` on the `BATCH +` line | wrapped in a `labeled-response` batch | wrapped in a `labeled-response` batch |
| `TARGETS` | `draft/chathistory-targets` batch | same | no reply seen |

Notes:

- UnrealIRCd keeps history only for channels with mode `+H` (the test sets
  `+H 100:1d`). Without it the batches are empty. Without `server-time`
  UnrealIRCd refuses with three NOTICE lines ("History request refused.").
- ergo marks the last page with a tag on the batch: `@draft/chathistory-end`.
  UnrealIRCd does the same.
- ergo had only 12 messages, so the cap at 1000 was not reached.
- UnrealIRCd: after `LATEST * 2000` and `LATEST * 0` (sent 0.5 s apart)
  only one batch came back, and TARGETS got no batch. So one of these three
  requests got no reply. The transcript can not tell which.
- InspIRCd and Solanum have no CHATHISTORY.

```
+   8.096 a <- @label=L1;time=2026-11-28T12:38:47.894Z :ergo.lab BATCH +8 chathistory #histfab
+  42.580 a <- @label=L1 BATCH +5 labeled-response
+  42.581 a <- @batch=5 BATCH +4 chathistory #hist1lga
```

## 12. Socket reads and UTF-8

File: `results/12-read-split-ergo.txt`. 40 clients sent 200 lines of
`é😀日本語ü` text; a reader fetched them with `CHATHISTORY LATEST * 1000`,
on plain and on TLS, with each read logged.

- Bun's `data` events on localhost were large (up to 68948 bytes) and all 39
  of them ended at a line end. None split a character. ergo writes whole
  lines, and on localhost nothing cuts them.
- The same bytes cut into 4096-byte pieces, which is what honk's
  `NodeSocketConn.read` does, put 10 cuts (plain) and 12 cuts (TLS) inside a
  UTF-8 character:

```
# ergo: the same 112190 bytes cut in 4096-byte reads (like NodeSocketConn.read): 10 cuts fall inside a UTF-8 char; first offset 20480: bytes before 97a5e6 | after 9cace8
```

So the damage in honk issue T1 comes from the 4096-byte copy, not from Bun.
On a real network, TCP segments and TLS records can also end inside a
character; that was not seen on localhost. NAMES with 500 non-ASCII nicks was
NOT RUN: every server here uses ASCII nick rules by default.

## 13. ISUPPORT

Files: `results/13-16-session-<server>.txt` (full 005 lines),
`results/13-ergo-network-space.txt`, `results/s24-isupport-escape-insp-a.txt`.

The network name was set with a space on each server:

- ergo refuses to start: ``bad isupport token (cannot be sent as IRC
  parameter): `NETWORK=Honk Lab` `` (the lab now uses `HonkLab`).
- InspIRCd escapes it: `NETWORK=Insp\x20Lab`. With `network="a=b c"` it
  sends `NETWORK=a\x3Db\x20c`.
- UnrealIRCd changes the space to a dash: `NETWORK=Unreal-Lab`.
- Solanum cuts at the space: `NETWORK=Solanum` (configured "Solanum Lab").
- soju repeats ergo's tokens and adds `BOUNCER_NETID=1`. Its 005 lines target
  `*`, not the nick, and end in `:are supported`.

Full 005 lines (one session each):

```
ergo:
:ergo.lab 005 sessfr20 AWAYLEN=390 BOT=B CASEMAPPING=ascii CHANLIMIT=#:100 CHANMODES=Ibe,k,fl,CEMRUimnstu CHANNELLEN=64 CHANTYPES=# CHATHISTORY=1000 ELIST=U EXCEPTS EXTBAN=,m FORWARD=f INVEX :are supported by this server
:ergo.lab 005 sessfr20 KICKLEN=390 MAXLIST=beI:100 MAXTARGETS=4 MODES MONITOR=100 MSGREFTYPES=msgid,timestamp NETWORK=HonkLab NICKLEN=32 PREFIX=(qaohv)~&@%+ SAFELIST SAFERATE STATUSMSG=~&@%+ TARGMAX=NAMES:1,LIST:1,KICK:,WHOIS:1,USERHOST:10,PRIVMSG:4,TAGMSG:4,NOTICE:4,MONITOR:100 :are supported by this server
:ergo.lab 005 sessfr20 TOPICLEN=390 UTF8ONLY WHOX draft/CHATHISTORY=1000 :are supported by this server
InspIRCd:
:irc.a.lab 005 sessfr31 ACCOUNTEXTBAN=account,R AWAYLEN=200 CASEMAPPING=ascii CHANLIMIT=#:100 CHANMODES=b,k,Hfjl,MRimnprst CHANNELLEN=60 CHANTYPES=# ELIST=CMNTU EXTBAN=,RU HOSTLEN=64 KEYLEN=30 KICKLEN=300 :are supported by this server
:irc.a.lab 005 sessfr31 LINELEN=512 MAXLIST=b:100 MAXTARGETS=20 MODES=20 MONITOR=30 NAMELEN=130 NETWORK=Insp\x20Lab NICKLEN=30 PREFIX=(ov)@+ SAFELIST SAFERATE STATUSMSG=@+ :are supported by this server
:irc.a.lab 005 sessfr31 TOPICLEN=330 USERLEN=10 USERMODES=,,s,NRikorw WHOX :are supported by this server
UnrealIRCd:
:irc.unreal.lab 005 sessfr32 ACCOUNTEXTBAN=account,a AWAYLEN=307 BOT=B CASEMAPPING=ascii CHANLIMIT=#:10 CHANMODES=beI,fkL,lFH,cdimnprstzCDGKMNOPQRSTVZ CHANNELLEN=32 CHANTYPES=# CHATHISTORY=50 CLIENTTAGDENY=*,-draft/typing,-typing,-draft/channel-context,-draft/reply,-reply DEAF=d ELIST=MNUCT :are supported by this server
:irc.unreal.lab 005 sessfr32 EXCEPTS EXTBAN=~,acfijmnpqrtACFGOST INVEX KICKLEN=307 KNOCK MAP MAXLIST=b:60,e:60,I:60 MAXNICKLEN=30 MINNICKLEN=0 MODES=12 MONITOR=128 MSGREFTYPES=msgid,timestamp :are supported by this server
:irc.unreal.lab 005 sessfr32 NAMELEN=50 NAMESX NETWORK=Unreal-Lab NICKLEN=30 PREFIX=(qaohv)~&@%+ QUITLEN=307 SAFELIST SILENCE=15 STATUSMSG=~&@%+ TARGMAX=DCCALLOW:,ISON:,JOIN:,KICK:4,KILL:,LIST:,NAMES:1,NOTICE:1,PART:,PRIVMSG:4,SAJOIN:,SAPART:,TAGMSG:1,USERHOST:,USERIP:,WATCH:,WHOIS:1,WHOWAS:1 TOPICLEN=360 UHNAMES :are supported by this server
:irc.unreal.lab 005 sessfr32 USERIP WALLCHOPS WATCH=128 WATCHOPTS=A WHOX :are supported by this server
Solanum:
:irc.solanum.lab 005 sess1fcb0 ETRACE KNOCK SAFELIST ELIST=CMNTU MONITOR=100 FNC WHOX CALLERID=g CHANTYPES=#& EXCEPTS INVEX CHANMODES=eIbq,k,flj,CFLPQcgimnprstz :are supported by this server
:irc.solanum.lab 005 sess1fcb0 CHANLIMIT=#&:15 PREFIX=(ov)@+ MAXLIST=bqeI:100 MODES=4 NETWORK=Solanum STATUSMSG=@+ CASEMAPPING=rfc1459 NICKLEN=16 MAXNICKLEN=31 CHANNELLEN=50 TOPICLEN=390 DEAF=D :are supported by this server
:irc.solanum.lab 005 sess1fcb0 TARGMAX=NAMES:1,LIST:1,KICK:1,WHOIS:1,PRIVMSG:4,NOTICE:4,ACCEPT:,MONITOR: CLIENTTAGDENY=* :are supported by this server
soju:
:soju.lab 005 * AWAYLEN=390 BOT=B BOUNCER_NETID=1 CASEMAPPING=ascii CHANLIMIT=#:100 CHANMODES=Ibe,k,fl,CEMRUimnstu CHANNELLEN=64 CHANTYPES=# CHATHISTORY=1000 ELIST=U EXCEPTS EXTBAN=,m INVEX :are supported
:soju.lab 005 * KICKLEN=390 MAXLIST=beI:100 MAXTARGETS=4 MODES MONITOR=100 MSGREFTYPES=timestamp NETWORK=HonkLab NICKLEN=32 PREFIX=(qaohv)~&@%+ SAFELIST STATUSMSG=~&@%+ TARGMAX=NAMES:1,LIST:1,KICK:,WHOIS:1,USERHOST:10,PRIVMSG:4,TAGMSG:4,NOTICE:4,MONITOR:100 TOPICLEN=390 :are supported
:soju.lab 005 * UTF8ONLY WHOX draft/ACCOUNTREQUIRED soju.im/SAFERATE :are supported
```

Things to note: Solanum uses `CASEMAPPING=rfc1459` and `CHANTYPES=#&`;
InspIRCd sends `LINELEN=512` and no TARGMAX; UnrealIRCd does not tag its 005
lines with `time=` even with server-time.

## 14. STS

Files: `results/02-14-caps-<server>.txt`.

| Server | Plain connection | TLS connection |
|---|---|---|
| ergo | `sts=duration=2765100,port=16697` | the same |
| InspIRCd | `sts=port=16698` | `sts=duration=300` |
| UnrealIRCd | `sts=port=16700,duration=300` | the same |
| Solanum | no sts (no support in the source) | - |
| soju | no sts | - |

InspIRCd needs `<sts:port>` to be a TLS port it listens on itself, so the lab
binds TLS on 16698 inside the container too. A `CAP LS` (no 302) sent after
`CAP LS 302` on the same connection still gets values on ergo and
UnrealIRCd, but not on InspIRCd (`sts` with no value).

## 15. Bans: what a fatal error looks like

Files: `results/15-ban-{kline,dline}-<server>.txt` (oper side) and
`...-victim.txt` (the banned client, run in a container on the compose
network). Each ban is set while the victim is connected, then the victim
reconnects.

ergo (no 465 at all):

```
+   3.186 v <- :victim54!~u@7y76wanc23pdn.irc QUIT :You have been banned from this server (lab kline test)
+   3.186 v <- ERROR :You have been banned from this server (lab kline test)
reconnect, K-line: v2 <- :victim2251!~u@... QUIT :You are banned from this server (lab kline test)
                   v2 <- ERROR :You are banned from this server (lab kline test)
reconnect, D-line: v2 <- ERROR :You are banned from this server (lab dline test)
```

InspIRCd:

```
+   3.162 v <- :irc.a.lab 465 victim69 :You're banned! Email lab@localhost with the ERROR line below for help.
+   3.163 v <- ERROR :Closing link: (banme@172.18.0.8) [K-lined: lab kline test]
reconnect, K-line: v2 <- :irc.a.lab 465 * :You're banned! ...
                   v2 <- ERROR :Closing link: (386AAAAB0@172.18.0.8) [K-lined: lab kline test]
Z-line (D-line): same 465, then ERROR :Closing link: (banme@172.18.0.8) [Z-lined: lab zline test]
reconnect, Z-line: the socket closes with no line at all
```

UnrealIRCd (465, a NOTICE with the same text, then ERROR):

```
+   3.416 v <- :irc.unreal.lab 465 victim383 :You are not welcome on this server. K-Lined: lab kline test. Email lab@localhost for more information. [ID: KED3QSW45VB]
+   3.417 v <- ERROR :Closing Link: victim383[honklab-victim-unreal.honklab_default] (Banned (K-Lined): lab kline test [ID: KED3QSW45VB])
reconnect, Z-line: the socket closes with no line at all
```

Solanum:

```
+   3.156 v <- :irc.solanum.lab 465 victim2 :You are banned from this server- Temporary K-line 5 min. - lab kline test (2026/11/28 12.46)
+   3.156 v <- ERROR :Closing Link: 172.18.0.8 (Connection closed)
reconnect, K-line: v2 <- 465 ... then ERROR :Closing Link: honklab-victim-solanum.honklab_default (*** Banned )
reconnect, D-line: v2 <- ERROR :*** Banned: Temporary D-line 5 min. - lab dline test (2026/11/28 12.46)
```

So: a 465 is the clearest sign, but ergo never sends it, and a reconnect
after a Z-line on InspIRCd or UnrealIRCd shows nothing at all. A text match
on "banned" in ERROR works on ergo and Solanum only.

## 16. Numerics not in irc-client-ts

File: `results/16-unknown-numerics-all.txt` (made by `tests/c16-numerics.ts`
from all transcripts; it lists one example line for each).

- 338 (WHOIS actual host): ergo, InspIRCd, Solanum, soju.
- 379 (WHOIS modes): ergo, InspIRCd, UnrealIRCd, soju.
- 378 (WHOIS host): UnrealIRCd.
- 417 (input too long): ergo, soju.
- Commands: `CHATHISTORY` (TARGETS lines, ergo and soju) and `BOUNCER` (soju).

The session covered: registration, MOTD, JOIN, MODE, TOPIC, NAMES, WHO,
WHOIS, WHOWAS, AWAY, MONITOR, LUSERS, VERSION, TIME, ADMIN, INFO, LIST,
STATS, USERHOST, ISON, errors, PART, bans, history.

## 17. draft/multiline (ergo, and UnrealIRCd too)

File: `results/17-multiline-<server>.txt`. a (multiline, echo-message)
sent a batch of 4 lines, the 2nd with `draft/multiline-concat`, the 4th
empty. b has multiline; c has not.

ergo:

```
+   0.522 a <- @label=ml1;time=...;msgid=35d7... :ma1gwm0!~u@... BATCH +1 draft/multiline #ml1gwm
+   0.522 a <- @batch=1;draft/multiline-concat :ma1gwm0!~u@... PRIVMSG #ml1gwm :same line
+   0.522 b <- @time=...;msgid=35d7... :ma1gwm0!~u@... BATCH +kmj2sa8i97mfa draft/multiline :#ml1gwm
+   0.522 b <- :ma1gwm0!~u@2sqdpjtrqbdtu.irc BATCH :-kmj2sa8i97mfa
+   0.521 c <- @time=... :ma1gwm0!~u@... PRIVMSG #ml1gwm :first line, 
+   0.521 c <- @time=... :ma1gwm0!~u@... PRIVMSG #ml1gwm :same line
+   0.521 c <- @time=... :ma1gwm0!~u@... PRIVMSG #ml1gwm :second line
```

- The echo to a is a batch with the label on `BATCH +`. b gets the same
  batch with the same msgid, but with the channel and the `-ref` as trailing
  parameters (`:#ml1gwm`, `:-kmj2...`). A parser that reads `BATCH :-x`
  literally breaks here.
- c (no multiline) gets one PRIVMSG per line: the concat is not applied and
  the empty line is dropped.
- 101 lines: `FAIL BATCH MULTILINE_MAX_LINES 100 :Multiline batch line limit
  100 exceeded`, then `FAIL BATCH INVALID_PARAMS :Corrupt BATCH` for the
  closing `BATCH -`.
- The next batch (5 lines of 400 bytes, under max-bytes) reached a and b as
  an empty batch with no lines. It looks like the earlier failure left ergo
  in a bad state for that batch. One run only.

UnrealIRCd: same shape, but its echo puts `label=ml1` on every line in the
batch. 8 lines give `FAIL BATCH MULTILINE_MAX_LINES 7 :Too many lines in
batch`; 2000 bytes give `FAIL BATCH MULTILINE_MAX_BYTES 1500 :Too many bytes
in batch`.

## 18. soju

Files: `results/18-soju-soju.txt`, `results/s27-soju-upstream-down-soju.txt`,
`results/s19-idle-ping-soju.txt`.

- Replayed JOINs: right after 001 soju sends JOIN, 353 and 366 for every
  channel, with soju's own source (`:goose!goose@172.18.0.1`) and no tags.
  Live JOINs have ergo's source (`goose!~u@izsqe3sa8e9w2.irc`) and
  time/msgid tags. Its 353 and 366 target `*`.
- `BOUNCER_NETID=1` is in 005 on a bound connection.
- With `soju.im/bouncer-networks` soju sends, without being asked, a
  `soju.im/bouncer-networks` batch after the MOTD; `BOUNCER LISTNETWORKS`
  sends it again. The attribute order changes each time.
- CHATHISTORY TARGETS on a bound connection works (a
  `draft/chathistory-targets` batch). On the control connection (no network)
  it is an empty batch.
- 001 uses the upstream nick (`goose`) even when NICK was `notgoose`.

```
+   0.093 ctl <- BATCH +1 soju.im/bouncer-networks
+   0.093 ctl <- @batch=1 BOUNCER NETWORK 1 realname=goose;tls=0;host=ergo;port=6667;name=ergo;state=connected;nickname=goose
+   2.192 b <- :goose!goose@172.18.0.1 JOIN #key1hkc
+  17.207 b <- @batch=2 CHATHISTORY TARGETS #saees 2026-11-28T12:55:27.775Z
```

## 19 to 24. Extra claims (from irc-specs.md "Findings" and "Things to keep in mind")

Files: `results/19-extras-<server>.txt`, `results/21-server-time-format-all.txt`.

- 19 (S7): `NICK john.smith` gets 432 everywhere. A 40-char nick gets 432
  on ergo and InspIRCd; UnrealIRCd and Solanum cut it to 30 and 16 and
  accept it (001 comes with the cut nick).
- 20 (S5): `USER goose 0 *` and `USER goose 0 * :` both get 461 on all four.
  So an empty realname fails like a missing one.
- 21: all 1893 `time=` values in all transcripts match
  `YYYY-MM-DDThh:mm:ss.sssZ`.
- 22: `@+draft/reply=abc\` (a lone backslash at the end): ergo relays
  `+draft/reply=abc` (dropped, as the spec says); InspIRCd relays
  `+draft/reply=abc\` unchanged; UnrealIRCd and Solanum remove the tag.
  Escapes (`a\sb\:c\\d`) pass unchanged on ergo and InspIRCd.
- 23 (L3): `AUTHENTICATE PLAIN` without `CAP REQ sasl`: ergo answers
  `AUTHENTICATE +` (it goes on); InspIRCd `421 ... :You must request the sasl
  capability to use this command`; UnrealIRCd and Solanum send nothing.
- 24 (S5): two leading spaces in a PRIVMSG reach the other client, and
  `TOPIC #c :` clears the topic, on all four.

```
+   6.884 b <- @time=...;msgid=386~1795867901~82;+draft/reply=abc\ :pa20tf8!pa20tf8@172.18.0.1 PRIVMSG #ex20te :tag value ends in a backslash
+   4.870 b <- @time=...;msgid=thnm...;+draft/reply=abc :pa20tka!~u@2sqdpjtrqbdtu.irc PRIVMSG #ex20tk :tag value ends in a backslash
```

## Claims from batches-send.md (section 5)

| # | Claim | Result | File |
|---|---|---|---|
| B1 | ergo: after 5 fast lines, 500 ms apart; never disconnected, also with 200 lines | CONFIRMED (echoes 0.5 s apart; 200 lines in 99 s, no kill) | `07-flood-ergo.txt`, `11-chathistory-ergo.txt` |
| B2 | ergo: PING counts toward fakelag | CONFIRMED (5+5 PING+5 took 6.08 s, the same as 15 PRIVMSG) | `07-flood-ergo.txt` |
| B3 | InspIRCd: 30 x 510-byte PRIVMSG give RecvQ exceeded; 15 do not | CONFIRMED (`ERROR :Closing link: (pauw7e@172.18.0.1) [RecvQ exceeded]`; 15 delivered in 6 s) | `07-flood-insp-a.txt` |
| B4 | InspIRCd with `fakelag="no"`: 11 fast lines give Excess Flood | NOT RUN (needs a second config; the lab keeps the example's `fakelag="yes"`) | - |
| B5 | InspIRCd: PONG costs 0, PING costs 1000 | REFUTED here: 20 PONG + 1 PRIVMSG took 13.0 s, 20 PING + 1 PRIVMSG 12.6 s; both are lagged | `07-flood-insp-a.txt` |
| B6 | InspIRCd cuts a 600-byte PRIVMSG; ergo answers 417 | CONFIRMED | `06-long-line-*.txt` |
| B7 | ergo: fits as sent but not after the prefix gives 417 "Line too long to be relayed without truncation" | CONFIRMED (505 and 512 bytes) | `06-long-line-ergo.txt` |
| B8 | ergo: labeled CHATHISTORY is `@label=x BATCH +r chathistory`, no wrapper | CONFIRMED | `11-chathistory-ergo.txt` |
| B9 | soju: labeled CHATHISTORY shape | wrapped: `@label=L1 BATCH +5 labeled-response` around the chathistory batch | `11-chathistory-soju.txt` |
| B10 | soju: labeled single-target PRIVMSG gets a labeled echo; `PRIVMSG a,b` gets no label | CONFIRMED | `18-soju-soju.txt` |
| B11 | soju: labeled `JOIN #a,#b` gets no ACK | CONFIRMED (JOINs come with no label and no ACK). A labeled PART gets the label on the echo. | `18-soju-soju.txt` |
| B12 | soju: `LATEST * 2000` gives FAIL; ergo clamps and answers | soju CONFIRMED; ergo answered with no FAIL (only 12 messages, so the clamp itself was not seen) | `11-chathistory-*.txt` |
| B13 | ergo: a multiline message in history is nested in the chathistory batch | CONFIRMED (`@...;batch=9 BATCH +a draft/multiline #histfab`) | `11-chathistory-ergo.txt` |
| B14 | ergo: 101 lines give `FAIL BATCH MULTILINE_MAX_LINES 100` | CONFIRMED | `17-multiline-ergo.txt` |
| B15 | InspIRCd: JOIN of 15 channels joins all 15 although TARGMAX says JOIN:10 | All 15 joined, CONFIRMED; but InspIRCd 4.12.1 sends no TARGMAX at all | `08-join-many-insp-a.txt` |
| B16 | InspIRCd: labeled PRIVMSG with echo-message has the label on the echo | CONFIRMED (also has `inspircd.org/echo`) | `19-extras-insp-a.txt` |
| B17 | Does any server send netsplit/netjoin batches? | InspIRCd: no. Others not linked. | `10-netsplit-insp-a.txt` |

## Claims from session.md (section 5)

| # | Claim | Result | File |
|---|---|---|---|
| S1 | ergo NAKs the whole REQ and echoes the list | CONFIRMED | `01-cap-nak-ergo.txt` |
| S2 | soju NAKs the whole REQ in one line | CONFIRMED | `01-cap-nak-soju.txt` |
| S3 | InspIRCd NAKs the whole REQ; `CAP REQ :sts` gets NAK | CONFIRMED (`CAP stsvxz1 NAK :sts`) | `s03-cap-req-sts-insp-a.txt` |
| S4 | ergo splits LS 302 with `*`, and a long ACK into lines with no `*` | CONFIRMED (498-byte REQ: ACK of 547 bytes, then `CAP * ACK userhost-in-names`). A REQ over 512 bytes gets `417 * :Input line too long`. Requesting `ergo.chat/nope` gets `ERROR :Requesting the ergo.chat/nope client capability is forbidden` and a disconnect. | `s04-s06-cap-ack-split-ergo.txt`, `s04b-req-ergo-nope-ergo.txt` |
| S5 | soju sends CAP LS as one line, even when long | CONFIRMED (589 bytes) | `02-14-caps-soju.txt` |
| S6 | ergo ACKs `CAP REQ :sts` | CONFIRMED (`CAP * ACK sts`) | `s04-s06-cap-ack-split-ergo.txt` |
| S7 | soju sends 903 with no 900, 900 later | CONFIRMED (903 before CAP END; 900 after 001) | `18-soju-soju.txt` |
| S8 | ergo answers `AUTHENTICATE FOO` with 904, not 908 | CONFIRMED (`904 * :SASL authentication failed`) | `s08-sasl-unknown-mech-ergo.txt` |
| S9 | CAP END right after the payload, before 903 | ergo: login works (900, 903, 001). soju: login works (903, 001), no 906. InspIRCd: N/A (no services) | `s09-s12-*.txt` |
| S10 | UTF-8 password with SASL PLAIN on ergo | CONFIRMED (claim 5) | `05-sasl-utf8-ergo.txt` |
| S11 | ergo SCRAM-SHA-256 with `scram.ts` | NOT RUN (time) | - |
| S12 | 400-byte base64 payload then `AUTHENTICATE +` works on ergo and soju | CONFIRMED: both read it as one payload and answer 904 for the wrong password, as meant | `s09-s12-*.txt` |
| S13 | InspIRCd with no services: sasl offered with no value, or not offered | not offered | `02-14-caps-insp-a.txt` |
| S14 | ergo sends 433 only after CAP END | CONFIRMED (433 came right after CAP END, 2 s after NICK) | `s14-s15-nick-in-use-timing-ergo.txt` |
| S15 | ergo answers a nick longer than NICKLEN with 432, no cut | CONFIRMED | same, and `19-extras-ergo.txt` |
| S16 | InspIRCd: `NICK <UUID>` and `433 <old> :Nickname overruled.` | NICK part CONFIRMED (`NICK :386AAAACP`); the 433 has three params: `433 ovr10fa7 ovr10fa7 :Nickname overruled.` | `s16-nick-overrule-insp-a.txt` |
| S17 | soju 001 uses the upstream nick | CONFIRMED (NICK notgoose, `001 goose`) | `18-soju-soju.txt` |
| S18 | Registration timeouts and texts (ergo 60 s, soju 30 s with prefix, InspIRCd text) | CONFIRMED (InspIRCd after 21 s) | `04-no-cap-end-*.txt` |
| S19 | soju sends no PING to an idle client for 5 minutes or more | CONFIRMED (0 PINGs in 6 minutes) | `s19-idle-ping-soju.txt` |
| S20 | InspIRCd drops a client that answers PING with something else; ergo counts any line | InspIRCd CONFIRMED (`ERROR :Closing link: (...) [Ping timeout: 2 minutes]` after 240 s). ergo CONFIRMED (still open after 5 min). UnrealIRCd and Solanum also keep the client (5 and 6 min) | `s20-ping-not-pong-*.txt` |
| S21 | InspIRCd K-line: 465 then ERROR; ergo: ERROR with no 465 | CONFIRMED (texts in claim 15) | `15-ban-*` |
| S22 | ergo's throttle text after many fast connects | NOT RUN: the lab raises ergo's ip-limits on purpose | - |
| S23 | soju sends 005 again after the upstream connects, with `-TOKEN` lines, target `*` | 005 again: CONFIRMED (each line in its own `draft/isupport` batch with extended-isupport); target `*`: CONFIRMED; `-TOKEN`: not seen in this run | `s27-soju-upstream-down-soju.txt` |
| S24 | InspIRCd escapes `=` as `\x3D` | CONFIRMED (`NETWORK=a\x3Db\x20c`) | `s24-isupport-escape-insp-a.txt` |
| S25 | STS values on plain and TLS | CONFIRMED (claim 14 table) | `02-14-caps-*.txt` |
| S26 | Bun checks the IP SAN with no servername | CONFIRMED: with the IP SAN, connects; without it, `ERR_TLS_CERT_ALTNAME_INVALID`. With servername `localhost` and host 127.0.0.1 it checks `localhost` and connects. servername `127.0.0.1` throws `ERR_INVALID_ARG_VALUE` | `s26-bun-tls-ip-san-bun.txt` |
| S27 | soju sends `CAP DEL sasl` before 001 when the upstream is down | CONFIRMED (`CAP * DEL sasl`, then after the upstream came back `CAP goose NEW sasl=PLAIN,ANONYMOUS`) | `s27-soju-upstream-down-soju.txt` |

## Surprises

- InspIRCd joins the wrong, cut channel on a long JOIN (claim 8), with no
  error. Solanum's 405 also names a cut channel.
- Solanum kills a client for 50 quick lines (Excess Flood); every other
  server lags it instead.
- ergo sends `BATCH :-ref` and `... draft/multiline :#chan` to a multiline
  receiver: the last parameter is in trailing form.
- Requesting the cap `ergo.chat/nope` gets you disconnected from ergo. A
  client that requests "all offered caps" must leave it out.
- soju's numerics often target `*` (005, 353, 366), and its CAP LS is one
  589-byte line.
- UnrealIRCd keeps history only with channel mode +H and refuses history to
  clients without server-time.
- A reconnect after a Z-line on InspIRCd or UnrealIRCd gets no line at all:
  the socket just closes.
- In the lab setup itself: Solanum on debian-slim hangs every client at
  "Looking up your hostname" unless `netbase` is installed (its resolver
  needs /etc/services).

## ZNC

ZNC 1.9.1 (official image `znc:1.9.1`) with the third-party playback module
(jpnurmi/znc-playback, commit 8dd128b) built in, in front of ergo. Service
`znc`, ports 16673 (plain) and 16703 (TLS, the lab's `certs/cert.pem`). User
`goose`, password `labpass`, network `ergo`, nick `zgoose` on ergo. Global
modules `playback` and `corecaps`, network module `buffextras`. The lab sets
`AutoClearChanBuffer = false` (ZNC's default is true); claim Z5b checks the
default. Tests: `tests/znc.ts`, `tests/znc-ping.ts`, `tests/znc-autoclear.ts`.
Runs were made on 2026-11-28.

| # | Claim | Result | File |
|---|---|---|---|
| Z1 | CAP LS 302: caps, values, lines | 1 line, no values, no `*`; target `unknown-nick`. Before the network is bound: `batch cap-notify echo-message multi-prefix server-time userhost-in-names znc.in/batch znc.in/playback znc.in/self-message znc.in/server-time-iso`. After 001, CAP NEW adds `account-notify account-tag away-notify extended-join` (from `corecaps`). No sasl, chghost, message-tags, labeled-response, invite-notify, setname | `znc-caps-znc.txt`, `znc-caps-nocorecaps-znc.txt` |
| Z2 | Login forms; SASL | `PASS goose/ergo:labpass`, `PASS labpass` + `USER goose/ergo`, `PASS goose:labpass` all work. Wrong password: `464 :Invalid Password` and close. No PASS: 464 and two NOTICEs, then a late PASS still works. SASL: N/A (not offered; `CAP REQ :sasl` is NAKed, AUTHENTICATE gets no reply) | `znc-login-znc.txt` |
| Z2b | 001 and 005 | ZNC replays ergo's 001-005 and MOTD, with the time tag of the moment ZNC got them from ergo (minutes old). 001 uses the client's NICK, then `NICK :zgoose` follows. No BOUNCER_NETID. `NETWORK=HonkLab` is ergo's. An unknown network gives `001 zgoose :Welcome to ZNC` from `irc.znc.in` and a *status notice | `znc-login-znc.txt` |
| Z3 | Buffer on connect | JOIN, 353, 366 per channel, then the buffer in a `znc.in/playback` batch (with `batch`), or plain lines with `[hh:mm:ss] ` put into the text (no server-time). Not a chathistory batch | `znc-connect-znc.txt` |
| Z3b | Batch and time format | `:znc.in BATCH +<md5 of target> znc.in/playback <target>`. The reference is the MD5 of the channel or nick, so it is the same on every connect. `time=` is always `YYYY-MM-DDThh:mm:ss.sssZ` | `znc-connect-znc.txt` |
| Z4 | znc.in/playback module | With the cap, the buffer is not sent on connect, but an empty batch per buffer is. `PLAY * 0`, `PLAY #c <from>`, `PLAY #c <from> <to>` work, and use the same batch. `from` and `to` are Unix seconds with a fraction. An ISO time is read as the number 2026 (all lines). `PLAY #nosuch 0` gets no reply | `znc-playback-znc.txt` |
| Z5 | Lines sent while the client was away | Come back in the `znc.in/playback` batch with their real times: PRIVMSG, NOTICE, ACTION, and (buffextras) joins, parts and quits as `*buffextras` PRIVMSGs. Private messages get their own batch, target = the other nick | `znc-away-znc.txt` |
| Z5b | Default `AutoClearChanBuffer = true` | Setting it clears the buffers at once. A reconnect then gets only the lines from while no client was attached; a channel with no new lines gets no batch at all | `znc-autoclear-znc.txt` |
| Z6 | echo-message, znc.in/self-message | ZNC makes the echo itself (its own time, no msgid). Every other ZNC client on the network gets a client's channel line, with or without any cap. Private messages go to other clients only with `znc.in/self-message`. TAGMSG and client tags (`@label`, `+typing`) are dropped | `znc-echo-znc.txt` |
| Z7 | Upstream reconnect: rejoin, CAP DEL/NEW | Yes. On the drop: one `CAP DEL` line per cap (the 4 corecaps caps), no PART. On the reconnect: one `CAP NEW` per cap, then ergo's 001-005 and MOTD again, then JOINs 4 s later. Caps the client had are not turned on again: it must REQ them after the NEW | `znc-upstream-znc.txt` |
| Z8 | PING to an idle client | `PING :ZNC` every 30 s. A client that never answers gets `ERROR :Closing link: Timeout` after 183 s | `znc-ping-znc.txt` |
| Z9 | Flood control to the upstream | Yes, defaults `FloodRate = 2.00` (seconds per line) and `FloodBurst = 9`: 50 lines reached ergo over 88 s, one each 2 s after the burst. The client is never slowed; other ZNC clients get all 50 at once | `znc-flood-znc.txt` |
| Z10 | Client line over 512 bytes | ZNC passes it on unchanged (ergo answers 417, which reaches the client), but still puts it in the buffer and echoes it. A line over 4096 bytes with CRLF: `ERROR :Closing link: Too long raw line` | `znc-long-znc.txt`, `znc-long-limit*-znc.txt` |
| Z10b | JOIN of 45 channels (589 bytes) | Passed on as one line; ergo answers 417, none joined. ZNC still adds all 45 to its list (a PART later gets 45 `Removing channel` notices) | `znc-long-znc.txt` |
| Z11 | labeled-response | Not offered. `CAP REQ :labeled-response` is NAKed; a `@label` on a line is dropped | `znc-caps-znc.txt`, `znc-echo-znc.txt` |

CAP LS before and after the network is bound (corecaps loaded):

```
+   0.005 a <- :irc.znc.in CAP unknown-nick LS :batch cap-notify echo-message multi-prefix server-time userhost-in-names znc.in/batch znc.in/playback znc.in/self-message znc.in/server-time-iso
+   0.073 a <- @time=2026-11-28T13:54:51.472Z :irc.znc.in CAP zgoose NEW :account-notify
+   0.073 a <- @time=2026-11-28T13:54:51.472Z :irc.znc.in CAP zgoose NEW :account-tag
+   3.085 a <- @time=2026-11-28T13:54:54.525Z :irc.znc.in CAP zgoose LS :account-notify account-tag away-notify batch cap-notify echo-message extended-join multi-prefix server-time userhost-in-names znc.in/batch znc.in/playback znc.in/self-message znc.in/server-time-iso
```

Sending `PASS` before `CAP LS` does not help: the LS still has no
corecaps caps, and those come only by CAP NEW. The first test run had a
config without `corecaps`; then ZNC offers none of the four caps
(`znc-caps-nocorecaps-znc.txt`). In one run ZNC sent the four CAP NEW lines
twice, 1.5 s apart, right after a ZNC restart.

The buffer on connect, with `server-time` and `batch`:

```
+   8.699 b <- @time=2026-11-28T13:46:15.469Z :zgoose!~u@7y76wanc23pdn.irc JOIN :#honk
+   8.699 b <- @time=2026-11-28T13:46:15.469Z :ergo.lab 353 zgoose = #honk :@zgoose
+   8.699 b <- @time=2026-11-28T13:46:15.469Z :ergo.lab 366 zgoose #honk :End of /NAMES list.
+   8.699 b <- @time=2026-11-28T13:46:15.469Z :znc.in BATCH +4f7be0b24b4ddcaf0a5e804e321f233f znc.in/playback #honk
+   8.700 b <- @batch=4f7be0b24b4ddcaf0a5e804e321f233f;time=2026-11-28T13:46:10.822Z :za1in11!~u@2sqdpjtrqbdtu.irc PRIVMSG #honk :while you were away 1
+   8.700 b <- @batch=4f7be0b24b4ddcaf0a5e804e321f233f;time=2026-11-28T13:46:14.942Z :*buffextras!buffextras@znc.in PRIVMSG #honk :za1in11!~u@2sqdpjtrqbdtu.irc parted: leaving
+   8.700 b <- @time=2026-11-28T13:46:15.470Z :znc.in BATCH -4f7be0b24b4ddcaf0a5e804e321f233f
+   8.700 b <- @time=2026-11-28T13:46:15.470Z :znc.in BATCH +b27b64cc06f0ad72a17e038a061635b6 znc.in/playback za1in11
+   8.743 b <- @batch=b27b64cc06f0ad72a17e038a061635b6;time=2026-11-28T13:46:13.938Z :za1in11!~u@2sqdpjtrqbdtu.irc PRIVMSG zgoose :a private message while away
+   8.743 b <- @time=2026-11-28T13:46:15.470Z :znc.in BATCH -b27b64cc06f0ad72a17e038a061635b6
```

`4f7be0b24b4ddcaf0a5e804e321f233f` is `md5("#honk")`. The same buffer with
no caps: the time goes into the text, inside the CTCP for an ACTION, and
`***!znc@znc.in` lines mark the start and end of each channel (not of the
private buffer):

```
+  11.737 c <- :***!znc@znc.in PRIVMSG #honk :Buffer Playback...
+  11.737 c <- :za1in11!~u@2sqdpjtrqbdtu.irc PRIVMSG #honk :[13:46:10] while you were away 1
+  11.738 c <- :za1in11!~u@2sqdpjtrqbdtu.irc PRIVMSG #honk :\x01ACTION [13:46:13] waves while away\x01
+  11.738 c <- :***!znc@znc.in PRIVMSG #honk :Playback Complete.
+  11.738 c <- :za1in11!~u@2sqdpjtrqbdtu.irc PRIVMSG zgoose :[13:46:13] a private message while away
```

With only `server-time` (no `batch`) the same lines come with time tags and
no batch. `znc.in/batch` plus `znc.in/server-time-iso` give exactly the same
lines as `batch` plus `server-time` (the batch type is still
`znc.in/playback`).

The playback module (`znc.in/playback`):

```
+   4.358 a <- @time=2026-11-28T13:45:42.725Z :znc.in BATCH +4f7be0b24b4ddcaf0a5e804e321f233f znc.in/playback #honk
+   4.358 a <- @time=2026-11-28T13:45:42.725Z :znc.in BATCH -4f7be0b24b4ddcaf0a5e804e321f233f
+   7.362 a -> PRIVMSG *playback :LIST
+   7.367 a <- :*playback!playback@znc.in PRIVMSG zgoose :#honk 1795873347.63 1795873540.59
+  16.381 a -> PRIVMSG *playback :PLAY #honk 1795873538.986 1795873539.986
+  16.382 a <- @time=2026-11-28T13:45:54.747Z :znc.in BATCH +4f7be0b24b4ddcaf0a5e804e321f233f znc.in/playback #honk
+  16.382 a <- @batch=4f7be0b24b4ddcaf0a5e804e321f233f;time=2026-11-28T13:45:39.486Z :zetlt0!~u@2sqdpjtrqbdtu.irc PRIVMSG #honk :playback line 2
+  16.382 a <- @time=2026-11-28T13:45:54.747Z :znc.in BATCH -4f7be0b24b4ddcaf0a5e804e321f233f
```

The `from` bound is exclusive and `to` is inclusive (the module's code:
`from < t && to >= t`). LIST shows times with only 2 decimals. With the
playback cap, the module adds a `time` tag to every line that has none, so
even `PING :ZNC` gets one.

Lines from ZNC's modules (`*status`, `*controlpanel`, `*playback`) have no
time tag, even with server-time and even with `znc.in/playback`.

echo-message and self-message. Client a has echo-message, b has
znc.in/self-message, c has neither, and e is a plain ergo client:

```
+   3.094 a -> PRIVMSG #honk :from a to channel
+   3.095 a <- @time=2026-11-28T13:46:47.800Z :zgoose!~u@7y76wanc23pdn.irc PRIVMSG #honk :from a to channel
+   3.095 c <- @time=2026-11-28T13:46:47.800Z :zgoose!~u@7y76wanc23pdn.irc PRIVMSG #honk :from a to channel
+   3.095 e <- @time=2026-11-28T13:46:47.801Z;msgid=ntq9drjq94jyj5nifx4an4bdbe :zgoose!~u@7y76wanc23pdn.irc PRIVMSG #honk :from a to channel
+   5.095 a -> PRIVMSG zx3mr0 :from a in private
+   5.096 b <- @time=2026-11-28T13:46:49.801Z :zgoose!~u@7y76wanc23pdn.irc PRIVMSG zx3mr0 :from a in private
```

c did not get the private one. The echo has no msgid, so a client cannot
match it to later history by msgid. An echo is sent even when the server
refuses the line: the 600-byte PRIVMSG that ergo answered with 417 is in
the buffer and is replayed on the next connect.

Upstream reconnect (`PRIVMSG *status :jump`):

```
+   3.031 a -> PRIVMSG *status :jump
+   3.032 a <- :*status!status@znc.in PRIVMSG zgoose :Connecting to ergo...
+   3.073 a <- @time=2026-11-28T13:55:40.767Z :irc.znc.in CAP zgoose DEL :account-notify
+   3.073 a <- @time=2026-11-28T13:55:40.767Z :irc.znc.in CAP zgoose DEL :away-notify
+   3.073 a <- :*status!status@znc.in PRIVMSG zgoose :Disconnected from IRC. Reconnecting...
+  19.163 a <- :*status!status@znc.in PRIVMSG zgoose :Connected!
+  19.163 a <- @time=2026-11-28T13:55:56.893Z :irc.znc.in CAP zgoose NEW :account-notify
+  19.163 a <- @time=2026-11-28T13:55:56.891Z :ergo.lab 001 zgoose :Welcome to the HonkLab IRC Network zgoose
+  23.165 a <- @time=2026-11-28T13:56:00.895Z :zgoose!~u@7y76wanc23pdn.irc JOIN #honk
+  26.172 a <- @time=2026-11-28T13:56:03.906Z :irc.znc.in CAP zgoose LIST :batch cap-notify multi-prefix server-time
```

The reconnect took 16 s after `jump` and 21 s after `connect`, and the
JOINs came 4 s later. The client keeps its channels the whole time with no
PART, and then gets a JOIN for a channel it thinks it is already in. A
second 001 in the middle of a session is normal behind ZNC.

Flood, long lines, PING:

```
+   0.068 a <- :*controlpanel!controlpanel@znc.in PRIVMSG zgoose :FloodRate = 2.00
+   0.068 a <- :*controlpanel!controlpanel@znc.in PRIVMSG zgoose :FloodBurst = 9
# e got 50 of 50. Arrival (s): 0.00 0.04 0.04 0.54 1.05 1.55 2.28 4.28 6.29 8.29 10.30 ... 86.46 88.46
+   3.569 a <- @time=2026-11-28T13:49:44.618Z :ergo.lab 417 zgoose :Input line too long
+  11.067 a <- @time=2026-11-28T13:49:52.116Z ERROR :Closing link: Too long raw line
+ 171.675 b <- PING :ZNC
+ 182.790 b <- ERROR :Closing link: Timeout
```

The first 7 lines show ergo's own fake lag (0.5 s apart) on ZNC's burst of 9;
after that ZNC's 2 s rate sets the pace. ZNC answers a client PING itself:
`:irc.znc.in PONG irc.znc.in :x`.

What this means for honk's protocol layer:

- Batch type `znc.in/playback` must be handled like `chathistory`: lines in
  it are history (show them with their time, no notifications, no unread
  count for old lines). Its reference repeats on every connect and every
  PLAY, so a batch reference can only be unique while the batch is open.
- Times: only `YYYY-MM-DDThh:mm:ss.sssZ` was seen, the same format as the
  other servers. The welcome burst (001-005, MOTD) carries old times, so
  "time of connect" must come from the clock, not from 001's tag.
- With `AutoClearChanBuffer = false` (what the playback module wants), every
  connect replays the whole buffer again. Without `znc.in/playback`, honk
  would show duplicates unless it drops lines older than what it already has.
  With `znc.in/playback`, honk asks `PLAY * <last seen Unix time>`.
- No sasl to ZNC: login is `PASS user/network:password`.
- Caps can arrive late (CAP NEW after 001) and go away (CAP DEL) during a
  session; after a NEW the client must REQ again.
- No labeled-response, no message-tags: a request/response layer cannot
  use labels through ZNC, and echoes have no msgid.
- ZNC keeps a 4096-byte limit on client lines and closes the connection
  over it; anything longer than 512 is passed to the server unchanged.

Files: `results/znc-*.txt`.

## Atheme (Solanum + services)

Solanum (git b87fc7b) with Atheme services linked as `services.lab`, the
same shape as Libera.Chat. Atheme 7.2.12 has no `protocol/solanum` and no
SCRAM, so the lab builds Atheme master at commit bf55352 (7.3.0-rc2). SaslServ
has PLAIN, EXTERNAL, ECDSA-NIST256P-CHALLENGE and SCRAM-SHA-512 (Atheme
offers one SCRAM digest; 512 is what Libera offers). Accounts: `goose` /
`labpass` (with the cert in `dev/lab/certs/client/`), `umlaut` /
`pässwörd-日本`. Setup and ports: `dev/lab/README.md`, section "Atheme".
Tests: `dev/lab/tests/atheme.ts` (raw probe) and
`vendor/experiments/protocol/live/atheme.ts` (the prototype). Runs were made
on 2026-11-28.

| # | Claim | Result | File |
|---|---|---|---|
| A1 | `sasl` value in CAP LS with services linked | `sasl=PLAIN,EXTERNAL,ECDSA-NIST256P-CHALLENGE,SCRAM-SHA-512`, on plain and TLS. The same 4 names as Libera, in a different order (Libera: `ECDSA-NIST256P-CHALLENGE,EXTERNAL,PLAIN,SCRAM-SHA-512`) | `atheme-caps.txt` |
| A2 | PLAIN for goose, CAP END only after 903 | CONFIRMED. Order `900 < 903 < 001`. 900 comes about 1.07 s after the payload, 903 about 45 ms after 900, 001 about 1 s after CAP END | `atheme-plain.txt` |
| A3 | PLAIN with a UTF-8 password (17 bytes) | CONFIRMED (903), on plain and through the prototype on TLS | `atheme-utf8.txt`, `atheme-proto-utf8.txt` |
| A4 | CAP END right after the payload, before 903 | No race: 20 of 20 runs logged in, order `900 < 903 < 001`, WHOIS shows 330. Solanum holds registration until SASL ends | `atheme-capend-race.txt` |
| A5 | CAP END before AUTHENTICATE | 001 at once, not logged in. Then `AUTHENTICATE PLAIN` after 001 still works: `+`, then 900 and 903 (Solanum allows SASL after registration) | `atheme-capend-first.txt` |
| A6 | Wrong password | 904 each time. The 3rd try gets `263 ... AUTHENTICATE :... rate-limited`, with waits of 8 s and then 16 s. Never 902 or 906, never a disconnect for the failures; only the registration timeout (ERROR "Connection timed out" at 35 s). CAP END after 2 failures: 001, connected without login | `atheme-wrong-pass.txt` |
| A7 | Unknown mechanism | `908 <nick> PLAIN,EXTERNAL,ECDSA-NIST256P-CHALLENGE,SCRAM-SHA-512 :are available SASL mechanisms`, then 904. The same as Libera | `atheme-unknown-mech.txt` |
| A8 | EXTERNAL over TLS | With the cert: `+`, then 900, 903 (account goose). Without a cert: 904 at once, right after `AUTHENTICATE EXTERNAL` (no `+`, no 908) | `atheme-external.txt`, `atheme-proto-external*.txt` |
| A9 | SCRAM | SCRAM-SHA-512: 903 for goose and umlaut with the prototype's SCRAM code with SHA-512 put in (server signature checked; `i=64000`). SCRAM-SHA-256 (the prototype's code as it is): 908, then 904, because it is not offered. Running SHA-256 to success: NOT RUN (Atheme offers one digest at a time; the lab copies Libera) | `atheme-scram.txt` |
| A10 | NickServ IDENTIFY after 001 | `NOTICE :You are now identified for goose.`, `NOTICE :Last login from: ...`, then 900, 2.05 s after IDENTIFY. A JOIN of `+r` `#honk-reg` sent right after IDENTIFY gets `477 ... Cannot join channel (+r) - you need to be logged into your NickServ account`; the same JOIN after 900 works. Wrong password: `NOTICE :Invalid password for goose.` and no numeric | `atheme-nickserv.txt` |
| A11 | Services down | Solanum still offers `sasl=PLAIN,EXTERNAL,ECDSA-NIST256P-CHALLENGE,SCRAM-SHA-512` (it keeps the last list), sends no CAP DEL or CAP NEW, and answers `AUTHENTICATE PLAIN` with `906 :SASL authentication aborted`. Services hung (`docker pause`): no answer at all, then ERROR "Connection timed out" after 38 s | `atheme-down.txt`, `atheme-down-run2.txt`, `atheme-hung.txt` |
| A12 | Prototype registration (scenario b) | PASS, but for the wrong reason: it uses goose with the password `pässwörd`, so it gets 904 for a bad password, where the scenario's comment expects "no services". Its detail text says "no sasl cap" although sasl was offered (it reads `caps.offered` after the stop). With right passwords the prototype registers with PLAIN, UTF-8 PLAIN and EXTERNAL, and sends CAP END only after 903 | `atheme-proto-*.txt` |

PLAIN, and CAP END sent with the payload (A4), one of the 20 runs:

```
+   0.011 r1 -> AUTHENTICATE PLAIN
+   0.012 r1 <- AUTHENTICATE +
+   0.012 r1 -> AUTHENTICATE Z29vc2UAZ29vc2UAbGFicGFzcw==
+   0.012 r1 -> CAP END
+   1.081 r1 <- :irc.solanum.lab 900 athyam0 athyam0!athyam0@172.18.0.1 goose :You are now logged in as goose
+   1.123 r1 <- :irc.solanum.lab 903 athyam0 :SASL authentication successful
+   2.087 r1 <- :irc.solanum.lab 001 athyam0 :Welcome to the Solanum Internet Relay Chat Network athyam0
```

Wrong password, rate limit (A6):

```
+   3.201 a <- :irc.solanum.lab 904 ath8od0 :SASL authentication failed
+   3.201 a -> AUTHENTICATE PLAIN
+   4.208 a <- :irc.solanum.lab 263 ath8od0 AUTHENTICATE :This command could not be completed because it has been used recently, and is rate-limited.
```

Solanum's code (`modules/m_sasl.c`) explains it: after the 2nd failure it
waits `2^(failures+1)` seconds. A client that sent no NICK yet is not rate
limited; it is throttled by IP and then closed with "Too many failed
authentication attempts" (the lab's `throttle_count` is 1000, so the lab
does not show this).

NickServ (A10). Solanum's `post_registration_delay` (2 s in the lab) holds
both lines; the JOIN is done before services answer:

```
+   4.229 a -> PRIVMSG NickServ :IDENTIFY goose labpass
+   4.229 a -> JOIN #honk-reg
+   6.281 a <- :irc.solanum.lab 477 ns1cci1 #honk-reg :Cannot join channel (+r) - you need to be logged into your NickServ account
+   6.320 a <- :NickServ!NickServ@services.lab NOTICE ns1cci1 :You are now identified for \x02goose\x02.
+   6.321 a <- :irc.solanum.lab 900 ns1cci1 ns1cci1!~ns1cci1@172.18.0.1 goose :You are now logged in as goose
```

Services down (A11), and the prototype in the same case:

```
+   2.278 watch <- :irc.solanum.lab NOTICE * :*** Notice -- Netsplit irc.solanum.lab <-> services.lab (1S 3C) (Remote host closed the connection)
# try 1 at 0.1 s: sasl token sasl=PLAIN,EXTERNAL,ECDSA-NIST256P-CHALLENGE,SCRAM-SHA-512; AUTHENTICATE PLAIN -> :irc.solanum.lab 906 dn1uea1 :SASL authentication aborted
# RESULT stopped (sasl-failed) fatal {"code":"sasl-failed","numeric":"906","text":"SASL authentication aborted"}; 15 s after services came back: stopped (sasl-failed) fatal ..., 1 connect(s)
```

In the first run of the `down` test, Solanum did not see the link close:
`AUTHENTICATE PLAIN` got no answer for 15 s, and Atheme's reconnect was
refused with "no more connections allowed in class" until Solanum dropped
the old link, 47 s after the stop. Two more runs showed a clean netsplit and
906. That first transcript was overwritten; Atheme's log still has the
refused reconnect. `atheme-hung.txt` shows the same no-answer case on
purpose.

What this means for the registration rules (session.md 4.2,
protocol-layer.md layer 4):

- Confirmed: SASL ends on 903, not 900 (900 comes first here, as on ergo;
  soju sends 900 after 001). CAP END only after the result is right; on
  Solanum an earlier CAP END is also safe (A4).
- Confirmed: 908 then 904 for an unknown mechanism, like Libera; stopping at
  908 with the list is right.
- Wrong rule: "906 -> fatal". Here 906 means services are away (a netsplit
  or a restart), not a problem with honk's settings, and the prototype then
  stops for good (`atheme-proto-down.txt`). 906 that honk did not cause with
  `AUTHENTICATE *` should be a retry with backoff, like a lost link.
- Missing rule: a timeout for the SASL exchange. With hung services there is
  no answer, and Solanum closes the link after about 38 s, before the
  prototype's 60 s registration timeout. The close is ERROR "Connection
  timed out", which is not a ban, so the prototype would retry; that is fine,
  but the user waits 38 s with no message.
- Missing rule for the NickServ method: wait for 900 (or NickServ's reply)
  before autojoin, with a timeout. A JOIN sent with IDENTIFY loses the race
  for `+r` channels (A10). A wrong password gives only a NOTICE, no numeric.
- EXTERNAL without an accepted cert gives a bare 904. honk's message should
  say that the server did not accept the client certificate.
- SCRAM, if it comes: Libera's shape needs SCRAM-SHA-512. The prototype's
  SCRAM-SHA-256 gets 908 here.

Files: `dev/lab/results/atheme-*.txt`.

## 28. A server without CAP and the plaintext hold (ircnet)

Run on 2026-11-30 against IRCnet ircd 2.11.3 (the `ircnet` service), which has
no CAP command. Claim: on a plain link to a public address with a password,
honk sends only `CAP LS 302`, and stops with a message when the server
offers no STS (#153, #158, #299, #307).

- A lone `CAP LS 302` gets no 421 and no 451. The server sends only
  `020 * :Please wait while we process your connection.`, then
  `ERROR :Closing Link: [unknown@172.17.0.1] (Ping timeout)` after 91 s.
  ircd 2.11 answers an unknown command only from a registered client
  (`common/parse.c:669-676`).
- With NICK and USER after the CAP LS, it logs the client in normally.
- honk before #307 retried every 60 s forever, and never said why.
- honk since #307: one retry, then the stop at 122 s, with "the server did
  not answer CAP, so honk can't tell if it offers TLS". Each link carried
  only `CAP LS 302`.
- Solanum (CAP, no sts), as a control: the stop at once, after one
  `CAP LS 302`.

Files: `dev/lab/results/s28-no-cap-hold-ircnet.txt`,
`dev/lab/results/s28-no-cap-hold-solanum.txt`.
