# The boundary between the protocol layer and honk's app code

Date: 2026-11-28. Code: `vendor/experiments/boundary/`. Bun 1.4.5, Apple Silicon.

The question: the protocol core stays synchronous (PING/PONG, registration,
CASEMAPPING, own nick, batch tracking, request matching). How should its events
reach the app code that `src/irc/manager.ts` holds today: servers, buffers,
user lists, unread counts, mentions and the Log?

## Recommendation

Use a pure reducer, called synchronously by the core, once per event. The
events are a typed union that the core builds, and each event carries the state
it needs (`ctx.me`, `ctx.casemap`, `ctx.inHistory`). Effects (Log rows,
notifications, history requests) come back as data. A small runner performs
them: the Log write goes to a writer that keeps one write in flight and puts
everything that arrives meanwhile into the next write. The UI gets the
immutable state through `useSyncExternalStore`, one notification per tick.

In short: C, driven like A, with the event type of B. E (a queue drained
synchronously after each socket read) measured the same as C. It is a fine way
to run C, but it adds nothing that I could measure.

Do not put an `await` between the core and the state (B and D). The
strongest evidence, all real runs:

- With a Log write of 50 to 200 ms, B and D showed a live mention **126 s**
  late after a burst of 1000 lines. Their queue held 1007 events. A, C and E
  showed it at once (0 ms), and their Log needed 2 writes instead of 1002.
- B and D give React **one render per event**: 1000 renders for 1000 lines
  that came in 20 socket reads. A, C and E: 20 renders. That is real React
  (OpenTUI test renderer), not a count of calls.
- On the live ergo lab, B reading the live nick (`conn.core.nick`) missed 3
  of 4 mentions that arrived just before our NICK. Every variant that read
  `ev.ctx.me` got all 4.
- A handler that throws leaves mutable state half done (A, B, D: unread 3,
  lines 2). The reducer drops the whole event (C, E: unread 2, lines 2).

What the reducer costs: CPU. In a channel with 5000 users, 1000 JOIN/PART
lines took 192 ms in C (at most 12.3 ms in one socket read), and 6 ms in A.
That is a copy of the user record per event. It is cheap enough, and it can be
made cheaper (see "Costs of the reducer").

## What was built

The same mini manager five times, on one shared core:

| File | What it is |
|---|---|
| `core.ts` | The sync protocol core: registration, CAP, PING, 005 CASEMAPPING, own nick, batches, `historyBefore()` with label matching and a timeout, reconnect, a TCP dialer and a scripted fake server. Uses `read-path/parse.ts`. |
| `shared.ts` | The state shape, texts, the mention rule, routing, the in-memory Log with a slow `write()`, and `LogWriter`. |
| `mutable.ts` | Mutable state for A, B, D, with a snapshot per microtask like `manager.ts:814`. |
| `a-listeners.ts` | A: `conn.on("join", fn)` and `conn.onMessage(fn)`, sync. |
| `b-queue.ts` | B: `for await (const ev of conn.events)` with an exhaustive switch. |
| `c-reducer.ts` | C: `update(state, ev) -> { state, effects }` and a `Store` that runs effects. |
| `d-actor.ts` | D: `ConnActor` with `outbox` (events) and `post()` (commands). The app never calls the connection. |
| `e-drain.ts` | E (extra): B's queue drained synchronously after each socket read, into C's reducer. |
| `record.ts`, `raw.ts` | Record new traces from the lab with two clients talking. |
| `traces/*.txt` | The new traces: `ergo.txt`, `solanum.txt`, `soju.txt`. |
| `*.test.ts(x)`, `slow.ts`, `cpu.ts`, `live.ts` | The comparisons below. |

Every mini manager covers: connection states (connecting, registered,
waiting, stopped); JOIN, PART, QUIT, NICK and KICK on a user list with
CASEMAPPING-aware names; PRIVMSG and NOTICE into channel, DM and status
buffers with unread counts and mentions; a closed chathistory batch into the
Log and the buffer without touching live state; own nick changes; a
CHATHISTORY BEFORE request with a timeout; a reconnect that resets user lists;
a handler that throws.

Run it:

```
cd vendor/experiments/boundary
bun test                      # 56 tests: replay, behavior, testability, React
bun run slow.ts B live 1000   # one slow-consumer run (B and D take about 2 minutes)
bun run cpu.ts
bun run live.ts ergo          # needs the lab; also: bun run live.ts soju
bun run record.ts ergo        # records traces/ergo.txt again (also solanum, soju)
```

## The comparison

| | A listeners | B queue | C reducer | D actor | E drain + reducer |
|---|---|---|---|---|---|
| Same final state on 9 traces | yes | yes | yes | yes | yes |
| PONG | in the core, same read | same | same | same | same |
| Mention shown after a 1000-line live burst, Log 50-200 ms | 0 ms | 126 026 ms | 0 ms | 126 023 ms | 0 ms |
| Most events waiting at the boundary | 0 | 1007 | 0 | 1008 | 50 (one read, drained in the same task) |
| Log writes for that burst | 2 | 1002 | 2 | 1002 | 2 |
| React renders, 1000 lines in 20 reads | 20 | 1000 | 20 | 1000 | 20 |
| Live trap, mention with the live nick | right | wrong if it reads live state (3 of 4 missed) | right | right | right |
| A handler throws on one line | state half done (unread 3, 2 lines) | same; without try/catch the loop dies | event dropped, state consistent | half done | consistent |
| History request: lines in state when it resolves | yes | **no** (0 of 2) | yes | yes | yes |
| Request reply seen by the app, slow Log | 22 ms | 21 ms (lines at 126 134 ms) | 22 ms | 126 130 ms | 21 ms |
| CPU, 1000 JOIN/PART, 5000 users | 6 ms | 230 ms | 192 ms | 233 ms | 196 ms |
| KICK unit test (lines) | 8 | 9, async | 12, pure, checks effects | 9, async | 8 |
| Code lines (no blank, no comment) | 225 | 278 | 226 | 87 + B's switch | 93 + C's update |
| Places that change state | 12 (11 listeners + loadOlder) | 2 (switch + loadOlder, outside the queue) | 1 (`Store.dispatch`) | 1 (the loop) | 1 (`drain`) |
| Missing event type is a compile error | no | yes | yes | yes | yes |

B with a Log writer instead of `await` (`B-writer` below) fixes the lag, but
keeps one render per event and the request ordering problem.

## 1. Replay: same traces, same state

`replay.test.ts` plays each trace into each variant through the fake server,
one socket read per macrotask, with a fixed clock for lines without
server-time. It compares `canonical(state)` and the Log rows.

The traces:

| Trace | Why |
|---|---|
| `traces/ergo.txt` (new) | Two clients: mentions before and after our NICK, bob's NICK, a DM and its echo, we kick bob, bob kicks us, PART, QUIT. Then CHATHISTORY LATEST with `draft/event-playback`, which sends real JOIN, NICK, KICK, MODE, PART and QUIT lines inside the history batch. |
| `traces/solanum.txt` (new) | Solanum, CASEMAPPING=rfc1459: nicks `bk[m..]` and `bk{b..}`, channel joined as `#BKC..`, a mention written `BK{M..}`, NICK changes that only change case and brackets, a KICK given as `bk{b..}` that the server sends as `BK[B..]`. |
| `traces/soju.txt` (new) | soju: join, disconnect, bob talks and changes nick, reconnect. soju replays the JOIN with no tags and a NAMES list that already has bob's new nick. Then CHATHISTORY LATEST brings what we missed. |
| `11-chathistory-ergo` | A multiline batch nested inside chathistory. |
| `11-chathistory-soju` | soju's `FAIL CHATHISTORY INVALID_PARAMS`. |
| `18-soju-soju` (conn b) | soju replays about 30 JOINs at once. |
| `s16-nick-overrule-insp-a` | The server changes our nick before 001. |
| `10-netsplit-insp-a` | A burst of QUITs. |
| `13-16-session-ergo` | Many numerics, TOPIC, AWAY. |

Result: `bun test replay.test.ts`: 12 pass (9 traces with all 5 variants
equal, plus 3 checks that the shared result is the right one). Some of the
checks, on `traces/ergo.txt`:

```
mentions in the channel: ["hey bkmed0rg, are you there?", "hey bkmed0rg2, nice nick"]
  (not "bkmed0rg2 would be a fine nick" before the rename, not "hey bkmed0rg" after)
"You joined" lines: 2 (the live ones; the history batch has 2 more self JOINs)
user list at the end: [bkmed0rg2]  (history JOINs added no one)
DM buffer: bkbobd0rg2, lines ["private hello", "private reply"], 1 mention
```

On `traces/soju.txt`: after the reconnect, `connId` is 2, the two missed lines
come in as history lines and add no unread count.

## 2. Slow consumer

`slow.ts`: each Log write takes 50, 100, 150, 200, 50, ... ms. The fake server
sends a burst in reads of 50 lines, a PING every 100 ms on a schedule, a
mention after the burst, and answers one CHATHISTORY BEFORE (5 lines, labeled)
after 20 ms. The app sends that request while the burst is handled, with a
2000 ms timeout. PONG delay counts from the PING's scheduled time.

Burst of 1000 lines inside one chathistory batch:

```
variant           PONG max  queue max  mention  req resolved  req lines shown  all done  Log writes  order
A listeners         1.0 ms          0     0 ms         21 ms            21 ms    157 ms           2  yes
B queue             1.4 ms         50   152 ms         22 ms           306 ms    313 ms           3  yes
C reducer           6.4 ms          0     0 ms         23 ms            23 ms    170 ms           2  yes
D actor             2.3 ms         50   154 ms        309 ms           309 ms    315 ms           3  yes
E drain+reducer     1.2 ms         50     0 ms         22 ms            21 ms    156 ms           2  yes
B queue (writer)    1.3 ms         50     0 ms         21 ms            22 ms    158 ms           2  yes
```

Burst of 1000 live lines (a busy channel, or `znc.in/playback`, which is
handled live):

```
variant           PONG max  queue max   mention  req resolved  req lines shown   all done  Log writes  order
A listeners         1.0 ms          0      0 ms         22 ms            22 ms     151 ms           2  yes
B queue            22.7 ms       1007 126026 ms         21 ms        126134 ms  126137 ms        1002  yes
C reducer           1.2 ms          0      0 ms         22 ms            22 ms     151 ms           2  yes
D actor            19.2 ms       1008 126023 ms     126130 ms        126130 ms  126134 ms        1002  yes
E drain+reducer     1.9 ms         50      0 ms         21 ms            21 ms     153 ms           2  yes
B queue (writer)    2.6 ms         50      0 ms         21 ms            22 ms     153 ms           2  yes
```

What this shows:

- **PONG is never late.** The core writes PONG in the same read as the PING,
  before any app code. The 23 ms and 19 ms maximums of B and D are timer
  jitter over 1262 PINGs in 126 s, with six of these runs on the machine at
  once. Compare senpai, where PONG is sent from `HandleMessage`
  (`senpai/irc/session.go:1603-1609`), which runs on the app loop
  (`senpai/app.go:1528-1529`). There a slow app delays PONG. halloy answers
  PING in its stream task (`halloy/data/src/stream.rs:484-494`), like this core.
- **No reply was missed**, because the core matches the label and resolves the
  request in the read where the batch closes. But in B and D the app sees the
  lines 126 s later. A timeout kept by the consumer would have fired (derived
  from the numbers, not run as code).
- **B resolves the request before its lines are in the state** (21 ms vs
  126 134 ms; the behavior test measures it: 0 of 2 lines). The promise comes
  from the core; the batch waits in the queue. D does not have this problem:
  the reply is an event behind the batch. But then the reply waits too.
- **The `await` is the problem, not the queue.** B with a Log writer shows the
  mention at 0 ms. The writer keeps wire order (checked: Log rows in order in
  every run) and needs 2 writes, not 1002.
- Order was kept everywhere.

## 3. Stale state trap

A NICK line arrives while earlier PRIVMSGs are still waiting.
`behavior.test.ts` sends one read with five lines, and the Log takes 50 ms:

```
:alice!u@h PRIVMSG #c :hey goose              mention (my nick is goose)
:alice!u@h PRIVMSG #c :goose2 is a nice nick  not a mention yet
:goose!u@h NICK goose2
:alice!u@h PRIVMSG #c :hey goose              not a mention any more
:alice!u@h PRIVMSG #c :hey goose2             mention
```

A, B, C, D and E: mentions `["hey goose", "hey goose2"]`. B when it reads
`conn.core.nick` instead of `ev.ctx.me`: `["goose2 is a nice nick", "hey goose2"]`,
one wrong and one missed. This happens even with no Log delay: the core
handles the whole read before the first `for await` step runs.

Live on the ergo lab (`bun run live.ts ergo`): four clients each sent
`ping bklm5kl (n)` at the same moment, and we sent `NICK bklm5kl2` 30 ms
later. Real output:

```
A listeners      mentions=["hey bklm5kl, are you there?","ping bklm5kl (3)","ping bklm5kl (2)","ping bklm5kl (4)","ping bklm5kl (1)","hey bklm5kl2, nice nick"]
B queue          (the same)
C, D, E          (the same)
B (live nick)    mentions=["hey bklm5kl, are you there?","ping bklm5kl (3)","hey bklm5kl2, nice nick"]
```

The core had a trap of its own, found with `traces/ergo.txt`: ergo's
event-playback sends our old `NICK` inside the history batch. The first core
changed its own nick on it. Fixed: the core ignores its own NICK when
`inHistory`. So the "history must not touch live state" rule holds in the core
too, not only in the manager.

A and C are safe without care because they run before the next line. B and D
are safe only while every handler reads `ctx` and never live state. Nothing
in the type system enforces that.

## 4. Testability

The smallest test for "a KICK of me removes the buffer's user list and shows
an Event", from `testability.test.ts`. All five pass. The core takes lines
without a socket, so no variant needs a mock:

```ts
const LINES = [":s 001 goose :hi", ":goose!u@h JOIN #c", ":s 353 goose = #c :goose alice", ":op!u@h KICK #c goose :bye"];

test("A: listeners", () => {                                     // 8 lines, sync
  const core = new Core({ nick: "goose", dial: none });
  const m = new ManagerA(new ListenerConn(core));
  for (const l of LINES) core.receive(l);
  const c = m.getSnapshot().buffers["#c"]!;
  expect(c.users).toEqual({});
  expect(c.lines.at(-1)!.text).toBe(KICKED);
});

test("B: queue", async () => {                                   // 9 lines, async
  const core = new Core({ nick: "goose", dial: none });
  const m = new ManagerB(new QueueConn(core));
  for (const l of LINES) core.receive(l);
  await m.settle();
  ...same two expects
});

test("C: reducer, pure, effects as data", () => {               // 12 lines, sync
  const evs: ProtocolEvent[] = [];
  const core = new Core({ nick: "goose", dial: none });
  core.subscribe((e) => evs.push(e));
  for (const l of LINES) core.receive(l);
  const before = evs.slice(0, -1).reduce((s, e) => update(s, e).state, initialState());
  const { state, effects } = update(before, evs.at(-1)!);
  expect(state.buffers["#c"]!.users).toEqual({});
  expect(state.buffers["#c"]!.lines.at(-1)!.text).toBe(KICKED);
  expect(before.buffers["#c"]!.users).toEqual({ goose: "goose", alice: "alice" }); // not changed
  expect(effects).toEqual([{ type: "log", rows: [expect.objectContaining({ kind: "kick", from: "op" })] }]);
});
```

D is B's test with `ManagerD(new ConnActor(core))` (9 lines, async). E is A's
test with `core.receiveChunk(LINES)` (8 lines, sync).

The sizes are close, because the sync core makes every variant easy to drive.
The difference is what a test can see. Only C can test one step alone, check
that the old state did not change, and check the Log write and the
notification as data, with no Log object. In A, B and D the Log write is a
call that the test would have to spy on. B and D tests must `await settle()`.

## 5. Readability

Code lines without blanks and comments: `a-listeners.ts` 165 + `mutable.ts` 60;
`b-queue.ts` 218 + 60; `c-reducer.ts` 226 (its immutable helpers included);
`d-actor.ts` 87 plus B's switch; `e-drain.ts` 93 plus C's `update`. The
shared core is 422 lines and `shared.ts` 198.

"What happens on JOIN" is one `case` in B and C. In A it is one `conn.on`,
but any module can add another `on("join")`, so you have to search. B and C end
their switch with `const never: never = ev`, so a new event type is a compile
error. A has no such check: a new event type just has no listener.

The JOIN handling, as real code:

```ts
// A: a-listeners.ts:48
conn.on("join", (ev) => {
  if (!live(ev)) return;
  const b = st.ensure(ev.channel, "channel");
  if (ev.self) {
    b.joined = true;
    b.users.clear();
    b.lines.push(eventLine(text.selfJoin(ev.channel), ev.ctx.time));
  } else {
    b.lines.push(eventLine(text.join(ev.nick), ev.ctx.time));
  }
  b.users.set(fold(ev.ctx.casemap, ev.nick), ev.nick);
  this.writer.write([logRow(b.name, ev)!]);
  st.changed();
});
```

```ts
// B: b-queue.ts:138, inside apply(); the history check is once at the top (b-queue.ts:123)
case "join": {
  const b = st.ensure(ev.channel, "channel", ev.ctx.casemap);
  if (ev.self) {
    b.joined = true;
    b.users.clear();
    b.lines.push(eventLine(text.selfJoin(ev.channel), ev.ctx.time));
  } else {
    b.lines.push(eventLine(text.join(ev.nick), ev.ctx.time));
  }
  b.users.set(fold(ev.ctx.casemap, ev.nick), ev.nick);
  return write([logRow(b.name, ev)!]);   // awaited by the loop
}
```

```ts
// C: c-reducer.ts:64, inside update(); the history check is once at the top (c-reducer.ts:43)
case "join": {
  let b = ensureBuf(s, ev.channel, "channel");
  b = ev.self
    ? addLine({ ...b, joined: true, users: {} }, eventLine(text.selfJoin(ev.channel), ev.ctx.time))
    : addLine(b, eventLine(text.join(ev.nick), ev.ctx.time));
  b = withUser(b, fold(ev.ctx.casemap, ev.nick), ev.nick);
  return { state: putBuf(s, b), effects: [log([logRow(b.name, ev)])] };
}
```

```ts
// D: d-actor.ts:34. A JOIN goes out as a command; the JOIN that comes back
// runs B's case "join" in the actor's outbox loop.
app:    actor.post({ type: "join", channel: "#c" });
actor:  case "join": this.core.send(`JOIN ${c.channel}`); break;
```

```ts
// E: e-drain.ts:52. No JOIN code of its own: C's update() over one read.
private drain(): void {
  const evs = this.conn.drain();
  let s = this.state;
  const effects: Effect[] = [];
  for (const ev of evs) {
    try { const r = update(s, ev); s = r.state; effects.push(...r.effects); }
    catch (err) { this.bugs.push(err); }
  }
  this.writer.write(effects.flatMap((e) => (e.type === "log" ? e.rows : [])));
  ...
}
```

## 6. Feeding React

honk today: `useSyncExternalStore(manager.subscribe, manager.getSnapshot)`
(`src/App.tsx:79`). `emit()` coalesces all changes of one tick into one
notification with `queueMicrotask` (`src/irc/manager.ts:811-837`), and
`flush()` copies the servers.

`react.test.tsx` renders a component with `useSyncExternalStore` in OpenTUI's
test renderer and counts real renders. 1000 live lines and then a 1000-line
history batch, 50 lines per read:

```
A listeners        React renders: live burst 20, history burst 1; store notifications 21
B queue            React renders: live burst 1000, history burst 1002; store notifications 2002
C reducer          React renders: live burst 20, history burst 1; store notifications 21
D actor            React renders: live burst 1000, history burst 1002; store notifications 2002
E drain+reducer    React renders: live burst 20, history burst 1; store notifications 21
```

- A, C, E: one render per socket read. History lines change no state until
  the batch closes, so the history burst is one render.
- B and D: `for await` gives one microtask turn per event, so the microtask
  coalescing of `changed()` sees one event at a time. Each event is a render,
  even a history line that changed nothing (the mutable state cannot cheaply
  tell). halloy avoids this by collecting messages for 50 ms in the stream
  task before the update (`halloy/data/src/stream.rs:1014`, `515-517`, `528-531`).
  senpai handles events for up to 200 ms and then draws once
  (`senpai/app.go:303-331`).
- Snapshot cost: A, B and D must copy their mutable state for React; C and E
  hand over the state as it is. With a reader that calls `getSnapshot()` on
  each notification (`cpu.ts`, a buffer of 12 000 lines), 1000 PRIVMSG lines
  took: A 8 ms (40 snapshots), B 234 ms and D 229 ms (2000 snapshots),
  C 23 ms, E 22 ms (40 snapshots).

## 7. Live, on the lab

`live.ts` puts all five variants (and B with the live nick) on one real
connection, so they get the same input. A second client (bob) and, on ergo,
four more clients talk. The Log takes 50 to 200 ms per write. The lab was not
restarted or changed. On soju I parted every channel I joined, including three
that failed runs had left.

ergo (`127.0.0.1:16667`):

```
live run on ergo: channel #bklm5kl, 98 lines, 0 PONGs (max 0.00 ms after the read), connections 1
states: 1:connecting 1:registered 1:stopped
A listeners   same state as A: true  users=["bklm5kl2"]  unread=8  request done after 4 ms: "loaded 0 older lines"   queue max 0
B queue       same state as A: true  ...                           request done after 4 ms                          queue max 42
C reducer     same state as A: true  ...                           request done after 4 ms                          queue max 0
D actor       same state as A: true  ...                           request done after 606 ms                        queue max 42
E drain       same state as A: true  ...                           request done after 4 ms                          queue max 42
```

soju (`127.0.0.1:16672`, goose/labpass, `USER goose/ergo`), with a reconnect
(we close our socket, bob talks and changes nick, the core reconnects):

```
live run on soju: channel #bkl7nq5, 73 lines, 0 PONGs (max 0.00 ms after the read), connections 2
states: 1:connecting 1:registered 1:waiting 2:connecting 2:registered 2:stopped
users right after the reconnect, per variant: ["bklbob7nq52","goose"] (all five the same)
A, B, C, D, E: same state as A: true; mentions ["hey goose","welcome back goose"]
request done after 12 ms (A, B, C, E) and 516 ms (D)
```

- All five ended with the same state on both servers.
- D's request takes 500 to 770 ms live, because its reply waits behind the
  slow Log writes in the outbox. In every other variant it takes 4 to 13 ms.
- "loaded 0 older lines" is right: the request asks for lines before the
  oldest one shown, and the channel was new.
- Neither server sent a PING during these short runs, so the PONG numbers
  above come from the fake server only.

## Costs of the reducer

The copies are the cost. From `cpu.ts` (no Log delay; 10 000 lines already in
the buffer and 5000 users):

```
A listeners        1000 PRIVMSG:    8 ms (max 0.1 ms per read)   1000 JOIN/PART:    6 ms (max 0.2 ms per read)
B queue            1000 PRIVMSG:  234 ms (max 0.7 ms per read)   1000 JOIN/PART:  230 ms (max 0.7 ms per read)
C reducer          1000 PRIVMSG:   23 ms (max 2.7 ms per read)   1000 JOIN/PART:  192 ms (max 12.3 ms per read)
D actor            1000 PRIVMSG:  229 ms (max 0.9 ms per read)   1000 JOIN/PART:  233 ms (max 0.9 ms per read)
E drain+reducer    1000 PRIVMSG:   22 ms (max 1.6 ms per read)   1000 JOIN/PART:  196 ms (max 11.9 ms per read)
```

C copies the whole user record of the channel on each JOIN and the whole
line array on each line. Both are cheap to fix if they matter: cap the lines
per buffer (honk shows a window and the Log keeps the rest), and keep the user
list as a sorted array that is replaced only when it changes, or let the
reducer change a copy once per read instead of once per event. None of these
were run.

## Other variants

- **E, B with a synchronous drain.** Built, see above. It measured the same as
  C. It makes the events of one read a list, which is easy to record. honk's
  `emit()` already gives one render per tick, so this is optional.
- **Signals.** Not built. They make each render smaller, but the measured cost
  is how often state changes reach the UI, which one notification per read
  already fixes. Signals do not help with ordering, stale state or a throw in
  the middle. They would add a library and a second state model next to
  React. Not run, so this is a judgment, not a result.

## How other clients do it

- **senpai** (Go): close to B. The read goroutine sends each raw message to a
  channel of 1024 (`senpai/irc/channel.go:20-46`, `senpai/app.go:39`,
  `483-494`). One app goroutine changes the protocol state and the app state
  for each message, in order (`senpai/app.go:1528-1529`, "Mutate IRC state").
  So its state is never stale: the protocol state changes on the app loop,
  not ahead of it. The cost is that PONG waits for the app loop
  (`senpai/irc/session.go:1603-1609`). When the channel is full, the send
  blocks (`senpai/app.go:366`), so the reader waits too.
- **halloy** (Rust, iced): close to C. The stream task answers PING
  (`halloy/data/src/stream.rs:484-494`), collects lines every 50 ms
  (`stream.rs:1014`, `515-517`) and sends them on an unbounded channel
  (`stream.rs:137`). The iced `update` (`halloy/src/main.rs:642`) handles the
  whole batch: `handle_messages_received` runs `client.receive` for each line
  and collects the returned events (`main.rs:2133-2163`). `Client::handle`
  takes `&mut self` and returns `Vec<Event>` (`halloy/data/src/client.rs:1519-1526`),
  so it mutates in place but gives effects back as data. On JOIN it compares
  `user.nickname()` with `self.nickname()` at handling time
  (`client.rs:2352-2366`), which is safe for the same reason as senpai.

Both keep the protocol state and the app state on the same thread, in order.
The stale-state trap of B exists only because our core runs ahead of an
async consumer. That is why the events must carry `ctx`, or the consumer must
not be async.

## What this means for the plan

`docs/research/protocol-layer.md` layer 3 ("a synchronous ordered stream to
listeners") holds. Three additions from these results:

1. The core should build the typed union and put `ctx` (own nick, casemap,
   `inHistory`, time, msgid) on each event. The app should not read live
   state of the connection.
2. The manager should be one pure `update(state, event)` plus a runner, called
   from one listener. Requests and Log writes become effects.
3. Never `await` in the path from the core to the state. Slow work (the Log)
   goes to a writer that batches.

## Not run, and limits

- The Log is in memory with `Bun.sleep` delays, not bun:sqlite.
- PONG under load was measured with the fake server only. No lab server sent
  a PING during the live runs.
- The live runs used ergo and soju. Solanum was recorded (`traces/solanum.txt`)
  and replayed, not run live with all variants.
- Multiline is not joined into one message; its parts are separate history
  lines.
- The core has no rate limit, no SASL, no TLS and no STS. The other agent's
  prototype in `vendor/experiments/protocol/` covers those; I did not touch it.
- "A consumer-side timeout would fire in B and D" is derived from the
  measured 126 s, not run as code.
- Two bugs of my own came up and were fixed: the core changed its own nick on
  a history NICK (see section 3), and the recorder set up a wait for 366 after
  `await register()`, so it missed the 366 that came in the same read as 001.
  That is the "waiter registered after await" problem from `read-path.md` 4.4,
  hit for real.
