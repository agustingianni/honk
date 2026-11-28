# Protocol layer prototype, validated on the lab

The design from read-path.md, session.md and batches-send.md (each section 4),
built as one piece and run against the six lab servers: ergo, InspIRCd (insp-a,
and insp-b over the link), UnrealIRCd, Solanum, soju and ZNC. Code:
`vendor/experiments/protocol/`. Transcripts: `vendor/experiments/protocol/live/results/`.
Runs were made on 2026-11-28 with Bun 1.4.5.

Run it:

```
cd vendor/experiments/protocol
bun test test/                                 # 170 unit tests
../../../node_modules/.bin/tsc -p tsconfig.json  # strict, noUncheckedIndexedAccess
bun live/run.ts                                # scenarios a..k, z, zj on all servers
bun live/run.ts f,i ergo,znc                   # some scenarios on some servers
RATES=sweep bun live/run.ts f                  # f with other pacing variants
bun live/bans.ts                               # h: K-line a victim in a container
bun live/queue.ts                              # the event queue experiments (q, q4)
```

## Summary

- The design works as one piece. Every scenario passes on every server
  where it applies (matrix below).
- Real servers changed one decision a lot: **pacing**. A token bucket alone is
  not safe, and SAFERATE does not mean "send freely". The prototype adds a
  **window**: at most 4096 bytes and 10 lines that the server has not
  confirmed yet, confirmed by a marker `PING`.
- Smaller changes from real servers: ban detection (ergo's text, and 465
  after 001), CHANLIMIT and UnrealIRCd's one-405-per-line, Solanum's 906,
  and four ZNC rules (history batch type, second 001, replayed JOINs,
  reused batch refs).
- The typed `ProtocolEvent` union with `ctx` is exposed by a synchronous
  `subscribe()`, as the boundary bake-off chose. On the async adapter, the
  core still answered PING at once and matched replies, however far behind
  the consumer was.

## 1. Module layout

One file per layer. Only `session.ts` knows about all the others; nothing
knows about honk's UI.

| File | Lines | What it does |
|---|---|---|
| `clock.ts` | 49 | `Clock` with `after(ms, fn, signal)`; `fakeClock()` for tests |
| `framer.ts` | 87 | `LineFramer` (bytes -> lines), `decodeLine` (UTF-8, else windows-1252) |
| `message.ts` | 147 | `Message`, `parseMessage`, `formatMessage`, `parseSource`, `parseServerTime`, tag escaping |
| `stream.ts` | 202 | `Stream`: ordered delivery, batch tree, limits; `batchOf`, `historyOf`, `linesOf` |
| `view.ts` | 110 | typed view `Known` (discriminated union), `describe` with an exhaustive switch |
| `isupport.ts` | 151 | `Isupport` (005, `-TOKEN`, `\xHH`), `Caps` (LS/NEW/DEL values) |
| `sasl.ts` | 31 | `Mechanism`, `plain`, `external`, `authenticateLines` (400-byte chunks) |
| `registration.ts` | 264 | the pure registration machine |
| `splitter.ts` | 102 | `textBudget`, `splitText`, `splitAction`, `packJoin` |
| `sendQueue.ts` | 155 | lanes, token bucket, window with marker PINGs |
| `requests.ts` | 135 | `request()` matching by label or by `match` |
| `history.ts` | 90 | `fetchHistory`, `clampLimit`, multiline joining |
| `channels.ts` | 110 | our channels and keys, for rejoin; replayed-JOIN marks |
| `sts.ts` | 58 | STS store (memory or JSON file, written at once) |
| `transport.ts` | 83 | TCP/TLS `Link` with `for await` chunks, closed by an AbortSignal |
| `events.ts` | 94 | `ProtocolEvent`, `Snapshot`, `EventQueue` (the async adapter) |
| `session.ts` | 612 | the supervisor: attempts, timers, backoff, STS, rejoin, `subscribe()` and `events()` |
| `index.ts` | 18 | re-exports |
| `testing.ts` | 86 | `fakeServer()` transport for tests |
| `test/*.test.ts` | 1005 | 9 files, 170 tests |
| `live/*.ts` | 1004 | lib, scenarios, runner, ban victim, queue experiments |

(Counts from `wc -l` at the end of the run.)

## 2. Public interfaces

The read path, as decided (`framer.ts`, `message.ts`):

```ts
export class LineFramer {
  constructor(maxBytes?: number);           // 64 KiB
  push(chunk: Uint8Array): Generator<FramerEvent>;
}
export type FramerEvent =
  | { readonly kind: "line"; readonly bytes: Uint8Array }
  | { readonly kind: "too-long"; readonly bytes: number };
export function decodeLine(bytes: Uint8Array): { readonly text: string; readonly encoding: "utf-8" | "windows-1252" };

export interface Message {
  readonly tags: ReadonlyMap<string, string>;
  readonly source: string | undefined;
  readonly command: string;               // uppercase; numerics stay strings
  readonly params: readonly string[];     // never trimmed
}
export function parseMessage(line: string): Message | undefined;
export function formatMessage(command: string, params?: readonly string[], tags?: Tags): string; // throws on CR/LF/NUL
export function parseServerTime(v: string | undefined): number | undefined;
```

The stream (`stream.ts`). A line is delivered at once; a closed batch is one
more delivery with the whole tree:

```ts
export interface Line {
  readonly kind: "line";
  readonly msg: Message;
  readonly batch: Batch | undefined;      // innermost open batch; .parent for the chain
  readonly time: number;
  readonly timeFromServer: boolean;
  readonly encoding: Encoding;
}
export interface BatchClosed { readonly kind: "batch"; readonly batch: Batch }
export type Incoming = Line | BatchClosed;

export interface Batch {
  readonly ref: string; readonly type: string; readonly params: readonly string[];
  readonly tags: ReadonlyMap<string, string>; readonly parent: Batch | undefined;
  readonly items: readonly (Line | Batch)[];
  readonly closed: boolean;
  readonly incomplete: boolean;           // closed by a limit or a disconnect
}
export const HISTORY_TYPES: readonly string[] = ["chathistory", "znc.in/playback"];
export function historyOf(i: Incoming): Batch | undefined;
```

Registration, pure (`registration.ts`):

```ts
export class Registration {
  constructor(cfg: RegConfig);
  start(): RegOut[];                       // CAP LS 302, PASS, NICK, USER
  handle(m: Message): RegOut[];
  readonly done: boolean;
}
export type RegOut =
  | { kind: "send"; line: string }
  | { kind: "nick-retry"; tried: string; next: string; numeric: string }
  | { kind: "sts-upgrade"; port: number }
  | { kind: "sts-policy"; duration: number }
  | { kind: "registered"; nick: string; enabled: ReadonlySet<string>; offered: ReadonlyMap<string, string>; account: string | undefined }
  | { kind: "fatal"; reason: Fatal };
export type Fatal =
  | { code: "sasl-unavailable" } | { code: "sasl-mech-unavailable"; offered: readonly string[] }
  | { code: "sasl-failed"; numeric: string; text: string }
  | { code: "nick-refused"; numeric: string; nick: string; text: string }
  | { code: "password-refused"; text: string } | { code: "banned"; text: string }
  | { code: "tls-failed"; text: string };
```

The session (`session.ts`), the one object the app holds:

```ts
export class Session implements Disposable {
  constructor(o: SessionOptions);
  readonly state: SessionState;            // idle | connecting | registering | registered | waiting | stopped
  readonly nick: string;
  readonly self: SelfPrefix;               // nick!user@host as others see it
  readonly caps: Caps;
  readonly isupport: Isupport;
  readonly isBouncer: boolean;             // soju or ZNC: never rejoin
  connect(): void;                         // a manual connect resets the backoff
  stop(why?: string): void;
  send(command: string, params?: readonly string[], o?: { tags?: Tags; lane?: Lane }): boolean;
  say(target: string, text: string, o?: { action?: boolean; notice?: boolean }): string[];
  join(channels: readonly ChannelJoin[]): string[];
  request(command: string, params: readonly string[], o?: RequestOptions): Promise<Reply>;
  subscribe(fn: (ev: ProtocolEvent) => void): () => void;            // the app boundary (section 7)
  events(o?: { signal?: AbortSignal }): EventStream<ProtocolEvent>;  // async adapter over subscribe()
  onMessage(fn: (i: Incoming) => void): () => void;                  // sync listeners (internal use, tests)
  onState(fn: (s: SessionState) => void): () => void;
  waitFor(pred: (i: Incoming) => boolean, o?: { timeoutMs?: number; signal?: AbortSignal }): Promise<Incoming>;
  [Symbol.dispose](): void;
}
```

Requests (`requests.ts`):

```ts
export type Reply =
  | { kind: "ack"; msg: Message } | { kind: "line"; line: Line } | { kind: "batch"; batch: Batch };
export interface RequestOptions {
  match?: (r: Reply) => boolean;           // used when the request can not be labeled
  timeoutMs?: number; signal?: AbortSignal; lane?: Lane;
}
// Rejects with ReplyError (FAIL, 421, 461), RequestTimeoutError, the signal's reason, or DisconnectedError.
```

Pacing (`sendQueue.ts`):

```ts
export const DEFAULT_RATE: Rate = { burst: 5, perSecond: 1 };    // off with SAFERATE
export const DEFAULT_WINDOW: Window = { bytes: 4096, lines: 10 }; // never off by SAFERATE
```

## 3. Results matrix

PASS or FAIL as the scenario defines it; N/A says why in the detail. Details
for each cell are in `live/results/matrix.json` and in the transcript named
there (`<scenario>-<server>.txt`).

| Scenario | ergo | insp-a | unreal | solanum | soju | znc |
|---|---|---|---|---|---|---|
| a. register plain + TLS, caps, ISUPPORT | PASS | PASS | PASS | PASS | PASS | PASS |
| b. SASL PLAIN UTF-8 / no sasl -> stopped | PASS | PASS | PASS | PASS | PASS | PASS |
| c. forced NAK, per-cap retry | PASS | PASS | PASS | PASS | PASS | PASS |
| d. JOIN 45 channels of 12 chars | PASS | PASS | PASS | PASS | PASS | PASS |
| e. 1500 B split, /me, Latin-1 | PASS | PASS | PASS | PASS | PASS | PASS |
| f. paste 50 lines | PASS | PASS | PASS | PASS | PASS | PASS |
| g. CHATHISTORY via request() | PASS | N/A | PASS | N/A | PASS | N/A |
| h. K-line -> stopped, no retry | PASS | PASS | PASS | PASS | N/A | N/A |
| h. 432 at login -> stopped | PASS | PASS | PASS | PASS | N/A | N/A |
| i. docker pause -> dead -> reconnect, rejoin | PASS | PASS | PASS | PASS | PASS | PASS |
| j. soju replay, BOUNCER_NETID | N/A | N/A | N/A | N/A | PASS | N/A |
| k. throwing listener | PASS | PASS | PASS | PASS | PASS | PASS |
| z. ZNC playback batch as history | N/A | N/A | N/A | N/A | N/A | PASS |
| zj. ZNC second 001 (jump) | N/A | N/A | N/A | N/A | N/A | PASS |
| q. async adapter: PONG and request() while behind | PASS | - | not shown (no backlog) | - | PASS | PASS |
| q4. history burst, slow consumer | PASS | - | - | - | - | - |

Notes on the cells:

- d on UnrealIRCd and Solanum: CHANLIMIT is 10 and 15, so PASS means "joined
  up to CHANLIMIT, every name whole, the rest refused with 405" (4.3).
- e: the Latin-1 part runs on InspIRCd (receiver on insp-b, over the link),
  UnrealIRCd and Solanum. ergo refuses the line (`INVALID_UTF8`), and soju and
  ZNC sit in front of ergo (4.6).
- f on ZNC: 143.8 s, because ZNC sends upstream at 2 s a line (Z9). f on soju
  passed on a run of its own (25.9 s); in the full run it failed with 0/50
  because d had just filled soju's upstream queue (4.5).
- h (K-line) needs a server's own ban; soju and ZNC are bouncers.
- q on UnrealIRCd: its fake lag let too few feeder lines through to build a
  backlog, so the case was not shown (PONG 0.0 to 0.6 ms anyway). InspIRCd
  and Solanum were not part of the queue experiment.

## 4. Decisions that real servers changed

### 4.1 Pacing: a window of unconfirmed bytes, and SAFERATE turns off only the bucket

Decision 7 said: a token bucket (burst 5, then 1 line/s), off when ISUPPORT has
SAFERATE. Scenario f pastes 50 lines of about 400 bytes. With the bucket
alone (`RATES=sweep`, file `f-*.txt`):

```
f insp-a   bucket 5+1/s only [SAFERATE: bucket off]: 1/50 in 0.1 s, KILLED: Closing link: (Adi2uk@172.18.0.1) [RecvQ exceeded]
f unreal   bucket 5+1/s only: 7/50 in 23.5 s, KILLED: Closing Link: Ahoba1c[172.18.0.1] (Excess Flood)
```

- InspIRCd sends SAFERATE whenever the connect class has fake lag on
  (`servers/inspircd/modules/core/info/core_info.cpp:262`). It lags the
  client, but its recvq (10K in the lab) still overflows. So SAFERATE does
  not mean "no pacing needed".
- UnrealIRCd's fake lag grows with the line size. It handled one 400-byte
  PRIVMSG every 5 s, so at 1 line/s its 8000-byte recvq filled up:

```
+  33.971 B <- ... PRIVMSG (line 08)
+  38.960 B <- ... PRIVMSG (line 09)          5 s apart
```

What all servers share is a recvq that must not overflow while the server
lags the client. The client can not know the server's speed, but it can
measure it: a server answers PING only after the lines before it. So
`SendQueue` keeps a **window**: at most 4096 bytes and 10 lines sent and not
yet confirmed. When the window is full, it sends `PING :honk-w<n>` and waits
for that PONG. 4096 is below UnrealIRCd's recvq (8000) and InspIRCd's (10K);
10 lines is below Solanum's limit of 20 queued lines. The bucket stays as
etiquette, and SAFERATE turns off only the bucket.

UnrealIRCd with the window (`f-unreal.txt`): 10 lines, the marker, and the
next lines only after the PONG:

```
+   1.223 A -> PRIVMSG #ecf234 :paste line 00 ...
...
+  44.023 A <- ... :irc.unreal.lab PONG irc.unreal.lab ...
+  44.024 A -> PRIVMSG #ecf234 :paste line 10 ...
```

All variants, 50 lines of about 400 bytes:

| Server | default (bucket + window) | bucket only | window only | bucket 10+4/s + window |
|---|---|---|---|---|
| ergo (SAFERATE) | 25.7 s | 23.1 s | 25.7 s | 25.7 s |
| InspIRCd (SAFERATE) | 45.7 s | KILLED at once | 45.4 s | 45.9 s |
| UnrealIRCd | 241.7 s | KILLED after 7 | 240.8 s | 241.3 s |
| Solanum | 45.1 s | 45.0 s | 23.8 s | 24.2 s |
| soju (SAFERATE) | 25.7 s | 23.2 s | 25.7 s | 25.7 s |
| ZNC | 143.8 s (ZNC paces upstream, 2 s a line) | not run | not run | not run |

The earlier run with the bucket alone (before the window) also showed:
Solanum survives 5+1/s and 5+2/s, and is killed at 10+4/s ("Excess Flood",
21 of 50). So the answer to "what rate is safe on all five": **no fixed line
rate is safe on all of them for long lines.** For 400-byte lines UnrealIRCd
takes 1 line per 5 s, which no reasonable fixed rate matches. The window
is safe on all six and costs ergo 2.6 s on 50 lines (the markers count
toward ergo's fake lag). The default 5+1/s is safe on Solanum.

The window also answers batches-send.md's "one delivery PING per queue
drain": the marker after a drain says the server has every line. Behind
ZNC the PONG comes from ZNC itself (`:irc.znc.in PONG`), so it proves only
that ZNC has the lines; ZNC paces its upstream itself (2 s a line, Z9) and
never kills the client.

### 4.2 Ban detection

- ergo's K-line text is `ERROR :You have been banned from this server (lab kline test)`.
  The pattern in session.md (`you are banned`) misses it. The prototype uses
  `/\b[kgzd]-?lined\b|\bbanned\b|account is disabled/i`.
- InspIRCd, UnrealIRCd and Solanum send **465 to a client that is already
  registered**, then ERROR. Solanum's ERROR then says only
  `Closing Link: 172.18.0.8 (Connection closed)` (lab claim 15). So 465 is
  fatal after 001 too, not only at login. Victim transcripts (`h-*-victim.txt`):

```
+   1.253 v <- :irc.solanum.lab 465 victim5496 :You are banned from this server- Temporary K-line 5 min. - lab kline test (2026/11/28 13.47)
+   1.083 v <- ERROR :You have been banned from this server (lab kline test)
+   2.078 v <- :irc.a.lab 465 victim4714 :You're banned! Email lab@localhost with the ERROR line below for help.
```

All four: `stopped`, fatal `banned`, 0 reconnects in the next 15 s.

### 4.3 JOIN: CHANLIMIT, and one 405 per line on UnrealIRCd

Packing 45 channels of 12 characters gives 2 lines (498 + 95 bytes). Every
name came back whole on every server. But CHANLIMIT is 10 on UnrealIRCd and
15 on Solanum, so 45 can not all be joined there. Solanum sends one 405 per
channel over the limit (30). UnrealIRCd sends **one 405 per JOIN line and
drops the rest of that line**:

```
+   0.026 j <- :irc.unreal.lab 405 jgpi8c #dgpiv010xxx :You have joined too many channels
+   0.026 j <- :irc.unreal.lab 405 jgpi8c #dgpiv038xxx :You have joined too many channels
```

So a client can not expect one answer per channel. A later version of
`join()` should not send more than CHANLIMIT channels, and should report the
ones it held back. The prototype does not do that yet.

### 4.4 SASL on Solanum

Solanum offers `sasl` (no value) with no services behind it. `AUTHENTICATE PLAIN` gets:

```
+   0.081 sasl <- :irc.solanum.lab 906 sasljtmu4 :SASL authentication aborted
```

906 is fatal (`sasl-failed`), as decided, so there is no reconnect loop. The
user should see "the server offers SASL but its services are down". 906 was
in the fatal list only as "we never abort, so the server did"; now there is a
real case.

### 4.5 Bouncers

- soju and ZNC accept any nick: `NICK john.smith` registers. 432 at login can
  not happen through them (h432 N/A).
- soju sends upstream at most 10 lines at once, then 1 every 2 s
  (`servers/soju/server.go:38-39`). ZNC does the same at 2 s a line (Z9). All
  scenarios through one bouncer share that one upstream queue: 45 JOINs and
  their PARTs held up the next scenario's JOIN for minutes (`e-znc.txt` in
  the first run). This is not a client bug, but honk should not show
  "joining..." as an error for 90 s behind a bouncer.
- ZNC sends no BOUNCER_NETID, so the client must detect ZNC by its caps. My
  first rule, "any offered `znc.in/*` cap", was wrong: **ergo offers
  `znc.in/playback` and `znc.in/self-message` too**. Scenario i on ergo then
  took ergo for a bouncer and did not rejoin:

```
+   0.028 v ** bouncer: no rejoin, it replays our channels       (on ergo!)
i ergo FAIL detected after 89.0 s; ...; client JOIN lines after reconnect: []; JOIN echo: no
```

  `isBouncer` is now: the cap `soju.im/bouncer-networks`, or `BOUNCER_NETID`,
  or `znc.in/batch` or `znc.in/server-time-iso` (old caps only ZNC offers).
  With that rule, i on ergo passes (rejoined with the key).
- **znc.in/playback is history** (coordinator's change 1). `HISTORY_TYPES` is
  `chathistory` and `znc.in/playback`; the channel tracker and the manager skip
  lines inside either, and take the closed batch. Scenario z:

```
connect 1: playback batch ref fffdcbd2... with 5 lines, closed by server: true; events: 1 batch-end, 2 lines marked history, 0 not marked
connect 2: playback batch ref fffdcbd2... with 6 lines, closed by server: true; events: 1 batch-end, 3 lines marked history, 0 not marked
refs equal: true, ref is md5("#zhbrum0"): true
```

- **Batch refs are reused** (change 3): the tracker already forgets a ref when
  its batch closes, so the second batch with the same ref opens normally.
  A unit test covers it.
- **A second 001 on the same link** (change 2). `PRIVMSG *status :jump`
  (`zj-znc.txt`): ZNC sends one `CAP DEL` per cap, then one `CAP NEW` per cap,
  then 001-005 and MOTD again, then JOINs. The session now treats a 001 after
  registration as "the upstream reconnected": it clears ISUPPORT, sets the
  state to `registered` again (so the app gets `registered` and `ready`
  events again), and REQs the wanted caps after each CAP NEW:

```
zj znc PASS second 001: yes; ISUPPORT empty right after it: true; refilled by the end of MOTD: true;
  CAP REQ after CAP NEW: ["CAP REQ :account-notify","CAP REQ :account-tag","CAP REQ :away-notify","CAP REQ :extended-join"];
  caps the same as before: true; JOIN #zjcfkw0 came back: true, marked replayed: true; client sent JOIN: 0
```

  The JOIN for a channel we are already in is marked as replayed
  (`Session.isReplayedJoin(line)`, and `replayed: true` on the event), so the
  manager does not open a second buffer or clear the member list twice.
- ZNC fakes the echo, even for a line that ergo refused with 417 (Z6, Z10).
  Without labeled-response (ZNC has none), an echo is not proof of delivery.
  The window's marker PONG is no proof either behind ZNC (4.1). The only
  real proof behind ZNC is the line coming back from history later. Leave
  "delivered" marks off behind ZNC.

### 4.6 Smaller findings

- ergo refuses a non-UTF-8 line: `FAIL PRIVMSG INVALID_UTF8 :Message rejected for containing invalid UTF-8`.
  So the windows-1252 fallback can only be seen through InspIRCd, UnrealIRCd
  and Solanum. There, `caf\xe9 \x80 na\xefve` arrived as `café € naïve`.
- All six servers keep a trailing space in the last param. That made the
  splitter choice below safe.
- UnrealIRCd wraps a labeled CHATHISTORY reply in a `labeled-response`
  batch, like soju; ergo does not. `historyBatch()` looks inside either way.
- With `draft/event-playback`, ergo's history has JOIN lines, so "LATEST 20"
  gave 12 messages for 10 PRIVMSGs and 1 multiline message.
- ergo takes about 4.5 s per 100-line multiline batch (fake lag per batch).
- soju sends a 366 for every replayed channel, so "wait for 366" must name
  the channel. My first scenarios did not, and passed for the wrong reason
  until soju showed it.

## 5. What felt unnatural, and what I changed

1. **The connect timeout destroyed live sockets.** My first version aborted
   a "connect" controller after the connect succeeded. But the transport
   keeps the signal it gets for the socket's whole life, so the abort closed
   the new socket. Lesson: the signal passed to `open()` owns the socket.
   The connect timeout now aborts a separate controller, and a third one
   cancels the timer.
2. **State must be updated before listeners run, and the attempt must end
   after.** For a 005, the listeners should see the new ISUPPORT. For a 465
   or ERROR, they should still get the line before the attempt ends. So
   `onLine` does protocol state first, then delivers, then ends the attempt.
   A plain "everything is a listener" design got this order wrong.
3. **The first 001 is not a second 001.** When I added the ZNC rule, the
   first 001 also reached the post-registration code. One flag
   (`welcomed`, taken before the line is handled) fixed it.
4. **The window couples two layers.** `SendQueue` makes the marker PING and
   the session routes its PONG back (`ack`). It is 5 lines in the session,
   but it is the one place where the send path depends on the read path.
5. **"One marker per drain" sent a marker per line** at first, because each
   `push()` drains at once. The end-of-drain marker now waits for a
   microtask, so a paste of 50 lines in one tick gets markers only when the
   window is full or the burst is over.
6. **The splitter keeps the space** at the end of a part, instead of dropping
   it. Then `parts.join("") === text`, which scenario e checks byte for byte,
   and which `draft/multiline-concat` will need. All six servers keep the
   space (4.6).
7. **`Incoming` as a union of line and batch** reads well. The one odd thing:
   `BATCH -ref` is a plain line (it has no batch tag), and the batch-end comes
   right after it.
8. **Alternatives tried:**
   - A reducer `(state, msg) -> [state, outs]` for registration. It needed
     copies of Sets on every step and read worse than a class with
     `handle()`. I kept the class.
   - Ending a batch only at the root (hold) versus streaming. I kept
     streaming as decided; nobody needed the hold.
   - `using` fits the attempt's link (`using _link = link` in `run()`) and
     `Session implements Disposable` fits tests (`using _ = session`).
     Elsewhere AbortSignal was the more natural tool.
9. **Live test pitfalls, not design:** soju and ZNC keep channels between
   test runs. Their shared upstream queue made later runs slow until soju was
   reset (`docker compose rm -sf soju`, README). The scenarios now PART what
   they join through a bouncer, in lines of 15 channels: my first cleanup
   PART of 45 channels was itself over 512 bytes, because `formatMessage` does
   not check line length. `formatMessage` could warn about a line over 512
   bytes; it does not yet.

## 6. Still THEORETICAL, left out

- SCRAM-SHA-256, SASLprep, and AUTHENTICATE chunk reassembly from the server.
- Netsplit and netjoin batches: InspIRCd sends plain QUIT and JOIN (lab claim 10).
- A batch depth limit; the real depth is 3.
- Per-param decoding (UTF-8 tags on a Latin-1 line).
- Proxies, STARTTLS, WebSocket, WEBIRC.
- A cap on CHANLIMIT in `join()` (4.3): real, but not built.
- Formatting codes carried over to the next split part.
- ergo's throttle text that should jump the backoff to the maximum (lab S22 not run).
- `znc.in/playback` with the playback module (`PLAY`): the prototype does not
  request the cap, so ZNC sends the buffer by itself on connect.

## 7. Event queue at the app boundary

The boundary bake-off (`vendor/notes/boundary.md`) chose a pure reducer
`update(state, ev) -> {state, effects}`, called synchronously once per event.
So the prototype exposes the typed events through a **synchronous
subscription**, and keeps the async queue only as a thin adapter over it.

The synchronous core is unchanged: PING/PONG, registration, batch tracking,
request and label matching, the channel list and the send window all run on
the line before any event is made.

```ts
export type ProtocolEvent =
  | (Base & { kind: "message"; line: Line; view: Known | undefined;
              history: boolean;    // inside chathistory or znc.in/playback
              replayed: boolean })  // our JOIN for a channel we are already in
  | (Base & { kind: "batch-end"; batch: Batch })   // the whole tree
  | (Base & { kind: "state"; state: SessionState })
  | (Base & { kind: "registered"; nick: string; caps: ReadonlySet<string> })
  | (Base & { kind: "ready"; isupport: ReadonlyMap<string, string> }); // end of MOTD, a copy

interface Base { readonly seq: number; readonly ctx: Snapshot }
export interface Snapshot {
  readonly nick: string; readonly casemapping: string; readonly network: string | undefined;
  readonly isBouncer: boolean; readonly fold: (s: string) => string;
}

session.subscribe(fn: (ev: ProtocolEvent) => void): () => void   // the boundary: sync, once per event
session.events({ signal }): EventStream<ProtocolEvent>           // adapter: a queue fed by subscribe()
```

- `ctx` is a frozen snapshot taken when the event is made: the state after
  that line was handled (for our own NICK, `ctx.nick` is already the new
  nick). The same object is reused while nothing changes.
- The time and msgid that boundary.md puts in ctx are on `ev.line`
  (`line.time`, `line.msg.tags.get("msgid")`); `history` is the flag it
  calls `inHistory`.
- `events()` is 15 lines: `subscribe((ev) => q.push(ev))`, ended by the
  signal or by dispose. The queue never blocks and never drops.

### The async adapter on the real core: PONG and request replies

`bun live/queue.ts` keeps the async adapter on purpose, to show that the core
does not depend on the consumer. Five raw feeders (ten on UnrealIRCd) flood a
channel; the consumer awaits 50 to 200 ms per event, so it falls further
behind. Transcripts `q-<server>.txt`.

| | ergo | ZNC | soju | UnrealIRCd |
|---|---|---|---|---|
| (1) server PING while behind | PING at 90 s, 187 events behind: PONG 4.2 ms later | `PING :ZNC` at 2 s, 47 behind: PONG 0.5 ms later | soju never PINGs clients (lab S19). With 106 events behind, our own 20 s liveness PING went out and the link was not judged dead | not shown: its fake lag let too few feeder lines through, so the queue was empty at each of its 3 PINGs (PONG 0.0 to 0.6 ms) |
| (2) request() while behind | labeled WHOIS, 186 behind: resolved in 6 ms | no labeled-response: matched by 318, 50 behind: 48 ms | labeled WHOIS, 106 behind: 8 ms | 9 ms (no backlog) |
| order kept | 961 events | 105 | 512 | 82 |
| worst consumer lag | 26.4 s (210 events) | 8.8 s (67) | 16.5 s (130) | 6.2 s (51) |

On ergo the consumer reached the PING event 25.9 s after the PONG had gone out:

```
+  90.033 A <- @time=2026-11-28T14:07:45.250Z PING Agm5y1
+  90.037 A -> PONG Agm5y1
```

A burst with a slow consumer (`q4-ergo.txt`; 10 multiline messages of 100
lines, then `CHATHISTORY LATEST 1000`, consumer 5 ms per event): the reply
resolved in 22 ms while 1034 events were queued, and the queue drained in
5.9 s. The heap grew 1.7 MB in one run. No bound is needed: a bound that
blocks would block PONG, one that drops loses lines, and the request limit
already bounds a history reply.

These results show only that the core is independent of the consumer. They
do not make the async queue the right boundary: a consumer that lags 26 s is
the problem boundary.md measured (a mention 126 s late), and the sync
subscription has no lag at all. The unit tests (`test/events.test.ts`) check
both: with `subscribe()` the PONG is already written when the PING event
arrives, and our NICK event has the new `ctx.nick`; with `events()` a
request resolves while more than 15 events are queued, and an event from
before the NICK change keeps the old `ctx.nick`.
