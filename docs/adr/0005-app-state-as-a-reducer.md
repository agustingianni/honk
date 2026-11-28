# The app state changes only in a reducer, with copy-on-write per socket read

honk's app state (Servers, **Buffers**, Lines, user lists, unread counts)
changes only in `update(state, event, tx?) -> { state, effects }`. The
protocol layer calls it synchronously, once per event. Each event carries
what it needs (own nick, casemapping, whether it is **History**), so `update`
never reads newer live state. Effects, such as writing the **Log**, sending a
line or asking for History, are data that a small runner carries out.

Five styles were built for the same small manager and fed the same real
server transcripts. Listeners left the state half-updated when a handler
threw. A `for await` queue with an `await` before the state changed showed a
mention 126 s late with a slow Log, rendered 1000 times instead of 20, and
missed 3 of 4 mentions after a nick change when it read the live nick.

## Why copy-on-write per read

A new state per event was too slow when copied naively: 1.2 s for a netsplit
of 2000 users. Within one socket read, the first write to an object copies
it, and later writes in the same read change that copy. A published snapshot
never changes. That netsplit takes 6 ms, and every measured workload stays
under one 16 ms frame. Called without `tx`, `update` is a plain pure function,
so tests need no `tx`. If an event throws, the read restarts from the last
snapshot and skips that event. Immer was too slow at these sizes, and
immutable.js was slower and adds a dependency.

React reads the state with `useSyncExternalStore`, one notification per
socket read, and a selector per component.

Details: `docs/research/protocol-layer.md`, layer 7.
