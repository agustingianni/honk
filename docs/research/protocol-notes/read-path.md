# The read path and the event model

Research notes for honk's own IRC protocol layer, 2026-11-28. Topic: how bytes
become lines, lines become text, text becomes a message, and how messages
reach the rest of the app.

Paths in `vendor/` are written from `vendor/`, for example
`clients/halloy/irc/src/codec.rs:46`. Paths in honk start at the repo root,
for example `src/irc/ircLine.ts:28`. The experiments are in
`vendor/experiments/read-path/` and every result quoted here is real output.
Text marked **Recommendation** is advice, not fact. Text marked
**THEORETICAL** is a case that is very unlikely in practice; it must not make
the design more complex. **UNVERIFIED** means I could not check it.

Batches and the send path are covered in more depth in
[batches-send.md](batches-send.md). This note covers the layer below them and
says where the two notes meet (section 4.5).

## Summary

1. Frame on bytes, on `\n`, and strip `\r` before it. Decode each whole line:
   UTF-8 with `fatal: true`, and windows-1252 if that fails. This removes T1
   (U+FFFD at a 4 KB read edge) and T3 (Latin-1 users) from irc-specs.md.
2. A prototype parser of about 60 lines passes all 35 `msg-split` and all 7
   `userhost-split` vectors from parser-tests. honk's `parseLine` passes 30
   (no tag unescaping), gamja 30, irc-client-ts 29.
3. Deliver every line, in wire order, synchronously, to a small set of
   listeners. Each delivery carries the line's batch chain and its time.
   `BATCH -` carries the closed batch with all its lines. This is the
   gamja and goguma model. Nothing is held back, so nothing can be lost.
4. Do not use one EventEmitter event per command, and do not use an
   AsyncIterable for dispatch to the app. Use AsyncIterable only at the
   socket edge (`for await (const chunk of socket)`), and AbortSignal for the
   connection and for each wait.
5. The protocol layer owns only what it needs to read lines: caps, ISUPPORT,
   own nick, open batches, labels. Channels, users and buffers stay in the
   app, as they are now in `src/irc/manager.ts`.

## 1. How each client does it

### 1.1 Framing and decoding

| Client | Line end | Longest line, and what happens past it | Decoding | Fallback for bad UTF-8 |
|---|---|---|---|---|
| halloy (Rust) | `\r\n` only (`clients/halloy/irc/src/codec.rs:46`) | 16 KiB, then `LineTooLong` (`codec.rs:15`, `:49-56`); the stream ends with an error and the connection closes (`data/src/stream.rs:522`) | per line (`codec.rs:31-36`) | ISO-8859-1 for the whole line (`codec.rs:34`, tests `:148-162`); added in a recent release: "Display messages from legacy ISO-8859-1 clients instead of replacing invalid UTF-8 bytes" (`CHANGELOG.md:128`) |
| senpai (Go) | `bufio.Scanner`, so `\n` with an optional `\r` (`clients/senpai/irc/channel.go:30`), plus one more `\r` stripped for an UnrealIRCd bug (`channel.go:34-35`) | Scanner default (64 KiB in Go's stdlib); past it `Scan` returns false and the connection ends (`channel.go:31-45`) | per line | none: `strings.ToValidUTF8` with U+FFFD (`channel.go:33`) |
| irc-go (Go) | `\n` or `\r\n`, not a lone `\r` (`clients/irc-go/ircreader/ircreader.go:53-70`) | `MaxLineLen` + tags (`ircevent/irc.go:146`); past it `ErrReadQ` and disconnect (`ircreader.go:77-79`, `irc.go:151-159`) | none (Go string = bytes) | a tag value that is not UTF-8 rejects the whole line (`ircmsg/tags.go:102-104`, `ircmsg/message.go:332-335`) |
| girc (Go) | `ReadString('\n')`, CR/LF trimmed at both ends (`clients/girc/conn.go:150`, `event.go:62`) | no limit (`bufio.Reader.ReadString` grows) | none | none |
| gamja (browser JS) | WebSocket: one frame is one line (`clients/gamja/lib/client.js:217-223`) | none | the browser (text frames are UTF-8) | none |
| goguma (Dart) | Dart `LineSplitter` (`clients/goguma/lib/irc/socket.dart:31`); it also ends a line at a lone `\r` (Dart SDK docs, UNVERIFIED here) | no limit | streaming decoder bound to the socket, so a cut character is safe (`socket.dart:29-30`) | none: `allowMalformed: true` gives U+FFFD (`socket.dart:29`) |
| irc-framework (JS) | `\n` (`clients/irc-framework/src/transports/net.js:243`) | no limit: `incoming_buffer` grows (`net.js:234-237`) | per line with iconv (`net.js:255`) | none automatic; one encoding per connection (`net.js:291-305`) |
| weechat (C) | `\n`; every `\r` is dropped, even mid line (`clients/weechat/src/plugins/irc/irc-server.c:3709-3740`) | 64 KiB; the rest of the line is ignored, so the line is cut, not dropped (`irc-server.c:3669-3675`, `irc-server.h:138`) | per line, charset plugin | charset plugin settings |
| hexchat (C) | `\n`; every `\r` is dropped (`clients/hexchat/src/common/server.c:352-358`) | 8704 bytes; extra bytes overwrite the last one, so the line is cut (`hexchat.h:511`, `server.c:360-366`) | per line (`server.c:282-288`) | U+FFFD for "UTF-8" (`text.c:54`); a per-network encoding is possible (`servlist.c:159` shows a CP1252 network) |
| irssi (C) | not checked | not checked | per line, `recode` | CP1252 by default (`clients/irssi/src/core/recode.c:298`, used at `:131-139`) |
| irc-client-ts (honk today) | `\r\n` only (`node_modules/irc-client-ts/dist/core/parsers.js:121-131`) | none in the library; honk's `LineSplitter` drops lines over 64 KiB before the library sees them (`src/irc/ircLine.ts:12`, `:58-64`) | per 4 KB read, without `stream: true` (`dist/core/client.js:139`): bug T1 | none |
| honk's own `LineSplitter` | `\n`, one `\r` stripped (`src/irc/ircLine.ts:49`, `:77-78`) | 64 KiB, dropped with a notice (`ircLine.ts:58-64`, `manager.ts:1035-1046`) | per line (`ircLine.ts:79`) | none: U+FFFD (`ircLine.ts:26`) |

### 1.2 Parsing

| Client | Tag unescape, lone `\` at the end | Many spaces between params | Unknown command or numeric | Parse error |
|---|---|---|---|---|
| halloy | dropped (`irc/proto/src/parse.rs:71-72`) | handled (`parse.rs:142-144`) | `Command::Unknown` / numeric enum with fallback (`irc/proto/src/command.rs:155-157`, `:283`) | logged and skipped (`data/src/stream.rs:519-521`) |
| senpai | dropped (`irc/tokens.go:79-102`) | gives empty params (`tokens.go:281-290`, from reading) | kept: commands are strings | skipped silently (`irc/channel.go:36-39`) |
| irc-go | dropped (`ircmsg/tags.go:58-65`) | handled (`ircmsg/message.go:192-197`, `:289-305`) | kept: strings | logged and skipped (`ircevent/irc.go:167-176`) |
| girc | not checked | `strings.Fields` for middle params (`event.go:129`, `:152`) | kept: strings | **fatal**: the read loop returns the error (`conn.go:156-159`, `:416-418`) |
| gamja | wrong: an escaped `\\` at the end is dropped too (`lib/irc.js:116-119`); a value with a second `=` is cut (`lib/irc.js:112`) | gives empty params (`lib/irc.js:206-220`) | kept: strings | thrown; the client disconnects (`lib/client.js:217-223`) |
| goguma | **kept** (`lib/irc/message.dart:213`), against message-tags.md:76-77 | gives empty params (`message.dart:84-98`, from reading) | kept: strings | FormatException into the stream's onError |
| irc-framework | dropped (`src/messagetags.js:16-22`) but tag **keys are lowercased** (`messagetags.js:44`), against message-tags.md:55 | handled (`src/irclineparser.js:18-20`) | `unknown command` event (`src/commands/handler.js:64-68`, `:82-84`) | none expected |
| irc-client-ts | kept (`dist/core/parsers.js:29-31`) | gives empty params (vector result below) | **dropped**: `PROTOCOL.ALL[command]` is undefined (`parsers.js:96-97`): bug W3 | none |
| honk `parseLine` | no unescaping at all (`src/irc/ircLine.ts:136-144`) | handled (`ircLine.ts:153`) | kept | none |

### 1.3 Dispatch, ordering and state

| Client | Hand-off to the app | One handler sees everything? | Batches | Who owns channel and user state |
|---|---|---|---|---|
| halloy | the stream loop collects messages for 50 ms (`data/src/stream.rs:1008-1014`) and sends them as one `Update::MessagesReceived` (`stream.rs:528-531`); `Client::receive` returns `Vec<Event>` of a closed enum (`data/src/client.rs:122-138`, `:1471-1517`) | yes, `receive` sees all | events of a batch are held in `batch.events` until `BATCH -`, also for unknown types (`client.rs:1655-1666`) | the `data` crate's `Client` (`client.rs:202-245`) |
| senpai | goroutine -> channel (`irc/channel.go:20-46`); `Session.HandleMessage` returns one typed `Event` struct (`irc/events.go`, `irc/session.go:748-763`); the app switches on the type | yes | only CHATHISTORY, targets, search and bouncer batches are collected (`session.go:784-828`); others pass through | `irc.Session` (`session.go:125`) |
| irc-go | callbacks per command (`ircevent/irc_callback.go:33-41`), raw callbacks for every line (`:161-168`) | raw callbacks | held until the root ends; batch callbacks, or "flattened" line by line if none takes it (`irc_callback.go:126-131`, `:393-401`); 8 MiB total cap (`irc.go:905`) | the app |
| girc | handlers per command plus `ALL_EVENTS` "*" (`constants.go:26`, `handler.go:37-43`); "background" handlers run in goroutines | yes | not checked | the library (`state.go`) |
| gamja | `EventTarget`, one `message` event for every line, with `msg.batch` set (`lib/client.js:357-363`, `:501-503`); requests listen with `capture: true` until a predicate is done (`client.js:860-885`) | yes | streamed: each line is delivered at once with its open batch; the batch object is deleted after `BATCH -` is delivered (`client.js:505-509`) | the app (`state.js`, `store.js`) |
| goguma | broadcast `Stream<ClientMessage>`, `sync: true` (`lib/client.dart:153`, `:181`); every message has a `batch` with a parent chain (`client.dart:1358-1376`); `BATCH -` becomes `ClientEndOfBatch` with the child batch and its messages (`client.dart:627-636`, `:1395-1400`) | yes | streamed, like gamja; the client's own state is not changed by lines inside `chathistory` (`client.dart:645-648`) | the app (`client_controller.dart`, `models.dart`) |
| irc-framework | EventEmitter with named events, numerics mapped to names (`src/commands/handler.js:57-68`); an extra `all` event (`handler.js:86-93`) | `all` and `raw` | held until `BATCH -` (`handler.js:38-53`, `handlers/misc.js:309-354`) | optional `Channel` objects in the library; The Lounge keeps its own |
| irc-client-ts | EventEmitter, about 33 events used by honk (`src/irc/manager.ts`) | only `raw`, and honk's own `onRawLine` | held until `BATCH -`, and lines of unknown types are lost (irc-specs.md B1) | split: the library has `state`, honk has its own |

## 2. Spec requirements that matter in practice

Framing (modern-irc `_includes/c2s_structure.md`):

- A message ends with `\r\n` (`:10`). Read into a buffer and parse only
  complete lines; "If you encounter an empty message, silently ignore it"
  (`:12`, again at `:128`).
- "Servers SHOULD handle single `\n` character ... as if it was a `\r\n`
  pair" (`:126`). That sentence is about servers, but accepting `\n` costs
  nothing in a client. Every vendored server sends `\r\n`, so LF-only is
  **THEORETICAL**; it is still free to accept.
- 512 bytes for the message, plus 8191 for tags in what a client receives
  (`:32`; message-tags.md:190). soju may advertise `LINELEN=4096`
  (`servers/soju/downstream.go:1331`) and InspIRCd sends its configured
  `LINELEN` (`servers/inspircd/modules/core/info/isupport.cpp:131`). So a
  real line can be 8191 + 4096 bytes. honk's 64 KiB limit has room.

Parsing:

- "one or more ASCII SPACE characters" separate parts (`c2s_structure.md:20`,
  `:30`). Real servers send double spaces: two of the parser-tests vectors
  come from Mozilla's tests against real servers
  (`:gravel.mozilla.org 432  #momo ...`, `MODE #foo-bar +o foobar  `).
- The trailing param is a normal param (`modern-appendix.md:1695`). Keep it
  in `params`; never trim it. irc-client-ts trims it (`parsers.js:109`).
- The verb is case insensitive; uppercase it (`modern-appendix.md:1731`).
- Tag keys are case sensitive and an odd key name MUST NOT reject the
  message (`ircv3-specifications/extensions/message-tags.md:55`).
- Empty and missing tag values are the same (`message-tags.md:59`).
- Lone `\` at the end gives nothing; `\b` gives `b` (`message-tags.md:76-79`).
- Last copy of a duplicate key wins (parser-tests `msg-split.yaml:307`).
- Tag values are UTF-8; implementations "SHOULD NOT substitute replacement
  bytes" (`message-tags.md:57`). In practice tags come from the server
  (msgid, time, account) and are ASCII. **THEORETICAL** for honk.

Encoding:

- "When decoding, we generally recommend trying UTF-8 and falling back to
  Latin-1" (`modern-appendix.md:1658`). Latin-1 users still exist: halloy got
  the bug report and added the fallback (`CHANGELOG.md:128`), and irssi falls
  back to CP1252 by default (`recode.c:298`).
- `UTF8ONLY`: servers MUST NOT relay non-UTF-8 content (`utf8-only.md:20`).
  The client's duty is only on the send side (`utf8-only.md:22`). Ergo
  (`servers/ergo/irc/config.go:1961`) and InspIRCd
  (`servers/inspircd/modules/ircv3_utf8only.cpp:287`) can send it, and soju
  passes it on (`servers/soju/downstream.go:329`). On a UTF8ONLY server the
  fallback never runs, so the read path does not need to look at the token.

Server time:

- Exactly `YYYY-MM-DDThh:mm:ss.sssZ`, UTC (`server-time.md:32-37`). Ergo
  (`servers/ergo/irc/utils/args.go:15`), soju (`servers/soju/xirc/xirc.go:49`)
  and InspIRCd (`servers/inspircd/include/modules/ircv3_servertime.h:39-40`)
  all send three digits and `Z`. ZNC: UNVERIFIED (not vendored).

Batches (`batch.md`): types are opaque (`:72`); a client MAY ignore the type
and process lines one by one, "if the type is unknown to the client"
(`:80-81`); batches nest, and Ergo does nest them: chathistory inside
labeled-response (`servers/ergo/irc/responsebuffer.go:194-205`).

## 3. Pitfalls seen in real code

All but the last two are from reading or from the experiments in section 4.

1. **Decoding per read.** irc-client-ts decodes each 4 KB read alone
   (`dist/core/client.js:139`). A cut UTF-8 character becomes U+FFFD for
   good (irc-specs.md T1). Framing on bytes first fixes it; see the "split
   inside a UTF-8 char" and "one byte per read" results below.
2. **Holding batch lines and losing them.** irc-client-ts drops lines of
   batch types it does not know (irc-specs.md B1). irc-framework drops a line
   whose batch ref it has no record of (`src/commands/handler.js:45-50`).
   irc-go drops a line with an unknown label (`ircevent/irc_callback.go:448`)
   and with an unknown batch ref (`:409`). Every loss path comes from
   holding lines back.
3. **One bad line kills the connection.** girc returns from the read loop on
   a line it cannot parse (`conn.go:156-159`, `:416-418`), and an empty line
   is such a line (`event.go:62`). gamja disconnects when a handler throws
   (`lib/client.js:217-223`). senpai disconnects on a line over 64 KiB
   (`irc/channel.go:30-45`), halloy over 16 KiB (`codec.rs:49-56`).
4. **No limit on a line.** irc-framework (`net.js:234`), girc (`conn.go:150`)
   and goguma (`socket.dart:31`) buffer a line without end. A server that
   never sends `\n` fills memory. Likely only with a broken or hostile
   server, but the guard is three lines. honk already has it.
5. **Cutting instead of dropping.** weechat (`irc-server.c:3669-3675`) and
   hexchat (`server.c:360-366`) keep the first part of an overlong line and
   parse it. A cut NAMES or ISUPPORT line then looks valid but is wrong.
6. **Tag unescaping mistakes.** goguma keeps a lone `\` (`message.dart:213`).
   gamja cuts a value at a second `=` (`irc.js:112`) and also eats a real
   escaped backslash at the end (`irc.js:116-119`). honk's `parseLine` does
   not unescape at all (`ircLine.ts:136-144`). irc-framework lowercases keys
   (`messagetags.js:44`). Results are in section 4.2.
7. **Plain objects as tag maps.** honk's `parseLine` uses `{}`
   (`ircLine.ts:135`). A tag named `__proto__` disappears, and a missing tag
   named `constructor` reads as a function. **THEORETICAL** (no server sends
   these), but a `Map` costs nothing.
8. **Trimming the trailing param.** irc-client-ts calls `trimEnd()`
   (`parsers.js:109`): "lol :) " loses its space, and ASCII art or code
   pasted in a channel loses trailing spaces.
9. **Loose time parsing.** `Date.parse` takes `2026-11-28T10:00:00` as local
   time, `1` as the year 2001, and rolls `02-31` into March (results below).
   honk's `lineTime` uses it (`ircLine.ts:183-188`); irc-framework too
   (`src/commands/command.js:36`). The opposite mistake: senpai's layout
   `".000Z"` (`irc/tokens.go:370`) rejects a time without milliseconds; I
   ran Go's `time.Parse` with it (`experiments/read-path/gotime/main.go`):
   `2026-11-28T10:00:00Z ok=false`. girc's `".999Z"` (`cap.go:49`) accepts it.
10. **Strict tag key grammar.** halloy's tag key parser only takes letters,
    digits and `-` after the vendor (`parse.rs:79-83`). If a key does not
    match, the whole line fails to parse and is dropped (`stream.rs:520`).
    message-tags.md:55 forbids rejecting a message for that. **THEORETICAL**:
    I know of no server that sends such keys. (From reading; I did not run
    halloy.)
11. senpai strips one extra `\r` for "https://bugs.unrealircd.org/view.php?id=6598"
    (`irc/channel.go:34-35`): a real server sent `\r\r\n`. The prototype
    strips every `\r` before the `\n` for the same reason.
12. halloy fixed Latin-1 text shown as U+FFFD (`CHANGELOG.md:128`): real
    users on real networks still send Latin-1.

## 4. Recommended design for honk

**Recommendation.** Four small layers. Only the last one knows about honk.

```
socket chunks --LineFramer--> line bytes --decodeLine--> string
  --parseMessage--> Message --Session.receive--> Incoming --> listeners (manager.ts)
```

### 4.1 Read loop: AsyncIterable at the edge only

```ts
async function readLoop(socket: Socket, session: Session, signal: AbortSignal) {
  signal.addEventListener("abort", () => socket.destroy(signal.reason), { once: true });
  const framer = new LineFramer();
  for await (const chunk of socket as AsyncIterable<Buffer>) {
    for (const e of framer.push(chunk)) {
      if (e.kind === "too-long") session.reportTooLong(e.bytes);
      else session.receive(decodeLine(e.bytes).text);
    }
  }
}
```

`experiments/read-path/socket-loop.ts` runs this against `Bun.listen` with
`node:net`: a character cut between two writes arrives whole, a server close
ends the loop, and an abort stops it:

```
   001 ["goose","Welcome café"]
   PING ["x"]
normal close: server closed
   PING ["a"]
abort after 30 ms: stopped: TimeoutError
```

### 4.2 Framer, decoder, parser

`experiments/read-path/parse.ts`. The parts that matter:

```ts
export interface Message {
  readonly tags: ReadonlyMap<string, string>; // "" for both "k" and "k="
  readonly source: string | undefined;        // "alice!a@host", no ":"
  readonly command: string;                   // uppercase: "PRIVMSG", "470"
  readonly params: readonly string[];         // trailing included, never trimmed
}

const utf8Strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const cp1252 = new TextDecoder("windows-1252");
export function decodeLine(bytes: Uint8Array) {
  try { return { text: utf8Strict.decode(bytes), fallback: false }; }
  catch { return { text: cp1252.decode(bytes), fallback: true }; }
}

export function parseServerTime(v: string | undefined): number | undefined
// /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?Z$/ plus a
// round trip through Date.UTC that rejects "02-31".
```

Decisions:

- Frame on `\n`; strip every `\r` before it; skip empty lines; drop a line
  over 64 KiB and report it once (what honk does now).
- Decode the whole line, not per param. halloy does the same
  (`codec.rs:148-162`). Decoding per param would keep UTF-8 tags correct on
  a Latin-1 line, but tags are ASCII in practice (**THEORETICAL**).
- Ignore `UTF8ONLY` on the read path (section 2).
- Keep `source` as a string; parse it with `parseSource` only where needed.
- Numerics stay strings ("353"); give them named constants
  (`RPL_NAMREPLY = "353"`) like gamja (`lib/irc.js:4-43`). Never map an
  unknown one to `undefined`.

Results, `bun run parser-tests.ts` (vectors from
`specs/parser-tests/tests/`, verbs compared case insensitively, as the
vectors use lowercase verbs):

```
prototype: 35/35 msg-split
honk ircLine.parseLine: 30/35 msg-split      (5 tag escaping cases)
gamja: 30/35 msg-split                       (4 double space cases, "\1")
irc-client-ts (verb not checked: it maps commands to names): 29/35 msg-split
  FAIL ":coolguy PRIVMSG bar :lol :) "  got params ["bar","lol :)"]
  FAIL ":gravel.mozilla.org 432  #momo :Erroneous Nickname: Illegal characters"
       got ["","#momo","Erroneous Nickname: Illegal characters"]
prototype: 7/7 userhost-split
irc-client-ts: 5/7 userhost-split            ("coolguy@127.0.0.1", "coolguy!ag")
```

`bun run edge-cases.ts` (run with `TZ=Europe/Madrid`):

```
split inside a UTF-8 char                    ["PRIVMSG #a :café"]
LF only (no CR)                              ["PING a","PING b"]
CR only is not a terminator                  ["PING a\rPING b"]
\r\r\n (senpai's UnrealIRCd workaround)      ["PING a"]
empty lines are skipped                      ["PING a"]
overlong line is dropped, next line kept     ["PING a","<too-long 65546>","PING b"]
one byte per read                            ["@time=... :n!u@h PRIVMSG #a :😀 ok"]
cp1252 fallback caf\xE9                      {"text":"café","fallback":true}
cp1252 0x80 is the euro sign                 {"text":"€","fallback":true}
spec example, prototype                      "raw+:=,escaped; \\"
spec example, gamja split('=',2)             "raw+:"
gamja: escaped backslash at end a\\          "a"
honk parseLine: __proto__ tag                ["msgid"]
honk parseLine: missing 'constructor' tag    "function"
2026-11-28T10:00:00      prototype: rejected   honk lineTime: 2026-11-28T09:00:00.000Z
1                        prototype: rejected   honk lineTime: 2000-12-31T23:00:00.000Z
2026-02-31T00:00:00.000Z prototype: rejected   honk lineTime: 2026-03-03T00:00:00.000Z
2026-11-28T10:00:00Z     prototype: 2026-11-28T10:00:00.000Z
```

(The spec example is `message-tags.md:340`.)

### 4.3 The event model: one ordered stream with batch context

`experiments/read-path/session.ts`, which type checks with `strict` and
`noUncheckedIndexedAccess` like honk's `tsconfig.json`:

```ts
export interface Batch {
  readonly ref: string;
  readonly type: string;                  // opaque: "chathistory", "znc.in/playback", ...
  readonly params: readonly string[];
  readonly tags: ReadonlyMap<string, string>;
  readonly parent: Batch | undefined;
  readonly messages: readonly Incoming[]; // filled as lines arrive
}

export interface Incoming {
  readonly msg: Message;
  readonly batch: Batch | undefined;      // innermost open batch
  readonly closed: Batch | undefined;     // set on "BATCH -ref": the whole batch
  readonly time: number;                  // server-time, or receive time
  readonly timeFromServer: boolean;
}

export class Session {
  onMessage(l: (m: Incoming) => void): () => void; // returns "unsubscribe"
  waitFor(pred: (m: Incoming) => boolean, signal: AbortSignal): Promise<Incoming>;
  receive(line: string): void;  // parse, track batches, deliver to every listener
}

export function batchOf(m: Incoming, type: string): Batch | undefined;
```

Rules:

1. Every line is delivered at once, in wire order, to every listener:
   unknown commands, unknown numerics, lines in unknown batches. One
   listener (the manager) sees everything, so there is no "raw" side
   channel like `onRawLine` today (`manager.ts:2145`).
2. Delivery is synchronous. Each listener call is wrapped in `try/catch`
   and reported, like honk's `reportBug` (`manager.ts:1019-1025`), so one
   bug cannot stop the others or the read loop.
3. Request and reply: `waitFor` with an `AbortSignal` (often
   `AbortSignal.timeout(ms)`), registered **before** the command is sent.
4. State the protocol needs lives in `Session`: caps, ISUPPORT, own nick,
   open batches, labels, PING -> PONG. Channel members, buffers and the Log
   stay in the manager.
5. Lines inside `chathistory` must not change live state. Check it once, at
   the top of the manager's listener, with `batchOf(m, "chathistory")`, as
   goguma does (`client.dart:645-648`). Ergo's `draft/event-playback` sends
   real JOIN and MODE lines inside history (comment at `src/irc/manager.ts:1062-1064`,
   next to the `draft/event-playback` request), so this check is needed.
6. For type safety, give the commands honk handles a typed view. A
   discriminated union with an exhaustive `switch` makes a new member a
   compile error. Unknown commands stay plain `Message`s:

```ts
export type Known =
  | { type: "privmsg" | "notice"; from: string; target: string; text: string }
  | { type: "join"; nick: string; channel: string; account: string | undefined }
  | { type: "numeric"; code: string; me: string; args: readonly string[] };
export function view(msg: Message): Known | undefined;
```

Adding `| { type: "part"; nick: string }` without a `case` gives:
`error TS2322: Type '{ type: "part"; nick: string; }' is not assignable to type 'never'.`

Real output of `bun run session.ts` (one listener prints, a second one always
throws; the "bug report" lines are left out here):

```
  (no typed view) BATCH +p1 znc.in/playback #honk
  alice -> #honk: from the buffer [in znc.in/playback]
  BATCH znc.in/playback closed with 1 messages
  (no typed view) BATCH +L labeled-response
  (no typed view) BATCH +h chathistory #honk [in labeled-response]
  bob -> #honk: old line [in chathistory < labeled-response]
  BATCH chathistory closed with 1 messages [in labeled-response]
  BATCH labeled-response closed with 2 messages
  numeric 470 #old #new Forwarding
  (no typed view) FOOBAR x y z
waitFor 470 -> goose #old #new Forwarding
```

The ZNC playback line, which irc-client-ts drops (B1), arrives; numeric 470,
which irc-client-ts drops (W3), arrives; the throwing listener does not stop
anything.

### 4.4 Why not the other dispatch designs

`bun run dispatch.ts`, 500 000 lines in 16 KiB chunks, Apple Silicon, Bun 1.4.5:

```
frame + decode + parse, no dispatch               181 ms  2.76 M lines/s
A. sync listener array                            195 ms  2.57 M lines/s
B. EventEmitter emit(command) + emit('message')   231 ms  2.16 M lines/s
C. push queue -> for await (one consumer)         248 ms  2.02 M lines/s
D. chained async generators                       269 ms  1.86 M lines/s
--- behavior
EventEmitter, first listener throws:           ["read loop stopped: bug in a handler"]
listener array with try/catch per listener:    ["reported","PING","reported","PING"]
for await: does a timer run between lines?    ["1","2","3","timer"]
for await + slow handler: PING waits:          ["PRIVMSG@51ms","PING@51ms"]
waiter registered before send:                 got 366
waiter registered after await send():          missed (TimeoutError)
```

What this shows:

- Speed does not decide. Even the slowest design handles about 2 million
  lines a second; a big history batch is a few thousand lines.
- EventEmitter (B): a throw in one listener leaves `emit` and stops the
  read loop unless every `emit` is wrapped. Event names are strings, so a
  typo is not a type error, and events exist only for commands the library
  knows. That is how W3 happened.
- AsyncIterable for dispatch (C, D): it has one consumer, so a second
  listener needs a fan-out. Any `await` in the handler holds back every
  later line, even PING (`PING@51ms`). It keeps order no better than a
  sync loop: no timer runs between lines either way.
- A waiter registered after an `await` can miss its reply. Registering
  before sending cannot. This is the one ordering rule the app must follow.

### 4.5 Where this meets batches-send.md

batches-send.md 4.1 recommends holding a batch tree until its root ends,
with limits that release it. The stream here is the lower layer: each
`closed` batch already holds its whole tree in arrival order
(`Batch.messages`, nested `BATCH` lines included). The history code, the
multiline join and labeled replies can take the `closed` batch; everything
else handles lines as they come. The difference is only for batch types
nobody claims (netsplit, netjoin, znc.in/playback): here they arrive at once,
there they arrive at the root's end. Streaming needs no idle timer and no
line cap to release lines, because nothing waits. Both notes agree that no
line may be dropped. To decide together (section 5).

## 5. Open questions

1. Hold or stream for unclaimed batch types (section 4.5)? Streaming is
   simpler; holding gives a netsplit summary for free. Both are fine for
   loss; pick one with the batches work.
2. Should the manager get every line synchronously, or should honk coalesce
   UI updates like halloy's 50 ms batching (`stream.rs:1008-1014`)? This is
   a render question, not a protocol one. The listener should stay sync
   either way.
3. How much of the typed view to build. A start: the commands the manager
   handles today (about 33 library events). Everything else stays a raw
   `Message` shown in *status, as The Lounge does
   (`clients/thelounge/server/plugins/irc-events/unhandled.ts:9-37`).
4. Should a fallback-decoded line be marked in the UI (the `fallback` flag)?
   modern-appendix.md:1660 says the user can tell when a message is decoded
   wrong, so probably not.
5. Per-param decoding (UTF-8 tags on a Latin-1 line). **THEORETICAL**; not
   worth it now.
6. ZNC's server-time format: UNVERIFIED. The prototype accepts 0 to 9
   fraction digits, so it does not matter unless ZNC sends an offset
   instead of `Z`.
7. Not checked: Dart `LineSplitter` behavior on a lone `\r`; weechat's
   protocol dispatch; girc's batch handling.
