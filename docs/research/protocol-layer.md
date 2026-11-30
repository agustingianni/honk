# A protocol layer of honk's own

Status: research and prototype done, ready for review. Date: 2026-11-28.

This document plans the module that replaces irc-client-ts. It builds on
[irc-specs.md](irc-specs.md), which found the problems. This one decides the
design. Every rule below comes from one of three kinds of evidence:

- the code of another client or server, cited as `client/file:line`
  (sources in `vendor/`, which git ignores),
- a spec section,
- a transcript from a real server in the local lab (`dev/lab/results/`).

The detailed notes behind this document are in `protocol-notes/`:
`read-path.md`, `session.md`, `batches-send.md`, `live-results.md` and
`prototype.md`.

## Contents

- [Decision](#decision)
- [How the research was done](#how-the-research-was-done)
- [The layers](#the-layers)
- [What real servers taught us](#what-real-servers-taught-us)
- [Left out on purpose](#left-out-on-purpose)
- [Issues this fixes or unblocks](#issues-this-fixes-or-unblocks)
- [How to switch](#how-to-switch)
- [Open questions](#open-questions)
- [Prototype results](#prototype-results)

## Decision

honk gets its own protocol module in `src/irc/protocol/`. It is not a
separate package. It replaces irc-client-ts and
`patches/irc-client-ts@0.23.1.patch`.

The reason: 17 open issues come from the library, and 7 more wait on it. The
problems are in its core: the reader, the writer, the command table, batches
and login. honk already has its own parser (`src/irc/ircLine.ts`), its own
line splitter, and a raw-line hook (`onRawLine`) that runs before the library.
honk uses only about 33 library events and 10 methods.

## How the research was done

1. **Clients read:** halloy, senpai, gamja, goguma, irc-go, girc,
   irc-framework, thelounge, weechat, irssi, hexchat.
2. **Specs read:** modern-irc, the IRCv3 specs, irc-defs, RFC 1459, 2810 to
   2813, 4616, 5802, 6066, 7194 and 7677.
3. **Servers read:** ergo, soju and InspIRCd.
4. **Lab run:** ergo 2.19.1, InspIRCd 4.12.1 (two linked servers),
   UnrealIRCd 6.2.8, Solanum (what Libera.Chat runs) and soju in front of
   ergo, all in Docker on localhost. 18 planned claims, 6 extra claims and
   44 claims from the code reading were checked there. Start it with
   `cd dev/lab && ./make-certs.sh && docker compose up -d --build`.
5. **Experiments:** small bun prototypes for each layer, then one prototype of
   the whole module, run against every lab server.

The ircdocs parser test vectors (`vendor/specs/parser-tests/`) give a quick
score for a parser. Real output:

```text
prototype: 35/35 msg-split
honk ircLine.parseLine: 30/35 msg-split
gamja: 30/35 msg-split
irc-client-ts: 29/35 msg-split
```

## The layers

```text
socket chunks -> LineFramer -> decodeLine -> parseMessage -> Session -> listeners (manager.ts)
                                                      ^
manager.ts -> Sender (split, pack, queue) ------------+-> socket
```

Only the last step knows about honk. Each layer can be tested alone.

### 1. Transport

It opens TCP or TLS, and stops when its AbortSignal aborts.

- No TLS `servername` when the host is an IP address. Bun throws on an IP
  `servername`, and without one it still checks the IP in the certificate.
  This was checked live in both directions (`s26-bun-tls-ip-san-bun.txt`).
  This fixes #160.
- Optional `tlsCert` and `tlsKey` for SASL EXTERNAL (#157), and `tlsCa` or
  `tlsFingerprint` for a bouncer with its own certificate (#180).

### 2. Read path

```ts
for await (const chunk of socket) {
  for (const line of framer.push(chunk)) session.receive(decodeLine(line));
}
```

- **Framing on bytes:** split at `\n`, strip `\r`, skip empty lines, and drop
  a line over 64 KiB with one notice, as honk does now.
- **Decoding per line:** strict UTF-8 first, windows-1252 when that fails.
  `caf\xE9` becomes "café", and `\x80` becomes the euro sign.
  - The U+FFFD in #148 comes from honk's 4096-byte copy in
    `NodeSocketConn.read`, not from Bun. In the lab, the same 112 KB cut into
    4096-byte pieces put 10 cuts inside a character.
  - Decoding whole lines fixes this, and it fixes #184.
- **Parser:**
  - Tags go in a `ReadonlyMap`, with the spec's escapes, and a lone trailing
    `\` is dropped.
  - The command is uppercased. Numerics stay strings, with named constants.
  - The last parameter is never trimmed (#183).
  - An unknown command or numeric is a normal message, never `undefined`.
- **Server time:** a strict regex for `YYYY-MM-DDThh:mm:ss(.fff)Z`.
  `Date.parse` reads `2026-11-28T10:00:00` as local time and `2026-02-31` as
  March 3.

```ts
interface Message {
  readonly tags: ReadonlyMap<string, string>;
  readonly source: string | undefined;
  readonly command: string;           // "PRIVMSG", "470"
  readonly params: readonly string[]; // the last one is never trimmed
}
```

### 3. Dispatch: one ordered stream

Every line goes at once, in wire order, to every listener. There is no event
per command and no line is held back.

```ts
interface Incoming {
  readonly msg: Message;
  readonly batch: Batch | undefined;  // innermost open batch, with .parent
  readonly closed: Batch | undefined; // on "BATCH -ref": the whole tree
  readonly time: number;              // server-time, or the time it arrived
}
session.onMessage((m) => { ... });    // returns a function that unsubscribes
```

Why this shape, from the experiments (`vendor/experiments/read-path/dispatch.ts`):

```text
EventEmitter, first listener throws:         ["read loop stopped: bug in a handler"]
listener array with try/catch per listener:  ["reported","PING","reported","PING"]
for await + slow handler: PING waits:        ["PRIVMSG@51ms","PING@51ms"]
waiter registered after await send():        missed (TimeoutError)
```

- One listener with a bug can't stop the others or the read loop.
- Speed does not decide: every design handled about 2 M lines per second.
- `for await` is used only at the socket. In the dispatch, one slow handler
  would hold back PING.
- Each line that the read loop passes on has been delivered by the time the
  next line is read. So the manager can't see lines out of order, which is
  the problem behind #100.

Every loss of lines found in other clients came from holding lines back:
irc-client-ts (#149), irc-framework (`handler.js:45-50`) and irc-go
(`irc_callback.go:409`). So the stream never holds a line back. Code that
needs a whole batch waits for the closed batch:

- `chathistory` and `draft/multiline`: the history code reads the closed tree.
  ergo really nests multiline inside chathistory
  (`11-chathistory-ergo.txt`).
- A labeled reply goes to its request (see layer 6).
- Every other type, such as `netsplit`, `znc.in/playback` and types that don't
  exist yet: the manager handles the lines live, one by one. This fixes #149
  and #44.
- **Live state:** lines inside `chathistory` must not change live state. ergo's
  event-playback sends real JOIN and MODE lines there. The manager checks this
  once, at the top of its listener: `if (batchOf(m, "chathistory")) ...`, as
  goguma does (`client.dart:645-648`).
- **Limits (#167):** a batch idle for 60 s, a batch over 10000 lines, or more
  than 64 open batches is closed by honk, with `incomplete: true`. No server
  in the lab leaves a batch open. The limit is a cheap guard, not a feature.

A typed view covers the commands honk handles. An exhaustive `switch` makes a
forgotten case a compile error:

```ts
type Known =
  | { type: "privmsg" | "notice"; from: string; target: string; text: string }
  | { type: "join"; nick: string; channel: string; account: string | undefined }
  | ...;
function view(msg: Message): Known | undefined; // undefined: a plain Message
```

### 4. Registration: a pure state machine

Server lines go in, actions come out. It has no socket and no timer, so each
test is a scripted conversation with a server:

```text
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

| Step | Rule | Evidence |
|---|---|---|
| Start | Send `CAP LS 302`, `PASS`, `NICK` and `USER` at once. Answer PING at any time. | modern-irc; all clients |
| LS | Keep the value of each cap: `sasl=PLAIN,EXTERNAL` (#156). | soju sends one LS line of 589 bytes; ergo and Unreal send 2 lines |
| REQ | Ask only for caps on honk's list that LS offered. | ergo disconnects a client that asks for `ergo.chat/nope` |
| ACK | Track the names still waiting, not the lines. | ergo splits a long ACK into separate lines |
| NAK | Several names refused: ask for each one alone, once (#179). | All 5 servers refuse the whole REQ (`01-cap-nak-*.txt`) |
| SASL | PLAIN in UTF-8 (#159), 400-byte chunks, or EXTERNAL. | UTF-8 password: 903 on ergo; `btoa` throws |
| SASL done | 903 or 907, not 900. | soju sends 903, and 900 only after 001 |
| CAP END | Only after the SASL result. | ergo and soju accept it earlier; servers with separate services may not (irc-go `irc.go:1146-1152`) |
| SASL timeout | No answer to AUTHENTICATE within 20 s: end the attempt with "the services did not answer", and retry with backoff. | Atheme paused: Solanum closed the link after 38 s with "Connection timed out", and the user saw no reason |
| 906 | A 906 that honk did not cause with `AUTHENTICATE *` means the services are down: retry with backoff, not a stop. | Atheme stopped: Solanum still offered sasl, sent no CAP DEL, and answered 906 (`atheme-down.txt`) |
| Stop | No retry for: no `sasl` cap while a password is set (#151), mechanism not offered, 902, 904, 905, 907 and 908, 432 at login, the 4th 433 (#166), 464, 465 (also after 001), or an ERROR text matching `\bbanned\b` or `[kgzd]-lined` (#181). | ergo sends "You have been banned" as ERROR with no 465. Three servers send 465 to a client that is already registered, and Solanum's ERROR after it says only "Connection closed". Solanum offers sasl with no services and answers 906. |
| 433 | Retry with `_` up to 3 times. Read the nick from `params[1]` only with 3 or more params. A 432 for a retry nick (too long) makes the next tries keep the configured length: `goos_`, `goo__`. | InspIRCd: `433 old old :Nickname overruled.` |
| NickServ | Send identify after 001, never before (#152). Autojoin waits for 900, for at most 10 s. A wrong password gives only a NOTICE ("Invalid password for goose."), so the 10 s limit is what ends the wait. | 451 on 4 servers; soju drops it with no reply. Solanum + Atheme: 900 came 2.05 s after IDENTIFY; a `+r` JOIN sent with IDENTIFY got 477, and the same JOIN after 900 worked |

### 5. Session: the supervisor

The app sees one state at a time:

```ts
type SessionState =
  | { s: "idle" }
  | { s: "connecting"; attempt: number }
  | { s: "registering"; attempt: number }
  | { s: "registered"; nick: string }
  | { s: "waiting"; attempt: number; retryAt: number; why: string }
  | { s: "stopped"; why: string; fatal?: Fatal };
```

- One AbortController per attempt owns its socket, timers and listeners. A
  late line or close from an old socket can't reach the new attempt. This
  replaces the many `clients.get(id) === client` checks in `manager.ts`.
- **Timeouts:** 15 s to connect, then 60 s to register. honk uses 15 s for
  both today. The servers' own limits are longer: soju waits 30 s, ergo 60 s
  and InspIRCd 21 s in the lab.
- **Liveness:** send a PING after 60 s of silence, and treat no answer as a
  dead link. soju never pinged a quiet client in 6 minutes.
- **STS (#158):** upgrade a plain link to TLS, and keep each policy in a JSON
  file that is written at once. ergo, InspIRCd and Unreal advertise it. On a
  plain link to a public address that would carry a password (#153), only
  `CAP LS 302` goes out first, since it holds no secret, and honk stops unless
  the reply offers an sts port. CAP LS before NICK and USER is valid: the server
  holds registration until CAP END. Only a server's own answer stops honk: a
  whole CAP LS without an sts port, 421 or 451 (no CAP), or two attempts in a
  row whose link stayed open 30 s or more and got lines but no CAP reply (one
  may be a busy server, slow to answer CAP). An ERROR line alone does not
  count, and neither does a link that drops sooner. IRCnet's ircd 2.11.3 (no CAP) is the
  last case: in the lab it sent only `020 * :Please wait...` to a lone CAP LS,
  then `ERROR :Closing Link: ... (Ping timeout)` after 91 s. It never sends 421
  to a client that has not registered (`common/parse.c`). Any other close,
  ERROR or silent link retries as on any link, with CAP LS alone each time. Not yet seen
  on a real server: 421 or 451 to a lone CAP LS.
- **ISUPPORT:** apply the tokens in order. `-TOKEN` deletes a token, which
  matters because soju sends 005 again when the network behind it connects.
  Unescape `\xHH` as bytes and then decode UTF-8. InspIRCd sends
  `NETWORK=Insp\x20Lab` (#188).
- **Rejoin:** rejoin with keys after a reconnect (#165), packed into lines
  like any JOIN. Not through soju: soju replays the JOINs itself, and it
  even kept a `+k` key and rejoined by itself in the lab.

### 6. Sending and requests

**Lanes.** There are three lanes, in this order:

1. Immediate: PONG, and every line before 001. These skip the rate limit.
2. User: what the user typed.
3. Background: history fills, MARKREAD and WHO.

**Pacing (#163): a token bucket and a window.** No fixed line rate was safe on
all servers. UnrealIRCd disconnected the prototype for "Excess Flood" even at a
burst of 5 and then 1 line per second. InspIRCd sends `SAFERATE` while its fake
lag is on, but its receive queue still overflowed. So there are two limits:

1. **A token bucket:** a burst of 5, then 1 line per second. It is off when
   ISUPPORT has `SAFERATE`.
2. **A window, always on:** at most 4096 bytes and 10 lines that the server
   has not confirmed yet. After a window of lines, honk sends a marker PING.
   A server answers PING only after it has handled the lines before it, so
   the PONG confirms them. This is how TCP limits what is in flight.

With both, a 50-line paste went through on all six servers. It took 25.9 s on
ergo and 45 s on InspIRCd and Solanum. UnrealIRCd needed 241 s for 50 long
lines, which is its own limit, and it never disconnected. The marker PONG is
also the delivery check for servers without labeled-response, so it replaces
the PING after each line that honk sends today.

Lab results with 50 fast lines and no pacing:

| Server | 50 lines at once |
|---|---|
| ergo | delayed, 2 per second after 5 |
| InspIRCd | delayed, about 1 per second; 30 long lines give `RecvQ exceeded` |
| UnrealIRCd | delayed, about 1 per second |
| Solanum | `ERROR :Closing Link: ... (Excess Flood)` after 11 lines |
| soju | queued by soju |

**Splitting (#162).**

- The byte budget is `512 - len(":nick!user@host PRIVMSG #chan :\r\n")`.
  honk learns its own `user@host` from its own JOIN echo, from 396 and from
  CHGHOST.
- Cut on graphemes with `Intl.Segmenter`, at the last space that fits. Tested
  on emoji, Thai, CJK and zalgo text.
- `/me` gets a budget 9 bytes smaller, and each part gets its own
  `\x01ACTION ...\x01`. senpai loses the wrapper after the first part.
- A line that is too long is refused by ergo (417), and cut by InspIRCd and
  Solanum. honk must never send one.

**JOIN packing (#164).** Lines of at most 510 bytes, and at most TARGMAX
channels when the server sends it. Keys stay lined up with their channels.
With one long line of 45 channels:

```text
ergo:     417 Input line too long, no channel joined
InspIRCd: 39 joined, the last one under a cut, wrong name, with no error
Solanum:  405 after 15 (its channel limit)
```

**Requests.**

```ts
type Reply = { kind: "ack" } | { kind: "line"; line: Message } | { kind: "batch"; batch: Batch };
request(command: string, params: string[], opts: {
  match: (r: Reply) => boolean; // used when there is no labeled-response
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<Reply>;
```

- With labeled-response, match only by label. A labeled FAIL rejects.
- Every request rejects on timeout, on abort and on disconnect. Today honk's
  history requests have no timeout.
- The waiter is registered before the line goes out.
- Never label a JOIN with several channels, a PART, or a PRIVMSG to several
  targets. soju drops those labels with no ACK (`18-soju-soju.txt`).
- Clamp the CHATHISTORY limit to ISUPPORT `CHATHISTORY` (#147). soju answers
  FAIL above 1000.
- Use `msgid=` references when `MSGREFTYPES` allows them. ergo does;
  soju has timestamps only.

**Echo and delivery.** With labeled-response, each PRIVMSG part carries a
label. The labeled echo, or the labeled error, says the server got it. That
replaces the text matching in `echo.ts` and the PING after each line. ergo,
InspIRCd and soju (single target) all return the label. The comment in
`echo.ts` that says soju doesn't is wrong.

### 7. The boundary with honk: a reducer, called synchronously

> **Not taken.** The synchronous events with `ctx` were built. The reducer
> and its copy-on-write state were not: honk keeps its state in place and
> splits `manager.ts` into modules instead. ADR 0005 says why.

Five styles were built for the same small manager, on the same protocol core
(`vendor/experiments/boundary/`, notes in `protocol-notes/boundary.md`):

- **A. Listeners:** `conn.onMessage(fn)`, synchronous.
- **B. Event queue:** `for await (const ev of conn.events)` with a `switch`.
- **C. Reducer:** `update(state, ev) -> { state, effects }`, a pure function.
- **D. Actor:** a mailbox for events and a mailbox for commands.
- **E. Queue drained synchronously:** B's queue, emptied after each socket
  read into C's reducer.

All five gave the same final state on 9 real traces from the lab. With a Log
write of 50 to 200 ms, they differed:

| | A | B | C | D | E |
|---|---|---|---|---|---|
| Mention shown after a burst of 1000 lines | 0 ms | 126 s | 0 ms | 126 s | 0 ms |
| Most events waiting at the boundary | 0 | 1007 | 0 | 1008 | 50 |
| React renders for 1000 lines in 20 reads | 20 | 1000 | 20 | 1000 | 20 |
| A handler throws on one line | half-updated | half-updated | consistent | half-updated | consistent |
| Places that change state | 12 | 2 | 1 | 1 | 1 |

- **The cost is an `await` between the core and the state.** It is not the
  queue itself. B with a Log writer that batches, and that is not awaited,
  showed the mention at 0 ms.
- **Stale state is a real trap.** Four lab clients mentioned us, and we changed
  our nick 30 ms later. B, which read the live nick, missed 3 of the 4. Every
  style that read the nick from the event got all 4.
- **PONG was never late in any style,** because the core answers PING in the
  same socket read.

The design:

```ts
type Ctx = { me: string; casemap: Casemap; inHistory: boolean; time: number; msgid?: string };
type ProtocolEvent =
  | { type: "message"; ctx: Ctx; msg: Message; batch: Batch | undefined }
  | { type: "batch-end"; ctx: Ctx; batch: Batch }
  | { type: "state"; ctx: Ctx; state: SessionState }
  | ...;

type Effect =
  | { type: "send"; line: OutLine }
  | { type: "log"; rows: LogRow[] }
  | { type: "request-history"; target: string; before: string }
  | { type: "notify"; buffer: string; text: string };

function update(state: AppState, ev: ProtocolEvent): { state: AppState; effects: Effect[] };
```

- **The core calls `update` synchronously,** once per event.
- **Each event carries `ctx`,** so `update` never reads live state that
  could be newer than the event.
- **A small runner performs the effects.** The Log writer keeps one write in
  flight and batches the rest. History requests are effects too, so their
  results come back as events, together with their lines.
- **React reads the immutable state** through `useSyncExternalStore`, with
  one notification per socket read.
- **A throw in `update` leaves the state as it was before the event,** so a
  bug can't leave a buffer half-updated.
- **Cost:** see "What the state costs" below. The naive copy is too slow;
  copy-on-write per socket read is fast enough.

#### What the state costs

11 ways to store the state were measured with honk's real shapes on 5
workloads (`vendor/experiments/reducer-cost/`, notes in
`protocol-notes/reducer-cost.md`). honk today was measured too: its real
`IrcManager` and irc-client-ts, fed through a fake socket. Every variant ends
in the same state on every workload.

Slowest socket read, in ms (median of 6 runs):

| Variant | Netsplit: 2000 QUITs in one read | Churn: 50 JOIN/PART/QUIT/NICK per read, 5000 users | 1000 history lines into a full buffer | One chat line |
|---|---|---|---|---|
| honk today | 17070 | 247 | 94 | |
| Naive copy per event | 1216 | 26 | 0.3 | 0.03 |
| Copy only what changed, users in a Map | 230 | 8.3 | 0.4 | 0.02 |
| immutable.js, per event | 27 | 0.6 | 0.5 | 0.03 |
| Immer, once per read | 707 | 19 | 6.4 | 1.0 |
| **Copy-on-write per read ("tx-map")** | **6.0** | **2.8** | **0.3** | **0.03** |

- **honk today freezes for 17 s on a netsplit of 2000 users,** and spends
  247 ms per read on join and part churn in a big channel. From the code, the
  cause is irc-client-ts's nicklist plugin, which rebuilds and sorts the user
  list of every channel on each QUIT. honk's own `channelsWithNick` also scans
  every user of every channel on each QUIT and NICK. The switch to the new
  layer removes both.
- **Copy-on-write per read** is the only variant under 16 ms (one frame at 60
  fps) on every workload. With React and OpenTUI added, the netsplit takes 6
  to 12 ms, and everything else stays under 6 ms.
- The cost of copying is mostly garbage, not time. The netsplit with "copy
  only what changed" allocated 2.5 GB; copy-on-write allocated less than 8 MB.

The design:

- `update(state, ev, tx?)` is still called once per event. For each socket
  read the store passes a `tx`: the set of objects made in this read. The first
  write to an object in a read copies it, and later writes in the same read
  change that copy. So a snapshot that was published never changes.
- Called without `tx`, the same code is a plain pure function, so unit tests
  need no `tx`.
- If an event throws, the store restarts the read from the last snapshot and
  skips that event. So the "consistent after a throw" property holds.
- **Lines:** chunks of 256 lines, so a new line copies only the last chunk.
  History merges at the end of the buffer only, with a msgid index there.
- **User lists:** a `Map` keyed by the casemapped nick. The user list
  component sorts on screen, memoized on the Map: 1.4 ms for 5000 users.
- **React:** one notification per socket read, a `useSyncExternalStore`
  selector per component, and only the visible lines are rendered. Today all
  52 sidebar rows render on every line (59 components per line, against 1 to 2
  with selectors), and a history batch renders 4557 components in a 94 ms
  frame.
- **No library.** immutable.js is the second choice (it adds 17 KB gzipped).
  Immer is too slow at these sizes.

This keeps layer 3 as it is. The typed event union comes from the queue
design, and an internal queue (style E) is fine, as long as nothing awaits
before the state changes.

## What real servers taught us

These came from the lab, not from reading:

- Solanum disconnects a fast paste. Every other server only delays it.
- InspIRCd cuts an overlong JOIN and joins a wrong channel name, with no
  error.
- ergo disconnects a client that asks for a cap it forbids.
- InspIRCd 4.12.1 sends no TARGMAX, although its code reads like it would.
- PONG is delayed as much as PING by InspIRCd's fake lag, so a quick PONG
  from honk doesn't help there. honk still sends it first.
- A ban is not one shape: ergo sends only ERROR, InspIRCd sends 465 and then
  ERROR, and after a Z-line the socket just closes with no line at all.
- soju sends numerics to `*`, sends 903 before 900, removes `sasl` with
  CAP DEL while the network behind it is down, and never pings a quiet
  client.
- A tag value that ends in `\`: ergo drops the `\`, InspIRCd keeps it, and
  UnrealIRCd and Solanum remove the whole tag.

### Libera.Chat (2026-11-28)

Two short sessions on the real network (Solanum with Atheme services), with
your approval. Each had one connection and about 25 lines, all sent to the
server, to services, or to a new empty channel `##honk-probe-<random>`. There
was no flood test and no message to anyone else. The script is
`dev/lab/libera/probe-libera.ts`, and the transcripts are in
`dev/lab/libera/results/`. They are not committed, because they hold the client IP address.

| Check | Result on Libera |
|---|---|
| CAP LS | One line. `sasl=ECDSA-NIST256P-CHALLENGE,EXTERNAL,PLAIN,SCRAM-SHA-512`. No `sts`, no chathistory. |
| REQ with one bogus cap | `NAK :server-time bogus.example/nope`: the whole set, like the lab |
| `PRIVMSG NickServ` before 001 | `451 * :You have not registered` (#152) |
| `AUTHENTICATE FOO` | `908 ... ECDSA-NIST256P-CHALLENGE,EXTERNAL,PLAIN,SCRAM-SHA-512`, then `904` |
| SASL PLAIN for an account that doesn't exist | `904` |
| Labeled PRIVMSG | The echo has `label=m1`, with `msgid` and `time` |
| Labeled PING | `@label=p1 ... PONG lead.libera.chat :honk` |
| 600-byte PRIVMSG | Cut with no error; the relayed line is exactly 512 bytes with its prefix |
| 8 lines, 1 per second | All echoed at once, with no delay |
| ISUPPORT | `CASEMAPPING=rfc1459`, `STATUSMSG=@+`, `NICKLEN=16`, `TARGMAX=...PRIVMSG:4,NOTICE:4...`, no LINELEN, no JOIN in TARGMAX |

What this adds to the design:

- The byte budget formula is right on Libera: the relayed line was 512 bytes.
- Libera offers `tls`, which is the old STARTTLS cap, and `no-implicit-names`.
  honk must not ask for either. The list of wanted caps handles that.
- A SCRAM mechanism on Libera would be SCRAM-SHA-512, not SHA-256. That is one
  more reason to leave SCRAM for later.
- There is no CHATHISTORY on Libera, so History and the Log must keep working
  without it, as they do today.

### Solanum with Atheme services (the same setup as Libera)

Atheme (master at bf55352, 7.3.0-rc2) is linked to the lab's Solanum as
`services.lab`. Solanum then offers
`sasl=PLAIN,EXTERNAL,ECDSA-NIST256P-CHALLENGE,SCRAM-SHA-512`, the same four
mechanisms as Libera. Transcripts: `dev/lab/results/atheme-*.txt`.

| Check | Result |
|---|---|
| PLAIN, the UTF-8 password, EXTERNAL with a client certificate | All log in. The order is always `900 < 903 < 001`. |
| CAP END right after the payload, before 903 | 20 of 20 logged in: Solanum holds registration until SASL ends |
| CAP END before AUTHENTICATE | 001 at once, without login. AUTHENTICATE after 001 still logs in. |
| Wrong password | 904 each time. The third try gets 263 (rate limited). Never 902, 906 or a disconnect. |
| Unknown mechanism | 908 with the list, then 904, as on Libera |
| EXTERNAL without a certificate | 904 at once |
| SCRAM-SHA-512 | Logs in with the prototype's SCRAM code set to SHA-512, and the server signature checks out |
| Services stopped | Solanum still offers sasl, sends no CAP DEL, and answers 906 |
| Services hung | No answer. Solanum closes the link after 38 s. |
| NickServ IDENTIFY after 001 | 900 after 2.05 s; a `+r` JOIN before that gets 477 |

So a successful SASL login was checked without a Libera account. Two rules
changed (layer 4): a 906 that honk did not cause is retried, and the SASL
exchange has its own 20 s timeout. One rule was added: the NickServ method
waits for 900 before autojoin.

### ZNC 1.9.1

ZNC runs in the lab in front of ergo, with the third-party playback module
(jpnurmi/znc-playback). Transcripts are in `dev/lab/results/znc-*.txt`.

| Check | Result on ZNC |
|---|---|
| CAP LS | One line, no values. No sasl, labeled-response, message-tags or chghost. Log in with `PASS user/network:password`. |
| Buffer playback | A `znc.in/playback` batch per channel or nick, never `chathistory`. The ref is an md5 of the name, so the same ref comes back on every connect. |
| Time tags | Always `YYYY-MM-DDThh:mm:ss.sssZ` (1941 tags seen). Lines from `*status` and other ZNC modules have no time tag. |
| Without server-time | The time goes into the text: `[13:46:10] hello`, even inside an ACTION |
| Playback module | `PLAY #chan <from> [<to>]` takes Unix seconds. An ISO time is read as the number 2026, which returns every line. |
| Upstream reconnect | One CAP DEL per cap, then CAP NEW, then a second 001 to 005 and MOTD, then JOINs for channels the client is already in. Caps are not turned on again until the client sends CAP REQ. |
| Echo | ZNC makes the echo itself, with its own time and no msgid, even for a line the server refused with 417. TAGMSG and client tags are dropped. |
| PING | `PING :ZNC` every 30 s; no answer closes the link after about 183 s |
| Flood | ZNC queues lines to the server itself: 1 line per 2 s after a burst of 9. The client is never slowed. |
| Long lines | Passed through unchanged; ergo then answers 417. Over 4096 bytes, ZNC closes the link. |

What this changes in the design:

- **`znc.in/playback` is history.** It goes the same way as `chathistory`:
  the closed batch goes to the Log and the Replay rule, and its lines don't
  change live state or notify as new. The list of history batch types is
  `chathistory` and `znc.in/playback`.
- **A second 001 on the same connection** is normal behind ZNC. The session
  resets ISUPPORT, sends CAP REQ again for wanted caps after CAP NEW, and
  treats JOINs for channels already open as a replay, not as "You joined".
- **An echo is not proof that the server got the line** behind ZNC. Without
  labeled-response, honk keeps its PING check for delivery.
- **A batch ref is unique only while the batch is open.** The tracker forgets
  a ref when its batch closes, because ZNC uses the same ref again.

## Left out on purpose

These are theoretical, or rare enough that they must not shape the design:

- **SCRAM-SHA-256.** It works in a prototype (RFC 7677 test vector), but only
  ergo offers it, and over TLS it adds little. A small `Mechanism` type keeps
  room for it.
- **Netsplit and netjoin batches.** No lab server sends them, not even linked
  InspIRCd. Their lines are handled live like any unknown batch, so nothing is
  lost. #177 can wait.
- **Decoding per parameter** to keep UTF-8 tags on a Latin-1 line. Tags are
  ASCII in practice.
- **Servers without CAP**, proxies, extended-isupport.
- **Carrying colors across a split message.** Most clients don't.
- **A single grapheme bigger than a line** (zalgo). It is cut by code point.

## Issues this fixes or unblocks

| Layer | Fixes | Unblocks |
|---|---|---|
| Transport | #160 | #157, #180 |
| Read path | #148, #184, #183 | |
| Dispatch and batches | #149, #44, #167, #100 | #110, #177, #134, #170, #113 |
| Registration | #179, #156, #151, #152, #159, #166, #181 | #157 |
| Session | #188, #165 | #158, #153 |
| Sending | #162, #163, #164 | #178 |
| Requests | #147 | #150 |
| Parsers for honk | #172 (CTCP without a closing `\x01`) | |

#187 (the user list sorts capital letters first) moves to honk's own user
list, which will compare with CASEMAPPING.

The layer delivers every line, so #170 (unknown replies dropped) and #113
(REDACT) become possible, but honk still has to show them. Each needs its own
small change in the manager.

Two notes on History, from the switch-over map
(`docs/research/protocol-notes/switch-over-map.md`):

- #182 was fixed in honk by #195 with a `timestamp=` anchor that overlaps by
  1 ms, and by counting the Lines that come back twice. It does not use
  `msgid=`. The switch must keep that behavior.
- When the layer lowers a CHATHISTORY limit to the server's cap, the caller
  must count against the lowered limit. Otherwise /history says "no older
  messages" when there are more.

## How to switch

1. Write an ADR in `docs/adr/` that records this decision.
2. Move the prototype into `src/irc/protocol/`, layer by layer, with its tests.
   These are `refactor` and `test` commits, so they add no changelog lines.
3. One pull request moves `manager.ts` to the new module, and removes
   irc-client-ts and its patch. It must keep `draft/read-marker` (MARKREAD)
   working: the patch exists for it, and the prototype does not have it yet. The fixes that come with it get a
   `BEGIN_COMMIT_OVERRIDE` block, one line each.
4. Then one pull request per remaining issue, as AGENTS.md asks.

The lab stays useful after the switch. A `bun run lab` script could run the
live scenarios against all five servers before a release.

## Open questions

Each has a recommendation.

1. **432 at login:** stop, or shorten the nick to NICKLEN? Stop, and say which
   nick and why. ergo refuses a long nick with 432 instead of cutting it, so
   cutting would guess.
2. **SASL failure:** always stop, or a per-server option to go on without an
   account? Always stop. Going on would join channels as the wrong person.
3. **NickServ method:** should autojoin wait for the identify? Yes, until 900
   or for at most 10 s. On Solanum with Atheme, 900 came 2.05 s after
   IDENTIFY, and a `+r` channel refused an earlier JOIN with 477.
4. **`--no-tls` while an STS policy is stored:** refuse to connect, as the STS
   spec says, and name the policy file in the message.
5. **SASL with real services:** answered in the lab with Solanum and Atheme,
   the same setup as Libera. No Libera account is needed.

## Prototype results

The whole design was built as one prototype in `vendor/experiments/protocol/`.
It has 18 files and about 2600 lines, plus 170 `bun test` tests that run the
ircdocs vectors, scripted server conversations, the splitter, JOIN packing,
batch limits with a fake clock, and request timeouts. It typechecks with
honk's strict settings. Notes: `protocol-notes/prototype.md`.

The live scenarios ran on all six lab servers. Run them with
`bun live/run.ts [scenarios] [servers]`.

| Scenario | ergo | InspIRCd | Unreal | Solanum | soju | ZNC |
|---|---|---|---|---|---|---|
| a. Register on plain and TLS, read caps and ISUPPORT | PASS | PASS | PASS | PASS | PASS | PASS |
| b. SASL PLAIN with UTF-8; password but no sasl stops | PASS | PASS | PASS | PASS | PASS | PASS |
| c. Forced NAK, then the per-cap retry | PASS | PASS | PASS | PASS | PASS | PASS |
| d. JOIN of 45 channels | PASS | PASS | PASS | PASS | PASS | PASS |
| e. 1500-byte split, /me, Latin-1 | PASS | PASS | PASS | PASS | PASS | PASS |
| f. Paste of 50 lines | PASS | PASS | PASS | PASS | PASS | PASS |
| g. CHATHISTORY with `request()` | PASS | N/A | PASS | N/A | PASS | N/A |
| h. K-line and 432 at login stop | PASS | PASS | PASS | PASS | N/A | N/A |
| i. Dead link (`docker pause`), reconnect, rejoin with key | PASS | PASS | PASS | PASS | PASS | PASS |
| k. A listener that throws | PASS | PASS | PASS | PASS | PASS | PASS |
| ZNC: reconnect to the server behind it, playback as history | | | | | | PASS |

Notes on the matrix:

- **d:** UnrealIRCd allows 10 channels and Solanum 15, so PASS there means
  "joined up to the limit, every name whole".
- **e:** ergo refuses a Latin-1 line itself with `FAIL INVALID_UTF8`, so the
  decoding was seen on InspIRCd, UnrealIRCd and Solanum.
- **h:** soju and ZNC accept any nick and have no K-line, so h does not apply.
- **i:** every server found the dead link in 89 to 94 s, and honk was back 2 to
  4 s after the unpause, with the `+k` key. Behind soju and ZNC the client sent
  no JOIN, because the bouncer rejoins by itself.
- The queue at the app boundary was tested on the real core. A consumer that
  waited 50 to 200 ms per event fell 187 events behind on ergo, and PONG still
  went out within 4.2 ms. No `request()` reply was missed.

What real servers changed in the design:

1. **Pacing:** the bucket alone was not safe. The window was added (layer 6).
2. **Bans:** the ban pattern is now `\bbanned\b`, and 465 stops honk even after
   001 (layer 4).
3. **Solanum** offers sasl without services and answers 906. That is a stop,
   not a reconnect loop.
4. **Detecting ZNC:** ergo also offers `znc.in/playback` and
   `znc.in/self-message`. So "any `znc.in/` cap means ZNC" made ergo skip its
   rejoin. ZNC is now detected by `znc.in/batch` or `znc.in/server-time-iso`.
5. **The connect timeout:** the first version closed live sockets. The
   AbortSignal that opens a socket owns it for its whole life, so the connect
   timeout needs its own signal.

Still to build when this moves into honk:

- A CHANLIMIT check in `join()`, so honk says "you are in too many channels"
  before the server refuses.
- **The SASL rules from the Atheme tests:** retry an unexpected 906, a 20 s
  SASL timeout, and the NickServ wait for 900. Live scenario b also passed for
  the wrong reason on Solanum (a wrong password, not missing services), so it
  needs a fix too.
- **soju's replayed JOINs on a fresh start (#51).** The `replayed` flag covers
  only JOINs for channels that are already open, such as after ZNC's second
  001. A small example client (`vendor/experiments/protocol/examples/tiny-client.ts`)
  showed "You joined #honk" through soju. This needs the PING fence from #51.
- **The typed view for history lines.** `fetchHistory` returns
  `ACTION waves` as plain text. History lines need the same `view()` as live
  lines, CTCP included.
- **No `using` for a long-lived Session.** At the top level of a module it
  disposes the session as soon as the module body ends. It still fits tests
  and short scopes.

## Ported into honk

The prototype now lives in `src/irc/protocol/`, with its tests next to each
file, and is not used yet. `index.ts` is the surface the manager will use.
The live scenarios moved to `dev/lab/scenarios/`; their last results are in
`dev/lab/scenarios/README.md`.

Built while porting, each with tests:

- `draft/read-marker`: the cap is asked for, MARKREAD has a typed view
  (`{ type: "markread", target, time }`), and `session.markRead(target, time?)`
  sends `MARKREAD <target> timestamp=...`, or asks for the marker without a
  time.
- soju's and ZNC's replayed JOINs (#51): after 001 through a Bouncer the
  session sends `PING :honk-replay-<n>`. Every JOIN of ours before its PONG is
  `replayed: true`, and `ready` lists them in `restored`. In the lab, soju
  sent 001, 005, 422, then the JOINs, then the PONG.
- History messages get the same `view()` as live lines, CTCP included.
- `join()` holds back channels past CHANLIMIT and says why.
- SASL: a 906 retries with backoff; no SASL answer for 20 s ends the attempt
  and retries; the NickServ method identifies after 001 and holds `ready`
  until 900 or 10 s.
- For the switch-over: PING tokens that don't clash with `delivery.ts`
  (`honk-live-`, `honk-w`, `honk-replay-`), error codes on `waiting` and
  `stopped`, `too-long`, `nick-retry` and `sent` events, `reconnect(why)`,
  `sendRaw(line)`, `nickBefore` on message events, and folding with honk's
  own `nameKey`.
