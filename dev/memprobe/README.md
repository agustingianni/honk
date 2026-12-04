# memprobe

Measures how much memory a headless honk Core uses: the floor, the cost of each
channel, member and line, leaks under churn, many users in one process against one
process per user, and a long soak. It is for development only.

`run.ts` (the driver) runs a FakeIrcd in its own process and starts each Core as a
child process (`core.ts`), so the driver's memory never mixes with the Core's. Each
number is read inside the Core after two full GCs:

- `rss`: what the operating system charges the process for.
- `pss` (Linux only, from `/proc/self/smaps_rollup`): RSS with each shared page
  split between the processes that share it. Use it to add up many processes.
- `heap`: the JavaScriptCore heap (`bun:jsc` `heapStats().heapSize`).
- `objects` and object types: to find what a leak keeps.

A **tenant** is one paying user: their own `IrcManager` and their own Log file.

## Run it

```sh
bun dev/memprobe/run.ts floor channels members churn tenants soak --out /tmp/mp
```

Numbers on macOS are only good for finding leaks: macOS counts RSS in its own way.
For real numbers, run it on Linux, such as in the Bun image:

```sh
docker run --rm -v $PWD:/src:ro -v /tmp/mp:/out -w /src oven/bun:1.4.5 \
  bun dev/memprobe/run.ts floor tenants --out /out
```

| Scenario | What it measures |
|---|---|
| `floor` | Bun alone, honk's modules loaded, 1 and 10 idle tenants; with and without the Log and `--smol` |
| `channels` | 10, 50, 200 channels (`--channels 10,50`), empty and with 500 lines each |
| `members` | one channel with 100 to 20000 members |
| `churn` | joins, parts, quits, DMs, /join and /close, /whois, dropped links; each step 3 times |
| `tenants` | N tenants in one process (`--tenants 1,10`) against N processes (`--procs 1,10`) |
| `soak` | steady traffic for `--soak-seconds` at `--soak-rate` lines per second, heap sampled every 10 s |

Other flags: `--no-log` runs without a Log. `--lines N` sets the lines per channel
of the typical user in `tenants` (default 500). `--close-dms` makes `soak` close the
DMs at each sample; without it, each new nick that sends a DM opens a buffer that stays,
and the heap grows with them, which is not a leak. `--dm-limit N` sets the `dmLimit` config key in the
Core, which closes the DMs over N (#560). `--smol` starts the Cores with
`bun --smol`. `--core-bin PATH` starts a compiled Core instead, as a release runs:

```sh
bun build --compile dev/memprobe/core.ts --outfile /tmp/mp/core
bun dev/memprobe/run.ts floor --core-bin /tmp/mp/core --out /tmp/mp
```

Each scenario writes `<scenario>.json` to `--out`. `churn` also writes
`churn-end.heapsnapshot`, which Chrome DevTools opens (Memory tab, Load).

## Reading churn

Each churn step runs three rounds. A cache that has a limit grows in the first round
and then stays; a leak grows by about the same amount in every round. The last column
names the objects that the last round added.
