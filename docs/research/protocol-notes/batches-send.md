# Batches, request/response correlation, and the send path

Research for honk's own IRC protocol layer, 2026-11-28. Paths are under
`vendor/` unless they start with `src/` (honk) or `node_modules/`. Specs are
under `vendor/specs/`. "UNVERIFIED" means no code or spec line confirms it.
"THEORETICAL" means it is possible but rare, and it should not make the design
bigger.

Prototypes are in `vendor/experiments/batches-send/`. Each one runs with
`bun vendor/experiments/batches-send/<file>.ts`.

## 1. Comparison tables

### 1.1 Receiving batches

| Client | Model | Unknown type | Nesting | Batch that never closes |
|---|---|---|---|---|
| irc-client-ts (honk today) | hold until `BATCH -`, only `batch_end` sees lines (`node_modules/irc-client-ts/dist/plugins/batch.js:8-19`) | lines lost unless a `batch_end` handler reads them | inner lines go to the inner list only; honk reads the outer list (`src/irc/manager.ts:1634`) | kept until disconnect, no limit |
| halloy | handles each line at once (state changes now), holds the UI events until the root ends (`clients/halloy/data/src/client.rs:1612-1661`) | `None` kind: handled as a normal line, events held (`client.rs:1629-1636`) | inner events move into the parent at end (`client.rs:4196-4211`) | at most 1024 open; the least recently updated is closed early (`client.rs:63`, `:4113-4145`) |
| senpai | known types collected; every other batched line handled at once (`clients/senpai/irc/session.go:784-829`) | streamed as normal lines | not tracked | known types: kept forever |
| gamja | streams every line with `msg.batch` (parent chain) (`clients/gamja/lib/client.js:357-362`, `:452-466`) | handled as normal lines | parent chain; `findBatchByType` walks it | entry stays in the map (only memory) |
| goguma | streams every line with its batch, also appends to the batch (`clients/goguma/lib/client.dart:615-655`) | handled as normal lines | parent chain (`client.dart:1367-1376`) | entry stays in the map |
| irc-go | holds a tree until the root ends (`clients/irc-go/ircevent/irc_callback.go:241-336`); no handler claims it -> flattened (`:345-370`) | flattened, line by line | real tree, depth limit 1024 (`irc_callback.go:15`, `:293-296`) | 8 MB total, then the connection is closed (`ircevent/irc.go:904-905`, `irc_callback.go:301-305`) |
| weechat | holds raw lines; processes a batch once it and its parent are done (`clients/weechat/src/plugins/irc/irc-batch.c:301-357`) | lines replayed one by one | parent processed first (`irc-batch.c:316-341`) | freed after 1 hour, and its lines are dropped (`irc-server.c:4437-4446`) |
| irc-framework | holds, then replays each command (`clients/irc-framework/src/commands/handlers/misc.js:309-358`) | replayed | broken, see pitfall P3 | kept forever |
| irssi | no batch support (no `batch` in 198 `.c` files) | - | - | - |

Two models exist in practice:

- **Hold until the root ends** (irc-go, weechat, irc-framework, honk today). The
  spec allows it: "Client MAY delay processing the batched events until they
  have received and/or processed the end of the batch" and "MAY delay
  processing messages of inner batches to the end of outermost batch"
  (`ircv3-specifications/extensions/batch.md:55`, `:63`).
- **Stream with a batch reference** (gamja, goguma, senpai). Every line is
  handled when it arrives. Code that must not change state (history) checks the
  batch type first: goguma `client.dart:645-649`, gamja `state.js:422-425`.

### 1.2 Batch types seen in practice

| Type | Who sends it | Notes |
|---|---|---|
| `chathistory` | ergo (`servers/ergo/irc/channel.go:1121`), soju (`servers/soju/downstream.go:1908`), inspircd chanhistory on join (`servers/inspircd/modules/chanhistory.cpp:224`) | one param, the target (`batches/chathistory.md:17-20`) |
| `draft/chathistory-targets` | ergo (`handlers.go:841`), soju (`downstream.go:3112`) | |
| `labeled-response` | ergo (`responsebuffer.go:17`), inspircd (`modules/ircv3_labeledresponse.cpp:137`), soju (own replies) | wraps a reply of 2 or more lines |
| `draft/multiline` | ergo (`client.go:1534-1559`) | nested inside chathistory and labeled-response (`responsebuffer.go:134-138`) |
| `soju.im/bouncer-networks` | soju (`downstream.go:1782`) | |
| `draft/isupport`, metadata, `soju.im/search` | soju, ergo | honk does not ask for these |
| `netsplit`, `netjoin` | none of ergo, inspircd, soju (no grep hits). soju strips the batch tag of upstream batches that are not labeled and sends the lines flat (`soju/upstream.go:628-641`) | UNVERIFIED which servers send them (UnrealIRCd is often named; not vendored) |
| `znc.in/playback` | ZNC 1.7+ (not vendored; see `docs/research/irc-specs.md` B1) | halloy handles it (`client.rs:4092-4099`) |

Nesting that really happens:

- ergo collapses a reply that is exactly one batch: the label goes on that
  batch's start line, with no `labeled-response` wrapper
  (`ergo/irc/responsebuffer.go:240-254`, `:265-267`). So a labeled CHATHISTORY
  on ergo comes back as `@label=x BATCH +r chathistory #c`.
- soju sends its own CHATHISTORY replies through `SendBatch` and `SendMessage`,
  so the chathistory batch can sit inside a `labeled-response` batch (reported
  from `soju/downstream.go:608-646`; the exact shape is in "Claims to check
  live").
- ergo puts multiline batches inside chathistory batches. honk's
  `manager.ts:1634` reads only the outer list, so those lines are lost (B6).

### 1.3 Request/response correlation

| Client | Labels | Reply API | Without labels | Timeout |
|---|---|---|---|---|
| gamja | counter, per request (`lib/client.js:818-823`) | `roundtrip(msg, done)` Promise; label inherited from parent batches (`lib/irc.js:746-758`) | `done()` decides; CHATHISTORY one at a time: "we can't properly handle batches and errors" (`client.js:950-961`) | none; rejects only on disconnect (`client.js:870-875`) |
| goguma | counter (`lib/client.dart:436-441`) | `_roundtripMessage` Future; a line with another label is skipped (`client.dart:446-484`) | `test()` decides; echoes matched by count per target (`client.dart:944-975`) | 30 s default (`client.dart:425-426`) |
| halloy | timestamp in ns (`data/src/client.rs:5939-5941`) | label -> context map (`client.rs:750-770`, `:1533-1546`) | "reroute" WHO/WHOIS/MODE replies to the buffer of the last such command (`client.rs:683-691`); one CHATHISTORY per target (`client.rs:4763-4797`) | CHATHISTORY 120 s (`client.rs:53`, `:5448-5451`) |
| irc-go | counter (`ircevent/irc.go:476-490`) | `SendWithLabel(cb)` / blocking `GetLabeledResponse`; ACK or single line wrapped as a `*Batch` (`irc_callback.go:401-419`) | no fallback, returns an error | label expires after `Timeout`, 1 min default (`irc_callback.go:805-822`, `irc.go:870-871`) |
| senpai | labels every outgoing line (`irc/channel.go:67-75`) | never reads labels; one CHATHISTORY per target (`irc/session.go:680-683`) | - | - |
| weechat, irssi | no labeled-response | "redirects" match numerics | - | - |
| honk | label on CHATHISTORY only (`src/irc/manager.ts:355-362`) | FIFO list plus label or target (`manager.ts:366-438`) | target of the batch or of the FAIL | none |

Server behavior for labels (from the server code report, spot-checked):

| Server | 0 reply lines | 1 line | 2+ lines | Labels dropped |
|---|---|---|---|---|
| ergo | `ACK` | label on the line | `labeled-response` batch, or the label on a single nested batch (`responsebuffer.go:240-283`) | - |
| inspircd | `ACK` | label on the line | batch (`ircv3_labeledresponse.cpp:93-126`, `:192-228`); needs `batch` too (`:153`) | side-effect lines skipped (`:190`) |
| soju | `ACK` for its own replies (`downstream.go:513-531`) | same | same | multi-target PRIVMSG/NOTICE/TAGMSG (`downstream.go:2648-2655`), multi-channel JOIN (`:2151-2156`), PART (`:2228-2233`); no ACK then |

### 1.4 Sending: limits on real servers

| | ergo default | inspircd example config | soju |
|---|---|---|---|
| Line body | 512 (`irc/client.go:41`); 417 on too long input (`client.go:768-771`) | 512 (`src/configreader.cpp:49`); too long input is cut silently (`modules/core/serialize_rfc.cpp:64-87`) | no read limit; LINELEN passed from upstream |
| Relayed line too long | 417 "Line too long to be relayed without truncation" (`channel.go:1376-1378`) | relayed line cut at maxline (`serialize_rfc.cpp:220-223`) | - |
| Client tags | 4094 bytes of tag data | 4095 | - |
| Flood | burst 5, then 2 lines/s, burst again after 2 s idle; delay only, never kills (`default.yaml:976-1002`, `irc/fakelag.go:66-122`) | +1000 per line (PRIVMSG, NOTICE, PING), JOIN 2000, PONG 0; drains 1000/s; stops reading at 10000; fakelag holds lines in recvq; recvq > 10240 bytes -> "RecvQ exceeded" (`docs/conf/inspircd.example.conf:408-439`, `modules/core/clients.cpp:79-137`, `src/users.cpp:667-679`) | none toward the client; 1 line per 2 s, burst 10 toward upstream unless it has `soju.im/SAFERATE` (`server.go:38-39`, `upstream.go:1091-1092`) |
| PING/PONG cost | both count toward fakelag (`client.go:743-749`) | PING 1000, PONG 0 | - |
| TARGMAX | `PRIVMSG:4,NOTICE:4,...`, no JOIN (`config.go:1955`) | `JOIN:10, PRIVMSG:1, NOTICE:1` with the example config (`inspircd.example.conf:576-579`); JOIN is not cut at 10 (`cmd_join.cpp:40,51`) | passed from upstream |
| CHATHISTORY | `CHATHISTORY=1000`, `MSGREFTYPES=msgid,timestamp`; a bigger limit is clamped (`handlers.go:896-903`) | no CHATHISTORY; 50 lines on join | `CHATHISTORY=1000`, `MSGREFTYPES=timestamp`; a bigger limit is `FAIL ... INVALID_PARAMS` (`downstream.go:3172-3177`) |
| multiline | `max-bytes=4096,max-lines=100` (`default.yaml:971-973`) | no | no |

### 1.5 Sending: what clients do

| Client | Flood control (defaults) | PONG | Split budget | Split point | /me split | JOIN packing |
|---|---|---|---|---|---|---|
| weechat | 3 queues, 1 line per 2000 ms (`irc-server.c:110`, `:3194-3231`) | immediate queue (`irc-protocol.c:3076`) | LINELEN or 512, worst case nick/user/host (`irc-message.c:991-1013`) | last space, else code point | yes, rewrapped (`irc-message.c:1866-1897`) | by bytes, no TARGMAX (`irc-message.c:1320-1400`) |
| irssi | 5 at once, then 1 per 2200 ms (`irc-servers.c:55-56`) | `irc_send_cmd_now` (`irc-servers.c:1137-1139`) | 510 minus worst case user@host (`irc-servers.c:196-208`) | space | yes (`irc-servers.c:662-672`) | by bytes |
| halloy | token bucket, burst 8, 1 per 2000 ms, 3 queues; off with `SAFERATE` (`data/src/rate_limit.rs:94-175`, `config/server.rs:803-809`, `client.rs:3158-3167`) | written past the queue (`stream.rs:484-487`) | no split; too long input is refused (`input.rs:150-170`) | - | - | by bytes and TARGMAX (`client.rs:6091-6125`) |
| hexchat | penalty `2 + len/120` s, hold at 10 s (`server.c:149-161`) | priority 2, first | 512 minus own host if known | code point, then space | yes | by bytes |
| girc | penalty 1 s + 1 s per 100 bytes, hold above 8 s (`conn.go:492-503`) | direct | NICKLEN/USERLEN/HOSTLEN | words, but counts characters (bug) | yes | drops a channel (bug, `commands.go:35-38`) |
| senpai, gamja, goguma, irc-go, irc-framework | none | queued like any line (senpai `irc/session.go:1609`) | senpai: LINELEN minus real prefix, host fallback 15 bytes (`irc/session.go:519-534`); goguma: worst case, split in the composer; gamja/irc-go: no split | senpai grapheme; goguma space then grapheme | senpai broken (P5); others no | one line or one per channel |

## 2. Spec requirements that matter in practice

Batches (`extensions/batch.md`):

- Every batched line has a `batch` tag; the server "MUST end that batch"
  (`:51-54`). A batch can be nested: its `BATCH +` and `BATCH -` lines carry the
  parent's tag (`:60-62`).
- The type is an opaque identifier, and a client "MAY ignore the type and
  process messages one by one ... if the type is unknown" (`:72-81`). honk
  loses these lines today (B1, B2).
- Batches can interleave, so order between batches is free (`:100-112`).
- netsplit and netjoin lines can be read as normal QUIT and JOIN
  (`batches/netsplit.md:24-26`).

Labeled response (`extensions/labeled-response.md`):

- Needs `batch` (`:31`). The label is on exactly one logical message; a reply
  of several lines is a batch whose start carries the label, of type
  `labeled-response` or "an existing type applicable to the entire response"
  (`:53-58`). So the label can be on a `chathistory` batch, and honk must check
  both cases (honk does: `manager.ts:1609-1612`).
- A command with no reply gets `ACK` (`:66-70`).
- The label is at most 64 bytes, and must not be reused before its reply is
  complete (`:64`).
- A server may send no reply and no ACK (remote WHOIS during a netsplit), so
  "Clients should handle these cases as they would normally for a server
  without support for labeled responses" (`:76-83`). In practice: every
  request needs a timeout.

Echo message (`extensions/echo-message.md`):

- The server sends back the final version of the message (`:21-24`), or a fake
  one for spam (`:50-52`). The echo text can differ from what was sent.
- With labeled-response, the echo carries the label (`labeled-response.md:60`,
  example `:108-109`). For multiline, the label is only on the opening BATCH
  (`multiline.md:116-118`).

CHATHISTORY (`extensions/chathistory.md`):

- ISUPPORT `CHATHISTORY=N` is the max per request (`:49`); `MSGREFTYPES` lists
  the allowed reference types, and a missing token means both (`:51-56`).
- With `batch`, a successful reply is a batch (`:71`); a server "MAY return more
  or fewer" than the limit (`:69`).
- Errors are `FAIL CHATHISTORY <code> <subcommand> <target> ...` (`:141-160`).
- `draft/chathistory-end` on the BATCH start means "no more" (`:136`).

Standard replies (`extensions/standard-replies.md:26-43`):
`FAIL <command> <code> [<context>...] <description>`; the command is `*` when no
command caused it. This is what matches a FAIL to a request without labels.

Line length:

- 512 bytes including CRLF for the part after the tags
  (`modern-irc/_includes/c2s_structure.md:32`). Tags have their own budget:
  a client "MUST NOT send messages with tag data exceeding 4094 bytes"
  (`ircv3-specifications/extensions/message-tags.md:190-202`).
- Servers may answer a too long line with 417, cut it at 510, or drop it
  (`c2s_structure.md:130-134`). ergo answers 417, inspircd cuts.
- The relay prefix counts. The multiline spec gives the formula
  `512 - 14 - 10 - <nick> - <user> - <host> - <channel>` and a worst case of
  353 bytes (`multiline.md:132-171`). It also says not to cut "in the middle of
  multi-byte character sequences" (`:130`).
- `TARGMAX` missing means only JOIN and PART take several targets
  (`modern-irc/_includes/modern-appendix.md:1581`).

CTCP: "The final `<delim>` MUST be sent" (`modern-irc/ctcp.md:62`). So each
part of a split /me needs its own `\x01ACTION ` and `\x01`.

Flood control: RFC 2813 section 5.8 (`rfc/rfc2813.txt:1093-1117`; RFC 2812
has no 5.8 on flood): the server adds 2 s per message and stops reading while
it is 10 s ahead. That is a burst of 5, then 1 line per 2 s. Today's servers
are more generous (ergo 2 lines/s, inspircd 1 line/s), but the shape is the
same.

Multiline (`extensions/multiline.md`): `max-bytes` is REQUIRED, `max-lines` is
RECOMMENDED (`:54-55`). Errors are `FAIL BATCH MULTILINE_MAX_BYTES <limit>` and
so on (`:99-104`). Inside the batch, only `batch` and `draft/multiline-concat`
tags are allowed (`:110`). A receiving client "MUST ... wait until the full
batch has been received before processing" (`:71-74`).

## 3. Pitfalls seen in real code

P1. **A history batch must not change state.** With event-playback, a history
JOIN or QUIT is old. goguma skips `_processMessage` for lines in a chathistory
batch (`client.dart:645-649`); gamja does the same (`state.js:422-425`). A
layer that flattens unknown batches must never flatten a chathistory batch,
also not on timeout. Likelihood: high, honk asks for `draft/event-playback`
(`manager.ts:1058`).

P2. **Nested lines read from the wrong list.** honk reads
`batch.params.messages` of the chathistory batch (`manager.ts:1634`), but lines
of a nested multiline batch are in the inner batch. Likelihood: certain on
ergo once honk asks for `draft/multiline` (ergo nests it,
`responsebuffer.go:134-138`).

P3. **irc-framework drops lines of nested batches.** The inner `BATCH +` line
has the outer tag, so it is cached in the outer batch and not run
(`handler.js:39-45`). Lines tagged with the inner ref then find no cache entry
and are dropped silently (`handler.js:46-49`). From reading the code; not run.
It shows that "hold" needs a real tree, not a flat list per ref.

P4. **A timeout that drops lines.** weechat frees a batch after one hour and
its lines go with it (`irc-server.c:4441-4444`). irc-go closes the whole
connection at 8 MB (`irc_callback.go:301-305`). A limit should release the
lines, not drop them.

P5. **/me split loses the framing.** senpai wraps first and splits after
(`commands.go:491-492`, `irc/session.go:530`), so only the first part starts
with `\x01ACTION`. irc-client-ts sends /me without any split (`docs/research/irc-specs.md` S1).

P6. **Counting characters as bytes.** girc (`format.go`, `utf8.RuneCountInString`),
hexchat (`outbound.c:2697-2701`), gamja's input `maxlength` (UTF-16 units,
`components/composer.js:484`), and irc-client-ts (UTF-16 index,
`message_split.js:27-38`).

P7. **JOIN packing that loses a channel.** girc does `continue` after
flushing, so the channel that did not fit is never sent (`commands.go:35-38`).

P8. **A queued PONG.** senpai, irc-go, gamja and goguma put PONG behind queued
lines. With a client-side queue of 60 s of paste, a PONG would wait 60 s. weechat,
irssi, halloy, hexchat and girc send it first.

P9. **One delivery PING per line doubles the cost.** honk sends `PING` after
each line (`src/irc/delivery.ts`, `manager.ts:1963`). inspircd charges PING
like PRIVMSG, and ergo counts it toward fakelag. Result in the simulator below:
a 50-line paste takes 190 s instead of 90 s with a 5 / 0.5 per s bucket.

P10. **Labels a bouncer drops.** soju drops the label for multi-target
PRIVMSG, multi-channel JOIN and PART, and sends no ACK then
(`downstream.go:2648-2655`, `:2151-2156`, `:2228-2233`). A request that waits
for that label waits forever without a timeout.

P11. **`echo.ts` says "soju doesn't pass them back".** That is mostly wrong.
For a single-target PRIVMSG soju returns the label: from the upstream echo
when the upstream has echo-message and labeled-response
(`upstream.go:2302-2319`), or from its own echo when the upstream has no
echo-message (`downstream.go:2738-2770`). The case "upstream has echo-message
but no labeled-response" may lose it (UNVERIFIED). See "Claims to check live".

P12. **No timeout on a request.** gamja's `roundtrip` waits until disconnect
(`client.js:870-875`). honk's `historyRequests` list has no timeout either.

## 4. Recommended design for honk

### 4.1 Batches: hold a tree until the root ends, with limits that release

Keep the "hold" model honk already has, but fix it:

1. One `BatchTracker` per connection. It builds a tree (irc-go style): a root
   batch holds lines and inner batches in arrival order.
2. When a root ends, the dispatcher gets one `Batch`:
   - `chathistory`: to the history code, inner `draft/multiline` batches
     joined into one message first.
   - `labeled-response`, or any batch with a `label` tag: to the request that
     owns the label (4.2).
   - `draft/chathistory-targets`, `soju.im/bouncer-networks`: to their code.
   - Any other type (netsplit, netjoin, znc.in/playback, future types):
     flattened and handled line by line, in order. This fixes B1, B2, and #44.
     A netsplit summary ("12 people left") can come later from the same tree.
3. Limits, release without loss: a root idle for 60 s, a root over 10 000
   lines, or more than 64 open roots. Release delivers the tree now with
   `incomplete: true`, and remembers the refs, so later lines with that tag are
   handled as normal lines and a late `BATCH -` is ignored. An incomplete
   chathistory batch still goes to the history code (P1). On disconnect, all
   open roots are released.
4. A line tagged with an unknown ref is handled as a normal line, not dropped
   (spec violation, but losing lines is worse). goguma throws on an unknown
   `BATCH -` (`client.dart:630-633`); honk should ignore it.

Why hold and not stream: multiline and history need the whole set anyway; the
manager code is already written for `batch_end`; and with a tree, "is this line
history?" is answered once, at the root, instead of in every handler (P1). The
cost is latency for a big labeled reply (WHO of a huge channel, LIST). honk
should not label LIST or WHO, so that cost does not appear.

How likely is a batch that never closes? Low. Every server here closes its
batches. The limit protects against a buggy bouncer or a dropped link mid
batch. It must be cheap, and it is: one timer sweep every few seconds.

THEORETICAL: depth limits for deep nesting (real depth is at most 3:
labeled-response > chathistory > multiline), duplicate refs, and interleaved
batches for the same target. The tracker ignores a duplicate `BATCH +`; nothing
more is needed.

Experiment (`batchTracker.ts`), real output:

```
--- ergo: labeled CHATHISTORY with a multiline message nested inside
BATCH chathistory #honk label=h1
  LINE PRIVMSG #honk one
  BATCH draft/multiline #honk
    LINE PRIVMSG #honk line A
    LINE PRIVMSG #honk line B

--- netsplit (unknown to the dispatcher): flattened into QUITs
LINE PRIVMSG #honk live line during the batch
LINE QUIT irc.a irc.b   [flattened from netsplit]
LINE QUIT irc.a irc.b   [flattened from netsplit]

--- never closed: line cap 3 releases it, later lines pass through
LINE PRIVMSG #honk 1   [flattened from znc.in/playback]
...
LINE PRIVMSG #honk 4   [flattened from znc.in/playback]
LINE PRIVMSG #honk 5

--- never closed: idle timeout releases it on sweep
BATCH chathistory #honk (incomplete)
  LINE PRIVMSG #honk only line

--- line tagged with a batch that never started: delivered, not dropped
LINE PRIVMSG #honk orphan
```

Note the netsplit case: the live line now shows before the QUITs. The spec
allows that (`batch.md:112`).

### 4.2 Requests: a Promise per request, with label, timeout and AbortSignal

```ts
type Reply =
  | { kind: "ack" }
  | { kind: "line"; line: Line }      // one labeled line (numeric, echo, ...)
  | { kind: "batch"; batch: Batch };  // a labeled batch of any type

interface RequestOptions {
  /** Without labels: does this line or batch answer the request? */
  match: (r: Reply) => boolean;
  timeoutMs?: number;     // default 30 s, like goguma
  signal?: AbortSignal;   // the buffer closed, the user typed /history again
}

class Connection {
  send(command: string, ...params: string[]): void;          // fire and forget, queued
  request(command: string, params: string[], o: RequestOptions): Promise<Reply>;
}
```

Rules:

- With `labeled-response` (and `batch`), add `label=h<n>` and match only by
  label. A labeled `FAIL` rejects with a `ReplyError`. An unknown label is not
  ours (another client on the bouncer, or a reply after our timeout): handle it
  as a normal line.
- Without labels, the `match` function decides, plus: `FAIL <command>` goes to
  the oldest open request for that command; 421, 461, 400 and 263 with the
  command in params[1] reject it (gamja `client.js:836-846`, goguma
  `client.dart:463-473`). Keep at most one unlabeled CHATHISTORY per target in
  flight, like halloy and senpai. honk's current target matching
  (`manager.ts:366-438`) fits into `match`.
- Every request rejects on timeout, on abort, and on disconnect (P10, P12).
- Do not label commands whose reply a bouncer splits or drops: JOIN with
  several channels, PART, multi-target PRIVMSG (P10). Do not label LIST.
- CHATHISTORY: clamp the limit to ISUPPORT `CHATHISTORY` (soju refuses a bigger
  one, `downstream.go:3172-3177`), use `msgid=` when `MSGREFTYPES` allows it
  (B5), and treat `draft/chathistory-end` or a batch smaller than the limit as
  "no more" (halloy `client.rs:4980-4986`).

Echo and delivery:

- With labeled-response and echo-message, label each PRIVMSG part. The echo
  comes back with that label (ergo, inspircd, soju single target; P11). That
  replaces the text matching in `echo.ts` and the delivery PING: the labeled
  echo, a labeled error (404, 401), or an ACK says "the server has it".
- Without labels, keep `EchoTracker` and the PING probe, but send one delivery
  PING per queue drain, after the last queued line, not one per line (P9).

Experiment (`request.ts`), real output:

```
labeled BEFORE (h1): resolved batch chathistory 100 items
labeled LATEST (h2): resolved batch chathistory 50 items      (replies came in reverse order)
labeled FAIL (h3): rejected: FAIL CHATHISTORY INVALID_TARGET BEFORE #nope Messages could not be retrieved
ACK (h4): resolved ack
unlabeled #honk batch taken by the #rust request: false
unlabeled LATEST #rust: resolved batch chathistory 3 items
aborted WHOIS: rejected: user closed the buffer
WHO with 50 ms timeout: rejected: no reply to WHO in time
```

### 4.3 The send path

**Byte budget.** For PRIVMSG and NOTICE:

```
budget = LINELEN(512) - len(":" nick "!" user "@" host " " CMD " " target " :" "\r\n")
```

Count bytes, not characters. Tags are a separate 4094-byte budget and do not
count. Learn `user@host` as others see it from your own JOIN echo (the server
always sends `:you!user@host JOIN #c`), and from 396 and CHGHOST. Before that,
use USERLEN/HOSTLEN or 10/63. Keep a small margin for a STATUSMSG prefix (the
multiline spec suggests 10, `multiline.md:154-160`). `textBudget` in
`splitter.ts` gives 470 bytes for `goose!~goose@user/goose` in `#honk`, and 342
for a 30-byte nick, 11-byte user, 63-byte host and 50-byte channel.

**Splitting.** Cut on grapheme boundaries with `Intl.Segmenter`, at the last
space that fits (the space is dropped); with no space, at the last grapheme
that fits; a single grapheme bigger than a line (zalgo, THEORETICAL) is cut by
code point. /me: budget minus 9, each part wrapped in `\x01ACTION ...\x01`.
Results from `splitter.ts`:

```
budget for #honk: 470 bytes
ASCII words, 1200 chars: 3 parts, bytes 467/467/270
family emoji x40, no spaces: 3 parts, bytes 450/450/100   every part is whole graphemes: true
Thai, no spaces: 3 parts, bytes 468/465/327, part starts with a combining mark: false
CJK, no spaces: 4 parts, bytes 468/468/468/396
one URL of 620 bytes: see...(3) | https://example.com/aaaa...(470) | aaaa...(153)
/me, 1000 ASCII chars: 3 parts, bytes 464/464/93
```

The URL case shows one weakness: "see" goes alone in the first line because
the URL does not fit after it. That is fine; a URL longer than a line breaks
in every client. Formatting codes do not carry over to the next part
(girc does it, `format.go:384-470`); leave that out.

**JOIN.** Pack channels (and keys, keyed channels first) into lines of at most
510 bytes, and at most TARGMAX JOIN channels per line when the server sends it
(inspircd: 10). Test that the channel that does not fit starts the next line
(P7). This fixes S3.

**Flood control.** A token bucket in front of the socket, with a priority lane:

- PONG, and everything before 001 (CAP, AUTHENTICATE, NICK, USER), skip the
  bucket (weechat `irc-server.c:3374-3384`).
- Then user lines (PRIVMSG, NOTICE, commands), then background lines
  (CHATHISTORY fills, MARKREAD, WHO), like halloy's three queues
  (`rate_limit.rs:94-175`).
- Default: burst 5, then 1 line per second. Turn it off when ISUPPORT has
  `SAFERATE` or `soju.im/SAFERATE` (halloy does, `client.rs:3158-3167`; soju
  advertises it, `downstream.go:293`).

The simulator (`sendQueue.ts`) models inspircd's example config and ergo's
default. A paste of 512-byte lines, real output:

```
no queue, 50 lines + PING each (honk today)  inspircd: killed: RecvQ exceeded after 10 lines   ergo: ok, 48.0 s
no queue, 15 lines, no PING                  inspircd: ok, 6.1 s     ergo: ok, 5.5 s
no queue, 25 lines, no PING                  inspircd: ok, 16.1 s    ergo: ok, 10.5 s
bucket 5 / 0.5 per s, 50 lines + PING each   inspircd: ok, 190.1 s   ergo: ok, 190.0 s
bucket 5 / 0.5 per s, 50 lines, no PING      inspircd: ok, 90.1 s    ergo: ok, 90.0 s
bucket 10 / 1 per s, 50 lines, no PING       inspircd: ok, 40.2 s    ergo: ok, 40.1 s
bucket 20 / 2 per s, 50 lines, no PING       inspircd: killed: RecvQ exceeded after 18 lines   ergo: ok, 23.0 s
```

So on inspircd with the example config, the danger is not "Excess Flood" but
"RecvQ exceeded": fakelag keeps the lines in a 10 KB recvq
(`inspircd.example.conf:432-439` says so). About 30 full lines at once is
enough. A bucket refilling at 1 line/s or slower never grows the recvq,
whatever the burst up to 10. ergo never disconnects; it only delays.
Libera (solanum) is not vendored, so its numbers are UNVERIFIED; the RFC
2813 rule (burst 5, 1 per 2 s) is the safe fallback if 1 per second turns out
too fast there. Make the rate a config value.

**Multiline sending (later, #110).** Only ergo supports it here, with
`max-bytes=4096,max-lines=100`. Send `BATCH +r draft/multiline <target>` with
the label on the BATCH line, one PRIVMSG per typed line, long lines split with
the space left at the end and `draft/multiline-concat` on the next part
(`multiline.md:126-130`). Count body bytes plus one per line break toward
max-bytes; start a new batch when a limit would be passed (weechat does this,
`irc-message.c:1598-1845`). On `FAIL BATCH MULTILINE_*`, fall back to plain
lines. ergo bills the batch as one fakelag unit (`client.go:252-266`); honk
should still pass the whole batch through the bucket as one item.

### 4.4 Sketch of the module

```ts
// src/irc/proto/ (sketch, names are suggestions)
export interface Line { tags: Record<string, string>; source?: Source; command: string; params: string[] }

export interface Batch {
  ref: string; type: string; params: string[]; tags: Record<string, string>;
  items: (Line | Batch)[];
  incomplete: boolean;   // released by a limit, not by BATCH -
}

export type Incoming =
  | { kind: "line"; line: Line }      // not in a batch, or from a flattened one
  | { kind: "batch"; batch: Batch };  // a finished root batch of a type someone handles

export class Connection {
  constructor(opts: { socket: Socket; clock: Clock; flood: { burst: number; perSecond: number } });

  /** Every incoming line or finished batch, after requests took theirs. */
  onIncoming: (i: Incoming) => void;

  /** Queued behind the flood bucket. PONG and pre-registration lines skip it. */
  send(command: string, params: string[], o?: { tags?: Record<string, string>; priority?: "user" | "background" }): void;

  /** A command with a reply. Label when possible, else `match`. */
  request(command: string, params: string[], o: RequestOptions): Promise<Reply>;

  /** Splits, wraps /me, and sends; one label per part when labels work. Resolves per part. */
  say(target: string, text: string, o?: { action?: boolean; notice?: boolean }): Promise<Reply>[];

  /** Several JOIN lines under 510 bytes and TARGMAX. */
  join(channels: { name: string; key?: string }[]): void;
}
```

All timers take the `Clock` honk already has (`src/clock.ts`), so the tests can
use a fake clock like the prototypes do.

## 5. Claims to check live

Each one has a source; the Docker tests should confirm or correct it.

1. ergo (default config): after 5 fast lines, lines are processed 500 ms apart,
   and the client is never disconnected for flood, also with 200 lines at
   once (`default.yaml:976-1002`).
2. ergo: PING counts toward fakelag, so 5 PRIVMSG + 5 PING at once delay the
   later lines (`client.go:743-749`).
3. inspircd with `inspircd.example.conf`: 30 PRIVMSG lines of 510 bytes sent at
   once give "RecvQ exceeded"; 15 do not (simulator; `clients.cpp:72-137`).
4. inspircd: with `fakelag="no"` and `threshold="10"`, 11 fast PRIVMSG give
   "Excess Flood" (`clients.cpp:136-137`).
5. inspircd: PONG costs 0 and PING costs 1000 (`core_user.cpp:42`, `:60-67`).
6. inspircd: a 600-byte PRIVMSG is cut, not refused with 417
   (`serialize_rfc.cpp:64-87`); ergo answers 417 (`client.go:768-771`).
7. ergo: a PRIVMSG that fits as sent but not after the relay prefix is refused
   with 417 "Line too long to be relayed without truncation"
   (`channel.go:1376-1378`).
8. ergo: a labeled `CHATHISTORY LATEST #c * 10` comes back as
   `@label=x BATCH +r chathistory #c`, with no labeled-response wrapper
   (`responsebuffer.go:240-254`).
9. soju: the same request comes back wrapped in a `labeled-response` batch, or
   with the label on the chathistory batch (shape UNVERIFIED).
10. soju with an ergo upstream: a labeled single-target PRIVMSG gets a labeled
    echo; a labeled `PRIVMSG a,b` gets no label and no ACK
    (`upstream.go:2302-2319`, `downstream.go:2648-2655`).
11. soju: a labeled `JOIN #a,#b` gets no ACK (`downstream.go:2151-2156`).
12. soju: `CHATHISTORY LATEST #c * 2000` gives
    `FAIL CHATHISTORY INVALID_PARAMS`; ergo clamps it to 1000 and answers
    (`downstream.go:3172-3177`, `handlers.go:896-903`).
13. ergo: a multiline message in history arrives nested in the chathistory
    batch (`responsebuffer.go:134-138`).
14. ergo: a multiline batch of 101 lines gives
    `FAIL BATCH MULTILINE_MAX_LINES 100` (`handlers.go:2365-2408`).
15. inspircd: a JOIN of 15 channels in one line joins all 15, even though
    TARGMAX says JOIN:10 (`cmd_join.cpp:40,51`).
16. inspircd: a labeled PRIVMSG with echo-message gets the label on the echo
    (inferred from `ircv3_labeledresponse.cpp:186-191`).
17. Does any test server send `netsplit`/`netjoin` batches? None of the three
    vendored ones does.

## 6. Open questions

1. Flood rate on Libera (solanum) and UnrealIRCd: not vendored. Can the Docker
   setup add solanum, to check "burst 5, 1 per second"?
2. Should honk label every outgoing line (senpai does, so a bouncer routes
   replies only to the sender, `irc/channel.go:67-75`), or only lines whose
   reply it waits for? Labeling everything costs nothing on the wire but means
   every ACK has to be swallowed.
3. When labels work, should delivery tracking drop the PING probe entirely?
   A labeled echo, error or ACK proves arrival. A dead link still needs a
   timer, which the request timeout gives.
4. A netsplit summary: one Event per channel ("12 people left") needs the tree
   before flattening. Worth doing in the first version, or later?
5. With a send queue, a line can wait seconds before it leaves. Should honk
   show "queued" separately from "sending"?
6. Unlabeled CHATHISTORY: one per target at a time (halloy) or one in total
   (gamja)? One per target is enough when batches carry the target, which
   every server here does.
