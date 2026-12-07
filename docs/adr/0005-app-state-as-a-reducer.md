# The manager gets events synchronously, and keeps its state in place

The protocol layer gives each event to the manager synchronously, once per
event, in order, through `session.subscribe()`. There is no async queue
between them. Each event carries `ctx`, the state it needs as it was when
its line was handled (own nick, casemapping, whether it is **History**), so a
handler never reads newer state than its event.

The manager keeps its app state (Servers, **Buffers**, Lines, user lists,
unread counts) in place, and changes it directly. One `emit()` per tick turns
all the changes of one socket read into one new snapshot for React, which
reads it with `useSyncExternalStore`.

## Why no async queue

Five styles were built for the same small manager and fed the same real
server transcripts. A `for await` queue with an `await` before the state
changed showed a mention 126 s late with a slow Log, rendered 1000 times
instead of 20, and missed 3 of 4 mentions after a nick change when it read
the live nick. Synchronous calls with `ctx` had none of these problems.

## Considered options

- **A pure reducer, `update(state, event) -> { state, effects }`.** This was
  the first decision of this ADR, and it was reversed on 2026-11-28 before
  any of it was built. A new state per event was too slow when copied
  naively (1.2 s for a netsplit of 2000 users), so it needed copy-on-write
  per socket read to be fast enough (6 ms). That mechanism is clever, and
  every reader of the manager would have to learn it first. The reducer
  would also not make the code smaller, because it still has every case. Its
  two gains are small for honk: the fakeircd tests already check behavior,
  and a handler that throws halfway is a rare bug that is already caught and
  reported. Without the reducer, the netsplit takes about 40 ms (#204),
  thanks to a user list keyed by nick.
- **Instead, `manager.ts` is split by area** into plain modules with the same
  in-place state, such as `userList.ts`. That is what makes it easier to read.

The measurements are in `docs/research/protocol-layer.md`, layer 7, and in
`docs/research/protocol-notes/reducer-cost.md`. They are still correct; they
answered whether a reducer can be fast, not whether honk needs one.

## A changed Buffer or Line is a new object

Added 2026-12-02 for ADR 0008. The manager changes `ServerState` in place,
but never a `BufferState` or a `ChatMessage`. A changed Buffer is a new
`BufferState` in a new `buffers` record (`putBuffer`), a new Line goes into a
copy of the `messages` array (`placeLine`), and a changed Line is a new
object. The Core finds what changed for its Clients by comparing two
snapshots by object identity, so code that changes a Buffer or a Line in
place would send nothing. A test of the differ guards this rule.

## A module reaches the manager through its host

Added 2026-12-07 for #622. A module split out of `manager.ts` is a plain class
that defines its own `<Module>Host`: the interface of what it needs from the
manager. The manager fills it in with closures when it makes the module.
`WhoisHost`, `MotdHost`, `AwayHost` and `HistoryHost` are examples.

```ts
// motd.ts: what Motd needs, in its own words
export interface MotdHost {
  show(buffer: string, text: string): void;
  replyTarget(): string;
}

// manager.ts: the manager fills it in for one server
const motd = new Motd({
  show: (buffer, text) => this.pushMessage(serverId, buffer, makeMessage("system", text)),
  replyTarget: () => this.replyTarget(serverId),
});
```

A host is the module's only way out, so it shows at a glance what the module
touches, and a test can pass a fake one. Write it so:

- **Small.** Each callback is one thing the module needs.
- **In the module's words.** `show(buffer, text)` and `fold(name)`, which say
  what the module wants, not how the manager does it (`pushMessage`,
  `key(serverId, name)`).
- **Narrow.** Ask for the values the module uses, such as `fold(name)` and
  `nick()`, so the host lists them. `server(): ServerState` hands over the
  whole server and hides what is read.
- **Per server, with no server id.** A module whose state is per server gets
  one instance per server, in the server's bookkeeping, and its host and
  methods take no server id.
- **The module does its own work.** It takes plain names and folds them
  itself, so a caller passes `target`, not `target` and `targetKey`.

Away, MissedDms and History still take `server()`, and History still takes
keys from its callers. Bring a module in line when you change it.
