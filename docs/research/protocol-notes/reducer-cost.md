# What a pure reducer costs, with honk's real state

Date: 2026-11-28. Code: `vendor/experiments/reducer-cost/`. Bun 1.4.5, Apple M1 Max.
React 19.3.1 and @opentui/react 0.9.8 (from package.json), React's production build
as honk ships it. Immer 10.1.1 and immutable 5.0.3, pinned, installed only in the
experiment folder.

The question: `docs/research/protocol-layer.md` section 7 picks
`update(state, ev) -> { state, effects }`, called once per event, with React reading
immutable state. The bake-off (`vendor/notes/boundary.md`) measured 192 ms for 1000
JOIN/PART in a 5000-user channel, worst read 12.3 ms. Is that cost real with honk's
shapes, and which data structures make it cheap?

## Short answer

1. **honk today is far slower than any reducer measured here.** A netsplit of 2000
   QUITs freezes honk for **17 s** (real IrcManager, real irc-client-ts). 1000
   JOIN/PART/QUIT/NICK in a 5000-user channel take 4.0 s, 247 ms per socket read.
   The reducer that wins below does the same in 6 ms and 13 ms.
2. **The winner: copy on write once per socket read ("tx").** `update(state, ev, tx)`
   is still called once per event. The first change to an object in a read copies it,
   and later changes in the same read change that copy. Snapshots that were published
   are never changed. Users in a `Map` keyed by the casemapped nick, lines in chunks
   of 256. No library.
3. **Worst read with the winner:** 6.0 ms for the 2000-QUIT netsplit, 2.8 ms for a read
   of 50 JOIN/PART/QUIT/NICK, 0.5 ms at startup, 0.3 ms for a 1000-line history batch,
   0.03 ms for one chat line. With React and the OpenTUI frame on top: at most about
   12 ms (netsplit), under 6 ms for every other workload.
4. **React:** one notification per socket read, and components that read only their
   part (selectors, or memo children of a state with shared structure). Steady chat
   then renders 1 to 3 components per read. honk today renders about 59 (all 52
   sidebar rows) per chat line.

## How it was measured

- `workloads.ts`: seeded workloads, as parsed events grouped by socket read, and as
  raw IRC lines for the real IrcManager. 50 channels with NAMES of 10 to 5000 users
  (log scale, `#big` has 5000), users drawn from one pool of 8000, so a user of `#big`
  is in about 6 other channels. 2% ops, 5% voice.
- `honk-real.test.ts` (row **honk-real**): honk's real `IrcManager` and irc-client-ts.
  Only the socket is fake (`fake-runtime.ts` swaps `createNodeRuntime` with
  `mock.module`). A read is timed from the data event until the event loop is idle,
  so it includes parsing, honk's handlers and the snapshot flush.
- `variants.ts`: the same rules (shapes.ts, copied from `src/types.ts`) with
  different data structures. **today** is a faithful copy of honk's update code on
  parsed events (irc-client-ts `nicklist` plugin, `pushMessage`, `channelsWithNick`,
  `checkReplay` scans). It is within 10% of honk-real on churn and netsplit, where
  the user lists dominate. The rest of the gap (history 60 vs 94 ms, steady chat 8 vs
  44 us per line) is parsing and the honk work the copy leaves out.
- `check.test.ts`: every variant ends in the same state on every workload (8 tests
  pass: equal user lists, lines, unread, mentions). It also checks that a published
  snapshot never changes, and that a throw in the tx store drops only that event.
- `run.ts`: 7 runs per variant and workload in one process. Run 1 is cold (the
  "cold worst read" column); the median and max are over runs 2 to 7. Then one more
  process with `BUN_JSC_logGC=1`, and the JSC GC log between marks gives the GC
  count, the bytes allocated (sum of "bytes allocated this cycle" at each GC, a lower
  bound: what was allocated after the last GC is not counted, so 0 means less than
  about 8 MB), and the longest GC pause (`p=`). "state MB" is the heap held after the
  setup, after a full GC (0 or less for startup, which has no setup).
- Times are for the state update only, except honk-real. Parsing is the same for
  every variant.

Run it:

```
cd vendor/experiments/reducer-cost
bun install                                      # immer 10.1.1, immutable 5.0.3
bun test check.test.ts                           # the variants agree (75 s)
bun run.ts                                       # all timings, about 25 minutes; bun report.ts prints the tables
NODE_ENV=production bun test react-model.test.tsx
NODE_ENV=production bun test react-real.test.tsx
bun sortcost.ts
```

## The variants

| Name | What it is |
|---|---|
| honk-real | honk now: real IrcManager, irc-client-ts, fake socket |
| today | the copy of honk's code on parsed events |
| mutable | everything changed in place. The floor. React can't use it as is |
| naive (a) | pure update per event, copies root, buffers record, buffer, user record (`{...users}`), line array. The bake-off's C |
| struct-map (b) | pure update per event, only the changed buffer is new. Users: `Map`, copied for that channel only. Lines: chunked (256), only the last chunk copied |
| struct-sorted, struct-sortedkey (b) | the same with users as a sorted array (ops, voice, rest; then nick); "key" stores the casemapped nick in each entry |
| immutable (c) | immutable.js: `Map` of buffers, `Map` of users, `List` of lines, per event |
| tx-map (d) | struct-map plus a tx per socket read: copy on the first write in a read, then change the copy |
| tx-sorted, tx-sortedkey (d) | tx with the sorted user arrays |
| immer-read (d) | Immer `produce` once per read, users `Map`, lines array; `-nofreeze` with auto-freeze off |
| immer-event | Immer `produce` once per event |

## Results

Per workload. "us per line" is the warm median total divided by the IRC lines.

### startup (3793 lines in 71 reads)

| variant | us per line | total ms | worst read ms (median, max) | cold worst read | allocated MB | GCs | GC pause max ms | state MB |
|---|---|---|---|---|---|---|---|---|
| honk-real | 7.80 | 29.6 | 3.13, 4.63 | 2.43 | 16 | 1 | 0.46 | 1.5 |
| mutable | 1.22 | 4.6 | 0.51, 0.56 | 0.49 | 0 | 0 | 0.00 | -0.1 |
| today | 4.59 | 17.4 | 2.78, 2.91 | 2.34 | 10 | 1 | 0.42 | -0.1 |
| naive | 1.61 | 6.1 | 0.61, 0.71 | 0.60 | 0 | 0 | 0.00 | -0.1 |
| struct-map | 1.37 | 5.2 | 0.55, 1.20 | 1.67 | 10 | 1 | 0.84 | -0.1 |
| struct-sorted | 5.08 | 19.3 | 2.47, 2.55 | 2.59 | 0 | 0 | 0.00 | -0.1 |
| immutable | 2.65 | 10.0 | 2.32, 2.48 | 2.78 | 10 | 1 | 1.10 | -0.1 |
| tx-map | 1.20 | 4.5 | 0.46, 0.49 | 1.12 | 10 | 1 | 1.14 | -0.1 |
| struct-sortedkey | 3.17 | 12.0 | 1.50, 1.58 | 1.58 | 0 | 0 | 0.00 | -0.1 |
| tx-sortedkey | 3.21 | 12.2 | 1.55, 1.58 | 1.49 | 0 | 0 | 0.00 | -0.1 |
| tx-sorted | 5.54 | 21.0 | 2.69, 2.91 | 2.66 | 0 | 0 | 0.00 | -0.1 |
| immer-read | 4.21 | 16.0 | 1.76, 2.32 | 3.91 | 19 | 2 | 1.22 | -0.1 |
| immer-read-nofreeze | 20.83 | 79.0 | 7.56, 7.85 | 8.00 | 95 | 10 | 0.89 | -0.1 |
| immer-event | 4.62 | 17.5 | 1.94, 2.99 | 2.90 | 19 | 2 | 1.15 | -0.1 |

### churn 1000 (50/read) (1000 lines in 20 reads)

| variant | us per line | total ms | worst read ms (median, max) | cold worst read | allocated MB | GCs | GC pause max ms | state MB |
|---|---|---|---|---|---|---|---|---|
| honk-real | 4015.57 | 4015.6 | 247.36, 249.78 | 234.96 | 1287 | 44 | 1.70 | 9.2 |
| mutable | 1.46 | 1.5 | 0.13, 0.16 | 0.29 | 0 | 0 | 0.00 | 4.0 |
| today | 3701.70 | 3701.7 | 220.10, 227.93 | 218.65 | 1400 | 51 | 1.38 | 5.6 |
| naive | 427.25 | 427.2 | 25.91, 26.96 | 25.17 | 913 | 46 | 1.44 | 2.0 |
| struct-map | 107.76 | 107.8 | 8.26, 8.74 | 8.47 | 1267 | 44 | 1.43 | 4.0 |
| struct-sorted | 46.07 | 46.1 | 3.02, 3.65 | 7.74 | 151 | 13 | 0.65 | 0.8 |
| immutable | 7.69 | 7.7 | 0.57, 0.89 | 2.03 | 0 | 0 | 0.00 | 6.3 |
| tx-map | 12.80 | 12.8 | 2.82, 3.04 | 2.33 | 54 | 3 | 0.77 | 4.0 |
| struct-sortedkey | 38.50 | 38.5 | 2.52, 4.14 | 2.92 | 177 | 14 | 0.68 | 1.3 |
| tx-sortedkey | 14.76 | 14.8 | 1.21, 1.34 | 1.68 | 13 | 1 | 0.68 | 1.3 |
| tx-sorted | 22.91 | 22.9 | 2.03, 2.35 | 2.36 | 12 | 1 | 0.75 | 0.8 |
| immer-read | 263.65 | 263.7 | 19.26, 20.19 | 18.65 | 321 | 13 | 1.75 | 4.0 |
| immer-read-nofreeze | 275.11 | 275.1 | 19.61, 19.98 | 21.31 | 319 | 13 | 0.96 | 3.9 |
| immer-event | 1819.86 | 1819.9 | 107.72, 123.49 | 101.59 | 3367 | 119 | 1.50 | 4.0 |

### netsplit 2000 QUIT (1 read) (2000 lines in 1 reads)

| variant | us per line | total ms | worst read ms (median, max) | cold worst read | allocated MB | GCs | GC pause max ms | state MB |
|---|---|---|---|---|---|---|---|---|
| honk-real | 8520.62 | 17041.2 | 17041.25, 17188.86 | 17175.74 | 6624 | 124 | 1.21 | 9.3 |
| mutable | 2.41 | 4.8 | 4.81, 5.66 | 5.12 | 0 | 0 | 0.00 | 4.0 |
| today | 8564.58 | 17129.2 | 17129.17, 17351.48 | 16861.47 | 6563 | 142 | 1.69 | 5.6 |
| naive | 608.16 | 1216.3 | 1216.33, 1232.67 | 1217.41 | 2745 | 123 | 0.76 | 2.0 |
| struct-map | 115.14 | 230.3 | 230.29, 234.58 | 240.97 | 2461 | 73 | 1.11 | 4.0 |
| struct-sorted | 75.21 | 150.4 | 150.42, 153.58 | 152.51 | 445 | 36 | 0.63 | 0.8 |
| immutable | 13.56 | 27.1 | 27.11, 32.10 | 33.83 | 23 | 1 | 0.48 | 6.3 |
| tx-map | 3.02 | 6.0 | 6.04, 6.41 | 7.67 | 0 | 0 | 0.00 | 4.0 |
| struct-sortedkey | 55.33 | 110.7 | 110.66, 112.65 | 114.61 | 445 | 35 | 0.67 | 1.3 |
| tx-sortedkey | 22.84 | 45.7 | 45.68, 46.45 | 47.40 | 0 | 0 | 0.00 | 1.3 |
| tx-sorted | 37.81 | 75.6 | 75.62, 79.58 | 77.15 | 0 | 0 | 0.00 | 0.8 |
| immer-read | 353.68 | 707.4 | 707.36, 711.29 | 703.62 | 490 | 27 | 0.74 | 4.0 |
| immer-read-nofreeze | 356.60 | 713.2 | 713.19, 717.50 | 723.82 | 486 | 27 | 1.08 | 3.9 |
| immer-event | 3180.72 | 6361.4 | 6361.44, 6367.50 | 6359.48 | 10416 | 325 | 1.46 | 4.1 |

### history 1000 into 5000 (1002 lines in 1 reads)

| variant | us per line | total ms | worst read ms (median, max) | cold worst read | allocated MB | GCs | GC pause max ms | state MB |
|---|---|---|---|---|---|---|---|---|
| honk-real | 93.60 | 93.8 | 93.79, 98.99 | 92.15 | 74 | 2 | 0.69 | 11.2 |
| mutable | 0.30 | 0.3 | 0.30, 0.87 | 0.28 | 0 | 0 | 0.00 | 4.9 |
| today | 59.89 | 60.0 | 60.01, 61.00 | 62.65 | 74 | 3 | 0.62 | 6.4 |
| naive | 0.26 | 0.3 | 0.26, 0.28 | 0.31 | 0 | 0 | 0.00 | 2.9 |
| struct-map | 0.43 | 0.4 | 0.43, 0.48 | 0.55 | 0 | 0 | 0.00 | 4.8 |
| struct-sorted | 0.40 | 0.4 | 0.40, 0.48 | 0.44 | 0 | 0 | 0.00 | 1.6 |
| immutable | 0.45 | 0.4 | 0.45, 0.54 | 0.75 | 0 | 0 | 0.00 | 7.1 |
| tx-map | 0.26 | 0.3 | 0.26, 0.28 | 0.33 | 0 | 0 | 0.00 | 4.9 |
| struct-sortedkey | 0.42 | 0.4 | 0.42, 0.45 | 0.51 | 0 | 0 | 0.00 | 2.1 |
| tx-sortedkey | 0.26 | 0.3 | 0.26, 0.28 | 0.36 | 0 | 0 | 0.00 | 2.2 |
| tx-sorted | 0.26 | 0.3 | 0.26, 0.28 | 0.35 | 0 | 0 | 0.00 | 1.7 |
| immer-read | 6.40 | 6.4 | 6.41, 6.62 | 6.83 | 0 | 0 | 0.00 | 5.0 |
| immer-read-nofreeze | 12.70 | 12.7 | 12.73, 13.01 | 13.04 | 0 | 0 | 0.00 | 4.8 |
| immer-event | 6.22 | 6.2 | 6.23, 6.43 | 6.65 | 0 | 0 | 0.00 | 5.1 |

### steady 20/s x 60 s (1200 lines in 1200 reads)

| variant | us per line | total ms | worst read ms (median, max) | cold worst read | allocated MB | GCs | GC pause max ms | state MB |
|---|---|---|---|---|---|---|---|---|
| honk-real | 43.84 | 52.6 | 0.20, 0.25 | 0.15 | 0 | 0 | 0.00 | 19.3 |
| mutable | 0.49 | 0.6 | 0.01, 0.02 | 0.02 | 0 | 0 | 0.00 | 7.9 |
| today | 8.20 | 9.8 | 0.05, 0.06 | 0.05 | 0 | 0 | 0.00 | 9.3 |
| naive | 1.96 | 2.4 | 0.03, 0.04 | 0.03 | 0 | 0 | 0.00 | 5.9 |
| struct-map | 0.76 | 0.9 | 0.02, 0.03 | 0.03 | 0 | 0 | 0.00 | 7.9 |
| struct-sorted | 0.77 | 0.9 | 0.02, 0.02 | 0.04 | 0 | 0 | 0.00 | 4.8 |
| immutable | 1.03 | 1.2 | 0.03, 0.05 | 0.05 | 0 | 0 | 0.00 | 10.5 |
| tx-map | 0.94 | 1.1 | 0.03, 0.03 | 0.03 | 0 | 0 | 0.00 | 8.0 |
| struct-sortedkey | 0.73 | 0.9 | 0.02, 0.03 | 0.03 | 0 | 0 | 0.00 | 5.3 |
| tx-sortedkey | 0.92 | 1.1 | 0.03, 0.03 | 0.04 | 0 | 0 | 0.00 | 5.3 |
| tx-sorted | 0.89 | 1.1 | 0.03, 0.03 | 0.04 | 0 | 0 | 0.00 | 4.8 |
| immer-read | 376.39 | 451.7 | 1.04, 1.08 | 0.96 | 417 | 11 | 0.72 | 8.5 |
| immer-read-nofreeze | 19904.95 | 23885.9 | 23.95, 37.48 | 23.81 | 19979 | 529 | 0.97 | 7.9 |
| immer-event | 374.82 | 449.8 | 0.99, 1.05 | 0.94 | 419 | 11 | 1.28 | 8.6 |

What the tables show:

- **The user list is the whole cost.** History and steady chat are cheap in every
  variant but Immer and honk today. Chunked lines cost the same as a plain array
  (0.26 to 0.43 ms for the history batch).
- **Copying a 5000-entry Map per event costs little CPU but a lot of garbage.**
  `new Map(m)` of 5000 takes 0.03 ms (`sortcost.ts`), but struct-map allocates
  1.3 GB for the churn workload and 2.5 GB for the netsplit (44 and 73 GCs). The tx
  store copies each Map once per read: 54 MB and less than 8 MB.
- **immutable.js is the best per-event store** (churn 7.7 ms, netsplit 27 ms), with
  no tx. But the netsplit is over the 16 ms frame, startup is 2x tx-map, the state is
  50% bigger (6.3 vs 4.0 MB), and it costs 62.6 KB minified (17.0 KB gzip) against
  0.6 KB for `chunked.ts`. In strict TS it works (`Map<string, NickEntry>`, `get`
  returns `T | undefined`), but every read in the UI goes through its API
  (`lines.get(i)`, `toArray()`), and React props become its types.
- **Immer is the slowest of the immutable options.** With a 5000-user `Map` and
  500-line arrays it takes 0.38 ms per chat line (steady chat), 19 ms per churn read,
  707 ms for the netsplit. With auto-freeze off it is far worse in steady chat (24 s
  for 1200 lines): Immer then walks the whole unfrozen tree at each `produce`.
  Immer is 12 KB minified (4.4 KB gzip).
- **Sorted arrays avoid the sort for the nick list, but lose the netsplit**
  (tx-sortedkey 46 ms): each QUIT moves the rest of the array in each channel.
  A Map plus a sort when the visible list changed costs 1.4 ms for 5000 users
  when the sort compares the Map key, 2.3 ms when it folds names with `nameKey`
  (`sortcost.ts`). That sort runs at most once per read, and only for the channel
  on screen.
- **GC pauses are short in every variant:** at most 1.75 ms. JSC collects
  concurrently. The garbage shows up as more CPU, not as long pauses.

### Why honk today is so slow

Measured: honk-real and the today copy agree (churn 4016 vs 3702 ms, netsplit
17 041 vs 17 129 ms). From the code (not split by measurement):

- irc-client-ts `plugins/nicklist.js`: every JOIN, PART, NICK and MODE rebuilds the
  channel's whole list and sorts it again. A QUIT calls `removeNick(nick)` with no
  channel, which rebuilds and sorts **every** channel's list (41 902 names
  here) and emits `nicklist` for each. So 2000 QUITs sort 80 million names.
- `manager.ts` `channelsWithNick` scans every user of every channel with `sameNick`
  (two `nameKey` calls per user), once per QUIT and NICK.
- `pushMessage` copies the line array per line (5000 lines once history grew the
  buffer), and `checkReplay` scans the whole buffer for each history line: 94 ms for
  a 1000-line batch.

A reducer with keyed user lists fixes all three, whatever the immutability choice.

## React

`react-model.test.tsx`: the tx-map store, components shaped like honk's (a sidebar
row per buffer, the chat pane with the last 40 lines of `#big`, the nick list), at
160x45, React production build. Two ways to read the store: **top** (App reads the
whole snapshot, as `App.tsx` does now, and passes props to memo children) and
**selectors** (each component calls `useSyncExternalStore` with a selector that
returns its part: `s.buffers[name].lines`, `.users`, or a primitive such as
`.unread`). Per socket read, median/max over the reads, second of two runs:

| Workload | Wiring | Components rendered | Reducer ms | React ms | OpenTUI frame ms |
|---|---|---|---|---|---|
| steady chat | top | 3 / 4 | 0.00 / 0.04 | 0.02 / 0.20 | 0.12 / 1.34 |
| steady chat | selectors | 1 / 2 | 0.01 / 0.96 | 0.01 / 0.20 | 0.11 / 3.02 |
| churn, 50 per read | top | 44 / 46 | 0.66 / 3.20 | 2.49 / 5.29 | 0.45 / 0.58 |
| churn, 50 per read | selectors | 42 / 44 | 0.62 / 2.33 | 2.17 / 4.98 | 0.37 / 0.99 |
| netsplit 2000 QUIT | top | 63 | 10.3 | 2.10 | 0.59 |
| netsplit 2000 QUIT | selectors | 61 | 5.60 | 1.60 | 0.48 |
| history 1000 | selectors | 41 | 0.34 | 0.61 | 0.36 |
| startup | selectors | 2 / 45 | 0.03 / 0.52 | 0.03 / 2.38 | 0.06 / 0.34 |

The 40 `MessageRow`s in churn and netsplit are the 40 new lines on screen: they
must render. React's 2 ms there is mostly the nick list sort of 5000 users. The
netsplit reducer time with React mounted varied from 5.6 to 10.3 ms between runs.

`react-real.test.tsx`: honk's real `App` on the real IrcManager, same screen size;
a React DevTools hook counts the components that rendered in each commit:

| Workload | Components rendered | Commits per read | Read + React ms | OpenTUI frame ms |
|---|---|---|---|---|
| steady chat (300 reads) | 59 / 64 | 1 | 1.02 / 10.9 | 4.67 / 8.86 |
| churn, 50 per read | 384 / 410 | 2 | 196 / 238 | 19.0 / 25.9 |
| history 1000 | 4557 | 1 | 244 | 94.5 |
| startup | 55 / 279 | 2 | 1.07 / 19.6 | 0.71 / 3.92 |

- Each read re-renders all 52 sidebar rows (`Clickable`): `flush()` copies every
  `ServerState`, so `App` and `Sidebar` render, and the rows are not memo'd on
  their own data.
- The chat pane renders every line of the buffer, not only the visible ones: 900
  new `MessageRow`s for one history batch, and a 4.7 ms frame in steady chat.
- honk sends a notification per 4 KB that irc-client-ts reads (`queueMicrotask`
  in `emit()` runs between irc-client-ts's reads), so a big socket read gives 2
  or more commits. One notification per socket read means one commit.

Selectors and memo'd children both work with shared structure; selectors also skip
`App` and `Sidebar`. Use selectors for the parts that change often (sidebar rows,
chat pane, nick list) and keep `App` on stable values.

## The 16 ms budget

Worst socket read, state update only (median of warm runs, max in parentheses):

| Variant | Netsplit | Churn read | Startup read | History | Chat line | Verdict |
|---|---|---|---|---|---|---|
| honk-real | 17 041 | 247 | 3.1 | 94 | 0.20 | over, by 1000x on a netsplit |
| naive | 1216 | 26 | 0.6 | 0.3 | 0.03 | over |
| struct-map | 230 | 8.3 (8.7) | 0.6 (1.2) | 0.4 | 0.02 | over on netsplit, half the frame on churn |
| immutable | 27 (32) | 0.6 (0.9) | 2.3 | 0.5 | 0.03 | over on netsplit only |
| immer-read | 707 | 19 | 1.8 | 6.4 | 1.0 | over |
| tx-sortedkey | 46 | 1.2 | 1.6 | 0.3 | 0.03 | over on netsplit only |
| **tx-map** | **6.0 (6.4)** | **2.8 (3.0)** | **0.5** | **0.3** | **0.03** | **under, with margin** |

tx-map is the only variant under 16 ms on every workload. Adding React and the
frame (table above), the netsplit is 6 to 12 ms and everything else stays under
6 ms. A netsplit is rare and 2000 QUITs in one read is the extreme case. For
ordinary reads the margin is 5x or more.

## Recommendation for honk

- **Store:** keep `update(state, ev, tx?) -> { state, effects }`, one call per event,
  and run it with a tx per socket read. Called without a tx, the same code is a plain
  pure function that copies (struct-map), so unit tests need no tx. The runner:

  ```ts
  function applyRead(published: AppState, read: Event[]): AppState {
    const skip = new Set<number>();
    for (;;) {
      const tx: Tx = new Set();         // the objects this read made
      let s = published;
      let failed = -1;
      for (let i = 0; i < read.length; i++) {
        if (skip.has(i)) continue;
        try { s = update(s, read[i]!, tx); } catch { failed = i; break; }
      }
      if (failed < 0) return s;         // publish s, notify React once
      skip.add(failed);                 // start over from the snapshot, without that event
    }
  }
  ```

  A throw drops only that event: the read starts again from the last published
  snapshot, which nothing changed (tested in `check.test.ts`).
- **Buffers:** a plain record per server, `Readonly<Record<string, Buffer>>`. A buffer
  object is copied the first time a read changes it.

  ```ts
  function editBuf(b: Buffer, tx?: Tx): Mutable<Buffer> {
    if (tx?.has(b)) return b;           // made in this read: change it
    const c = { ...b };
    tx?.add(c);
    return c;
  }
  ```
- **User lists:** `ReadonlyMap<string, NickEntry>` keyed by `nameKey(nick, casemap)`.
  QUIT and NICK find the channels with `users.has(key)`, not by scanning. Stop using
  irc-client-ts's `nicklist` plugin; build the lists from NAMES, JOIN, PART, KICK,
  QUIT, NICK and MODE in the reducer.

  ```ts
  function removeUser(u: ReadonlyMap<string, NickEntry>, key: string, tx?: Tx) {
    if (!u.has(key)) return u;
    const m = tx?.has(u) ? (u as Map<string, NickEntry>) : new Map(u);
    tx?.add(m);
    m.delete(key);
    return m;
  }
  ```

  The nick list sorts in the component, memoized on the Map, comparing the Map key:

  ```ts
  const sorted = useMemo(() => [...users]
    .sort(([ka, a], [kb, b]) => rank(a.prefix) - rank(b.prefix) || (ka < kb ? -1 : ka > kb ? 1 : 0))
    .map(([, u]) => u), [users]);
  ```
- **Lines:** `chunked.ts`, chunks of 256, every chunk full but the last. A new line
  copies only the last chunk (once per read with a tx); dropping the oldest moves
  `start` and drops whole chunks. History merges into the tail only. The caps stay as
  they are (500 live, 5000 with history).

  ```ts
  interface Lines<T> { readonly chunks: readonly (readonly T[])[]; readonly start: number; readonly length: number }
  // line i: chunks[(start + i) >> 8][(start + i) & 255]
  push(lines, line, cap, tx)                 // copies the last chunk once per read
  replaceTail(lines, from, items, cap, tx)   // history: rewrites only the chunks from `from` on
  slice(lines, from, to)                     // what the chat pane renders
  ```
  Replay checks should use a msgid index of the tail, not a scan of the buffer.
- **React:** one notification per socket read (not per 4 KB, not per microtask).
  Components read their part with `useSyncExternalStore(store.subscribe, () =>
  select(store.getSnapshot()))`, where `select` returns an object of the state
  (`buffers[name].lines`) or a primitive (`buffers[name].unread`), never a new array.
  The chat pane should render the visible window only (`slice(lines, len - rows)`).
- **No library.** immutable.js is the second choice if hand-written copy on write
  feels risky: it is correct per event with no tx, but slower at startup and on a
  netsplit, and its types reach the UI. Immer does not fit these sizes.

## Limits

- The variants run on parsed events. Real honk also parses and does more per line
  (the gap between honk-real and today: 3 to 36 us per line).
- One machine (M1 Max). A slower machine scales all numbers about the same.
- The React model has 3 kinds of components, not honk's full tree; the counts of
  real honk come from the real App.
- No Log writes, no read markers, no MODE events in the workloads.
