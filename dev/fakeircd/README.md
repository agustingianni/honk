# fakeircd

A fake IRC server for testing honk. It keeps real state for clients, channels, fake users
and history, and you can make things happen on demand: someone talks, a join fails, the
link drops. It is only for development. The release build never includes it.

To test against real servers (ergo, InspIRCd, UnrealIRCd, Solanum, soju, ZNC), use
the Docker lab in `dev/lab/` instead. It also uses ports 16667 to 16703.

## Run it

```sh
bun run fakeircd --port 16667 --network alpha          # control port 16668
bun run fakeircd --port 16677 --network beta --tls     # control port 16678
```

Then point honk at it. Try `/connect 127.0.0.1 16667` in a running honk, or use a config
such as `dev/fakeircd/servers.json`:

```sh
bun run start --config dev/fakeircd/servers.json
```

With `--tls`, the server makes a self-signed cert at startup and prints its
fingerprint. honk checks certs, so it must trust that one. Add the printed
`"tlsFingerprint": "..."` to the server in the config, or trust the cert file
for the whole process:

```sh
NODE_EXTRA_CA_CERTS=/path/to/cert.pem bun run start --config dev/fakeircd/servers.json
```

The cert is new at each start, so the fingerprint is too.

Flags: `--port N`, `--network NAME`, `--tls`, `--without-cap NAME`, `--control N`
(default: the port + 1), `--log FILE`, `--quiet`. `--without-cap` leaves one cap out of
CAP LS, like a server without it; repeat it for more:

```sh
bun run fakeircd --port 16667 --without-cap draft/read-marker --without-cap echo-message
```

## What it does

- Registration, CAP (`batch`, `draft/chathistory`, `draft/event-playback`,
  `draft/message-redaction`, `draft/pre-away`, `draft/read-marker`, `echo-message`, `labeled-response`,
  `message-tags`, `sasl`, `server-time`, `setname`), and SASL PLAIN. Any account and password works.
  With `labeled-response`, a CHATHISTORY reply (the FAIL or the opening BATCH line) carries
  the label of the request. Set `irc.labeledResponse = false` before connecting to test a
  server without labels, or add a cap to `irc.withheldCaps` (`--without-cap` from the
  command line) to leave it out of CAP LS.
  REDACT is offered but not handled; send one with `sendRaw`.
  With `draft/pre-away`, an AWAY before CAP END gets its 306 at once, as Ergo does, and
  the away text is set at registration. A client that leaves is no longer away;
  `irc.awayOf("goose")` reads a nick's away text.
- `draft/multiline`, offered as `max-bytes=4096,max-lines=100` like ergo (change
  `irc.multiline` before a client connects; leave `maxLines` out to offer no max-lines).
  A client's batch goes to clients with the cap as one batch, with the msgid on its
  BATCH line, and to the others as plain lines. CHATHISTORY plays it back as a batch.
  A batch over a limit gets `FAIL BATCH MULTILINE_MAX_LINES` or `MULTILINE_MAX_BYTES`.
  While a batch is open, any other command from that client, PING too, ends the batch
  with `FAIL BATCH MULTILINE_INVALID`, as ergo does; a PRIVMSG without a batch tag goes
  out on its own.
- Channels with real members. Messages, JOIN, PART, NICK, QUIT, KICK and TOPIC go to the
  other members, and DMs between two clients work.
- Each new channel starts with the fake users `@alice +bob carol`.
- CHATHISTORY LATEST, BEFORE, AFTER and TARGETS, served from the messages it really saw,
  plus made-up older lines that you add with `/history`.
- WHOIS, WHO (a channel or one nick), WHOWAS (fake users that quit), NAMES, TOPIC, MOTD, PING. Nick in use gets 433.
- MODE, KICK and INVITE from a client. A mode change and a KICK need ops (482 without),
  and go to the members; +o and +v change the prefix. INVITE answers 341. In a test,
  `irc.op("#honk", "goose")` makes ChanServ op a nick.
- The ban, exception and invite lists: `MODE #honk +b mask` adds a mask, and
  `MODE #honk +b` alone answers 367 and 368 (348/349 for +e, 346/347 for +I, which need
  ops). With `q` in the first group of `irc.chanmodes`, as on Solanum, +q lists quiets
  with 728 and 729.
- User modes: `MODE goose +iw` sets them and comes back as a MODE line when it changed
  something, and `MODE goose` answers 221 with them. Any letter works. A MODE on
  another nick gets 502.
- CTCP: a fake user answers a client's VERSION, PING (with the same text) and TIME
  query with a NOTICE, as a real client would. Set `irc.ctcpDelayMs` (or the
  `ctcpdelay` route) to make the answer wait, so `/ping` shows a round trip.
- REGISTER and VERIFY (draft/account-registration), as Ergo answers them. The command
  line offers the cap; in a test, set `irc.accountRegistration` to its value, such as
  `""` or `"email-required"`, before connecting. With an email, the account waits for
  `VERIFY <account> 39281` (`irc.verifyCode`). A password under 5 letters gets
  `FAIL REGISTER WEAK_PASSWORD`. SASL PLAIN to an account made this way needs its password.
- MONITOR (`+`, `-`, `C`, `L`, `S`), with 730, 731 and 734. A client is online while
  it is connected; a fake user from the time it first shows up until it quits. The
  command line sends `MONITOR=100` in 005. In a test, set `irc.monitorLimit` before
  connecting: `null` (the default) sends no MONITOR, and `Infinity` sends it with no limit.
- SILENCE, only to record it: set `irc.silenceLimit` before connecting to send
  `SILENCE=<limit>` in 005. `SILENCE +mask` and `-mask` then change `irc.silenced`,
  and nothing is dropped. `null` (the default) sends no SILENCE, and the command gets 421.
- KNOCK (in 005 too): 711 to the sender, 710 to each op that is a client, 714 for a
  channel you are in. Set `irc.knock = false` before connecting for a server without it.
- OPER: the block `admin` with the password `correct horse` gets 381, a wrong password
  464, another name 491. Add blocks to `irc.opers`.
- SETNAME, with the `setname` cap: the echo to you, or `FAIL SETNAME INVALID_REALNAME`
  for an empty name or one longer than 50 characters.
- `JOIN 0` leaves every channel, with a PART for each.
- LIST, as Solanum answers it: 321, one 322 per channel with users (count and topic),
  323. `ELIST=U` and `SAFELIST` are in 005, so `LIST >2` and `LIST <5` filter by user
  count. Masks and other conditions are ignored, and the whole list is sent, as ergo
  does. In a test, `irc.addChannels(5000)` adds channels nobody joined,
  `irc.emptyList = true` makes LIST answer with no channels, and
  `irc.failList(how, times)` makes the next `times` LISTs (default 1) fail:
  - `"refuse"`: 263 (try again later) and an empty 323, as Solanum does when anyone
    on the server sent LIST in the last few seconds.
  - `"notice"`: a NOTICE that says to wait 1m0s, and an empty 323, as ergo does.
  - `"stall"`: 321 and the first half of the rows, then nothing; no 323 comes.

  `irc.failList(null)` forgets the failures still to come.

## Control

Send a POST with a JSON body to the control port. The answer is `{"ok":true}`, or an error
message with status 400.

```sh
C=localhost:16668
curl -d '{"from":"alice","target":"#honk","text":"hi goose"}' $C/say
curl -d '{"from":"alice","target":"goose","text":"psst"}' $C/say        # a DM
curl -d '{"nick":"alice"}' $C/quit                                      # alice goes offline
curl -d '{"nick":"alice"}' $C/back                                      # and comes back
curl -d '{"nick":"alice","lines":["671 :is using a secure connection"]}' $C/whois  # more WHOIS lines
curl -d '{"from":"alice","target":"goose","ctcp":"VERSION"}' $C/say    # a CTCP request
curl -d '{"from":"alice","target":"goose","notice":true,"ctcp":"VERSION","text":"mIRC 7.77"}' $C/say  # a CTCP reply
curl -d '{"ms":184}' $C/ctcpdelay                                     # fake users answer /ping after 184 ms
curl -d '{"channel":"#honk","count":100}' $C/history                   # older lines
curl -d '{"channel":"#secret"}' $C/ban                                 # JOIN gets 474
curl -d '{}' $C/drop                                                   # cut every link
curl -d '{"count":5000}' $C/addchannels                                # channels for LIST
curl -d '{"how":"refuse"}' $C/faillist                                 # next LIST gets 263
curl $C/clients
```

| Route | Body | Effect |
|---|---|---|
| `say` | `from`, `target`, `text`, `notice?`, `ctcp?` | A message from anyone, to a channel or a nick |
| `join` / `part` | `nick`, `channel`, `prefix?` / `reason?` | A fake user joins or leaves |
| `quit` | `nick`, `reason?` | A fake user quits, or a client's link is closed |
| `back` | `nick` | A fake user that quit comes back online, in no channel |
| `nick` | `from`, `to` | A fake user changes nick |
| `rename` | `from`, `to`, `reason?`, `by?` | Renames a channel: clients with `draft/channel-rename` get RENAME, others PART and JOIN |
| `kick` | `channel`, `nick`, `by?`, `reason?` | Kicks anyone, you too |
| `topic` | `channel`, `text`, `by?` | Sets the topic |
| `users` | `channel`, `users` (a list like `["@alice","dave"]`) | Replaces the fake users |
| `history` | `channel`, `count?` | Adds older lines for CHATHISTORY |
| `ban` / `unban` | `channel` | JOIN gets 474 (banned) |
| `silence` / `unsilence` | `channel` | JOIN gets no reply at all |
| `ignorepart` / `unignorepart` | `channel` | PART gets no reply, and the client stays in |
| `forward` | `from`, `to` | JOIN `from` gets 470 and lands in `to` |
| `key` | `channel`, `key` | JOIN needs this key, or gets 475 |
| `raw` | `line`, `client?` | Sends a raw line; `$NICK` becomes the client's nick |
| `drop` | `client?` | Closes links without a QUIT, like a network failure |
| `away` | `nick`, `text` (leave it out to come back) | Messages to `nick` get 301, and WHOIS shows it |
| `whois` | `nick`, `lines` (a list like `["671 :is using a secure connection"]`; leave it out to remove them) | WHOIS `nick` also sends these numerics before its 318; each line is a numeric and its params after the nick |
| `sasl` | `reject` | `{"reject":true}` makes SASL logins fail with 904 |
| `failhistory` | `fail` | `{"fail":true}` makes CHATHISTORY answer with FAIL and no batch |
| `failmarkread` | `fail` | `{"fail":true}` makes MARKREAD answer with `FAIL MARKREAD INTERNAL_ERROR` |
| `rejectcap` | `reject` | `{"reject":true}` makes CAP answer with 421, like a server from before IRCv3 |
| `delay` | `ms` | New connections wait this long before any answer |
| `addchannels` | `count?` (default 1000), `prefix?` (default `#chan`) | Adds channels for LIST that nobody joined |
| `faillist` | `how?`: `"refuse"`, `"notice"` or `"stall"`; `times?` (default 1) | The next `times` LISTs fail that way; no `how` forgets the failures still to come |
| `emptylist` | `empty` | `{"empty":true}` makes LIST answer with no channels |
| `listrate` | `perSecond` | LIST sends this many channels per second, like a real network; `0` (the default) sends them all at once |
| `ctcpdelay` | `ms` | A fake user answers a CTCP query after this long; `0` (the default) answers at once |
| `accountregistration` | `value?`, `off?` | New connections see `draft/account-registration` with this value, such as `"email-required"`; `{"off":true}` stops offering it |

GET routes: `clients`, `channels`, and `received` (the last 200 lines clients sent).

For anything without its own route, send the line with `raw`:

```sh
curl -d '{"line":":alice!alice@fake.host INVITE $NICK #other"}' $C/raw
```

## In tests

`server.ts` is a library. Start it on a free port inside a test:

```ts
import { FakeIrcd } from "../../dev/fakeircd/server.ts";

const irc = await FakeIrcd.start({ network: "alpha" }); // port 0: any free port
irc.fillHistory("#honk", 5);
// ... connect an IrcManager to 127.0.0.1:irc.port ...
irc.say("bob", "#honk", "welcome back");
await irc.waitFor((line) => line.command === "PRIVMSG");
await irc.stop();
```

`fakeircd.test.ts` has examples, including one that connects honk's real `IrcManager`.
