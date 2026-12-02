# A honk server with several clients

Research notes, 2026-11-29. Every fact has a link. Text marked
**Recommendation** is advice, not fact.

These notes describe commit 8036fe2, so their line numbers and method lists
are out of date. The decisions are in ADR 0008 and ADR 0009. Where a
recommendation here differs from them (presence, notifications, scrollback,
the lock, server changes, the web listener), the ADRs win.

The question: how to split honk into `honk serve`, a long-running process that
owns the IRC connections and the **Log**, and clients that attach to it (the TUI
over a Unix socket, a web UI over a WebSocket, several at once), while plain
`honk` keeps working.

## Summary

1. honk is already close to a good split. The UI reads the manager only
   through `subscribe()`, `getSnapshot()` and 13 methods, plus `logSearch`
   (search and Context view). Each change to a **Buffer** makes a new
   `BufferState` object and a new `messages` array, so a server can find what
   changed in each tick by comparing object references with the last snapshot.
   No reducer is needed (ADR 0005 stays).
2. Every system we read sends a **snapshot first, then changes**, and limits
   the snapshot: The Lounge sends 100 Lines for the open channel and 1 for each
   other one, WeeChat clients ask for the last N Lines per Buffer, Matrix marks
   a cut timeline `limited` with a `prev_batch` token. Measured here: 20 Buffers
   of 200 Lines and 100 users is 881 KiB of JSON (93 KiB deflated), parsed in
   1.8 ms.
3. Read state is the hard part. The two working models are The Lounge's
   (counts on the server, "open" on any client resets them) and IRCv3
   `draft/read-marker` (one timestamp per target that only moves forward, sent
   only while the user really reads). honk already does the second against
   soju. **Recommendation:** the server keeps the unread counts and the read
   markers. Each client reports what it shows and whether its user is present.
   A Buffer counts as read when any present client has shown it for 1 s.
4. A slow client must never get a hole in its stream of changes. In Bun,
   `ws.send()` returns `0` and drops the message once more than
   `backpressureLimit` bytes wait. **Recommendation:** number every change,
   stop sending at `-1`, and when the client falls too far behind, send it a
   fresh snapshot instead of the old changes. tmux control mode does the same
   with `pause-after` and `%continue`.
5. Lifecycle: the race between two clients that both start a server is solved
   in tmux by a lock file plus `flock()`. Bun has no `flock`, but it works
   through `bun:ffi`, and honk already uses an SQLite exclusive lock for
   `logs.db.lock`. Bun does not remove a stale socket file after a crash
   (measured: `EADDRINUSE`), so the server must unlink it while it holds the
   lock.
6. Bun 1.4.5 binds Unix socket paths longer than the 104-byte `sun_path` of
   macOS, as long as the last path part is at most 102 bytes (measured, and
   read in Bun's `bsd.cpp`). `$TMPDIR` on this Mac is 49 bytes, so the limit is
   not a problem for `$TMPDIR/honk-501/honk.sock`.
7. Security: a socket in a 0700 directory keeps other local users out. Bun can
   read the peer's uid through `bun:ffi` and `getpeereid` on a `Bun.listen`
   socket (measured), but not on a `Bun.serve` connection. The web UI is a new
   way in, and most users will open it from a phone away from home.
   **Recommendation:** honk's own login: pair a phone with a one-time code that
   `honk serve` prints, then an `HttpOnly; Secure; SameSite=Strict` session
   cookie, a device list to revoke, an Origin and a Host check on every
   WebSocket upgrade, optional passkeys and an optional argon2id password
   (`Bun.password`) with rate limits. Listen on `127.0.0.1` and get HTTPS from
   a reverse proxy such as Caddy, or from Cloudflare Tunnel. HTTPS inside honk
   is possible with `Bun.serve({ tls })`, but certificate renewal needs a new
   listener and an ACME library, so it is not worth it at first.
8. **Recommendation:** one `HonkStore` interface with two implementations,
   `LocalStore` (today's manager in the same process) and `RemoteStore` (JSON
   over a WebSocket, on a Unix socket or on localhost TCP). Build it in nine
   small pull requests, each of which keeps honk working. The first three
   change no behavior.

## Contents

- [Where honk stands](#where-honk-stands)
- [Measurements](#measurements)
- [Prior art](#prior-art)
- [State sync design](#state-sync-design)
- [Per-viewer state and read markers](#per-viewer-state-and-read-markers)
- [Daemon lifecycle](#daemon-lifecycle)
- [Protocol versioning](#protocol-versioning)
- [Security](#security)
- [Bun specifics](#bun-specifics)
- [Recommended design](#recommended-design)
- [Open decisions for the user](#open-decisions-for-the-user)
- [Sources](#sources)

## Where honk stands

These facts come from the code at commit 8036fe2.

### What the UI uses

```
$ grep -o "manager\.\w*" src/App.tsx src/ui/*.tsx | sort | uniq -c
   1 src/App.tsx:manager.closeActive
   1 src/App.tsx:manager.closeSoftly
   1 src/App.tsx:manager.connectServer
   2 src/App.tsx:manager.cycleBuffer
   1 src/App.tsx:manager.disconnectAll
   1 src/App.tsx:manager.getSnapshot
   1 src/App.tsx:manager.handleInput
   1 src/App.tsx:manager.loadOlder
   1 src/App.tsx:manager.openChannel
   2 src/App.tsx:manager.openDm
   1 src/App.tsx:manager.openLogLine
   1 src/App.tsx:manager.runCommandOn
   1 src/App.tsx:manager.sendLines
   1 src/App.tsx:manager.setActive
   1 src/App.tsx:manager.subscribe
```

That is 13 methods plus `subscribe` and `getSnapshot`. `App.tsx` reads the
state with `useSyncExternalStore(manager.subscribe, manager.getSnapshot)`
(`src/App.tsx:75`).

Three more paths go around this list, and the split must cover them:

- **Log search.** `App` gets a `logSearch` prop, which is
  `Pick<Log, "search" | "context"> | { off: string }` (`src/ui/logSearch.ts`).
  The Omnibox calls `logSearch.search` and `App` calls `logSearch.context`
  directly on the SQLite Log, synchronously.
- **Presence.** `src/index.tsx:156-161` calls `manager.setFocused` on terminal
  focus and blur, and `manager.noteInput` on each key, paste and mouse report.
- **Notifications.** `src/index.tsx:169-170` passes `manager.onMention` and
  `manager.onMissedMentions` to a `Notifier`, which writes OSC 9/777/99 to the
  terminal through OpenTUI (`src/notify.ts`).

Some methods return a value that the UI uses at once: `handleInput` and
`runCommandOn` return `"quit"`, `loadOlder` returns how many Lines came, and
`openLogLine` returns where the hit is. Over a socket each of these becomes a
Promise.

### How changes reach React

`emit()` sets a flag and queues one microtask. The microtask syncs the user
lists and calls `flush()`, which builds a new `StoreSnapshot` with a shallow
copy of each `ServerState` and of `active` (`src/irc/manager.ts:599-627`).

One detail matters for the split, and it is more precise than "Buffers are
mutated in place":

- `ServerState` objects are changed in place (`server.buffers = ...`,
  `server.status = ...`). `flush()` copies them, so React sees a new object.
- A `BufferState` is never changed in place. `putBuffer` replaces it and the
  `buffers` record: `server.buffers = { ...server.buffers, [name]: buf }`
  (`src/irc/buffers.ts:119-121`).
- `placeLine` copies the `messages` array before it adds a Line
  (`src/irc/buffers.ts:245`), and `updateLines` maps it to a new array
  (`src/irc/buffers.ts:321-329`). A changed Line is a new object.
- The user list of a channel is replaced as a whole in `syncUsers`
  (`src/irc/membership.ts:236-246`).
- Two places push into an array: the welcome text in `initWelcome`
  (`src/irc/manager.ts:634`) and the demo (`src/irc/demoMode.ts:95`).

So between two snapshots, a Buffer whose object is the same did not change,
and a Line whose object is the same did not change. A diff costs one reference
compare per Buffer, plus a walk over the `messages` of the changed Buffers
only.

`ChatMessage` carries `Date` objects (`timestamp`, `serverTime`) and
`ServerState` carries `config: ServerConfig`, which holds passwords
(`src/types.ts`). Neither can go on the wire as is: JSON turns a `Date` into a
string, and a web client must never see a password.

### Per-viewer state in the manager today

- `active: ActiveBuffer | null` (`src/irc/manager.ts:324`). `cycleBuffer`,
  `closeActive`, `handleInput` and `openChannel` read it.
- `ReadMarkerTracker` (`src/irc/readMarker.ts:189-372`) keeps `blurred`,
  `lastInputAt` and `readingSince`. `isReading()` is true when the window
  did not say it lost focus and the last input was less than 2 minutes ago
  (`PRESENT_AFTER_INPUT_MS`). Its timer asks `onScreen()` for the one Buffer on
  screen and marks it read after `MARK_READ_DELAY_MS` (1 s).
- In `addLine`, `seen = isActive && readMarkerTracker.isReading()` decides
  whether a new Line counts as unread and whether a Mention is `seen`
  (`src/irc/manager.ts:2068-2108`).
- `setActive` tells the tracker which Buffer you left, so it can mark it read
  if you read it for 1 s (`src/irc/manager.ts:2316-2331`).

All of this assumes one viewer. With two clients, "the Buffer on screen" and
"the user is reading" become one value per client.

### The rules this design must keep

- ADR 0004 and ADR 0005: the protocol layer gives each event to the manager
  synchronously, and the manager keeps its state in place, with one `emit()`
  per tick. A reducer was tried and dropped. Nothing below needs a reducer:
  the diff runs after `flush()`, outside the manager.
- The Log has one writer: the process that holds the SQLite exclusive lock on
  `logs.db.lock` (`src/log/log.ts:22-25`, `takeWriterLock`). A second honk
  today opens the Log read-only and says so. With a server, the server is the
  writer.
- `state.json` holds the open DMs and the recent Omnibox actions
  (`src/state.ts`). Open DMs are shared state (they belong to the server).
  Recent actions are per user, and either side can keep them.

## Measurements

All numbers come from this Mac (macOS 27.2.1, arm64) with Bun 1.4.5, measured
on 2026-11-29. The scripts are small Bun files with no dependencies.

### Size of a snapshot

A synthetic `hello` with one Server, Buffers of N Lines in today's
`ChatMessage` shape (id, msgid, logId, ISO timestamp, kind, from, text of 4 to
17 words) and a user list per channel:

| Snapshot | JSON | deflate | `JSON.stringify` | `JSON.parse` |
|---|---|---|---|---|
| 20 Buffers x 50 Lines, 100 users each | 274 KiB | 21 KiB | 0.2 ms | 0.5 ms |
| 20 Buffers x 200 Lines, 100 users each | 881 KiB | 93 KiB | 0.6 ms | 1.8 ms |
| 20 Buffers x 500 Lines, 100 users each | 2112 KiB | 217 KiB | 1.4 ms | 5.4 ms |
| 100 Buffers x 200 Lines, 100 users each | 4456 KiB | 466 KiB | 2.7 ms | 10.0 ms |
| 20 Buffers x 0 Lines, 2000 users each | 1494 KiB | 124 KiB | 1.3 ms | 3.6 ms |
| A netsplit: 2000 quit Lines in one change | 328 KiB | 28 KiB | 0.2 ms | 0.9 ms |
| One new Line plus a new unread count | 283 bytes | | | |

The text uses only 30 different words, so it deflates better than real chat
does. Read the deflate column as a lower bound.

Consequence: a full snapshot is cheap to build and to read on the local
machine. The cost is on a phone link: 881 KiB is several seconds on a slow
mobile connection. Lines per Buffer at attach is the number to keep small.

### Unix socket path length

macOS defines `char sun_path[104]` in `<sys/un.h>` (the SDK header on this
Mac, line 79). Linux uses 108 bytes ([unix(7)][unix7]).

```
$ bun pathlen3.ts
Bun.listen longest path that binds: 130
node:net longest path that binds: 130
```

The limit was not on the whole path. With a 27-byte directory, a socket name of
102 bytes worked and 103 failed with `EINVAL`. With an 82-byte directory, a
140-byte path worked. The reason is in Bun's uSockets code: on macOS, when the
path does not fit `sun_path`, Bun opens the parent directory, calls the
per-thread `__pthread_fchdir()` into it, and binds only the last part of the
path. It fails when `basename_len + 1 >= sizeof(sun_path)`
([bun-usockets bsd.cpp][bun-bsd], lines 1564-1598 at 0a9bbf5). On Linux it uses
`/proc/self/fd/N/name` instead (same file, lines 1515-1550).

This is a Bun behavior, not a macOS one. A client in another language (a
Python script, `socat`) would still hit the 104-byte limit.

`$TMPDIR` on this Mac is `/var/folders/7t/7pc8dqfx6s5btnydsgggj_8w0000gn/T/`
(49 bytes), and `getconf DARWIN_USER_TEMP_DIR` prints the same.
`$XDG_RUNTIME_DIR` is unset.

### Stale socket after a crash

```
child listening; mode 755
socket file left after SIGKILL: true
connect to stale: ECONNREFUSED
listen on stale: EADDRINUSE
second listen on LIVE path: EADDRINUSE
file after stop(true): false
Bun.serve second on live path: EADDRINUSE
file after serve stop: false
```

- A killed server leaves its socket file. A connect then fails with
  `ECONNREFUSED`, and a new `Bun.listen` or `Bun.serve` on the path fails with
  `EADDRINUSE`. Bun does not unlink it for you.
- A second server cannot steal the path of a live one: it also gets
  `EADDRINUSE`.
- `stop()` removes the socket file.
- The socket file gets mode `0777 & ~umask`: 755 with umask 022, and 700 when
  the server sets `process.umask(0o077)` before it binds.

### Lock with flock

```
parent flock -> 0
child flock -> -1
after parent exit, new process flock -> 0
```

`flock(fd, LOCK_EX | LOCK_NB)` through `bun:ffi` works in Bun 1.4.5. A second
process gets `-1`, and the lock goes away when the holder exits, also after
`SIGKILL`.

### Peer credentials

```
Bun.listen fd 6 getpeereid 0 501 20
node:net _handle.fd = 6 getpeereid -> { uid: 501, gid: 20 }
Bun.serve requestIP over unix: {"ip":null}
```

- A `Bun.listen` socket has an `fd` property. `getpeereid(fd, &uid, &gid)`
  through `bun:ffi` returns the uid of the client process. This also works in a
  binary from `bun build --compile`.
- `node:net` sockets expose the fd as `_handle.fd` (a private field).
- `Bun.serve` gives no fd for a connection, and `server.requestIP(req)` is
  `null` on a Unix socket ([Bun HTTP server docs][bun-server]). So a WebSocket
  server on a Unix socket cannot check the peer uid.

On Linux the call is `getsockopt(fd, SOL_SOCKET, SO_PEERCRED, ...)`
([unix(7)][unix7]). That was not tested here.

### WebSocket backpressure

A server that sends 64 KiB messages to a client that read the `101` and then
stopped reading, with `backpressureLimit` set to 1 MiB:

```
closeOnBackpressureLimit=false limit=1024 KiB, 64 KiB messages
  buffered at first drop: 1066 KiB, readyState 1
  send #4 returned -1 (backpressure); send #29 returned 0 (dropped)
closeOnBackpressureLimit=true limit=1024 KiB, 64 KiB messages
  buffered at first drop: 1034 KiB, readyState 1
  send #7 returned -1 (backpressure); send #43 returned 0 (dropped)
  close 1006
```

- `send()` returns `-1` after a few messages: the kernel took the first few.
- Past the limit, `send()` returns `0` and the message is gone, while the
  socket stays open (`readyState 1`). A protocol of numbered changes would now
  have a hole.
- With `closeOnBackpressureLimit: true`, the server closes the connection
  instead (close code 1006 in the `close` handler).

### WebSocket over a Unix socket

`new WebSocket("ws+unix:///private/tmp/claude-501/ws.sock")` connected to a
`Bun.serve({ unix })` server and got its first message. Bun has a test for this
([websocket-unix.test.ts][bun-ws-unix-test]). So the TUI and the web UI can
share one WebSocket protocol, with only the address different.

## Prior art

Each part says how the system syncs state, and what its users or developers
regret. The links point at pinned commits where possible: Quassel `c63fc1e`,
WeeChat `5fd3c7f`, Glowing Bear `b53e42f`. The Lounge, soju and gamja links
point at branch heads read on 2026-11-29 (The Lounge `70db8bc`, soju
`de8690c`, gamja `59ed8b1`), so line numbers may drift.

### Quassel core and client

**How sync works.** Every shared object is a `SyncableObject`. One
`SignalProxy` moves four message types: `Sync`, `RpcCall`, `InitRequest`,
`InitData`, plus `HeartBeat` and `HeartBeatReply` ([protocol.h][q-protocol-h]).
On the wire each message is a list whose first item is the type
([datastreampeer.cpp][q-datastream]):

```
[1, className, objectName, slotName, params...]     Sync
[2, signalName, params...]                          RpcCall
[3, className, objectName]                          InitRequest
[4, className, objectName, key1, val1, ...]         InitData
```

The direction comes from the method name: a slot whose name starts with
`request` runs only on the core ([signalproxy.cpp][q-signalproxy]). So a
client asks (`requestSetLastSeenMsg(buf, id)`), the core changes its state,
and the core's `SYNC` goes to every client ([syncableobject.h][q-syncable]).

**Initial state and history.** After login the core sends `SessionInit` with
the identities, buffers and network ids. The client sends one `InitRequest`
per network and shows "Synchronizing" until all have answered
([coreconnection.cpp][q-coreconnection]). Backlog is fetched only after
`BufferSyncer` is ready ([client.cpp][q-client]). The client picks a strategy
([backlogrequester.cpp][q-backlogreq], [backlogsettings.cpp][q-backlogsettings]):

| Strategy | What it fetches at connect | Default |
|---|---|---|
| AsNeeded (default since 0.13) | nothing, if the core has `BufferActivitySync` | |
| Fixed | N lines per buffer | 500 |
| GlobalUnread | unread lines across all buffers | 5000 + 100 |
| PerBufferUnread | unread lines per buffer | 200 + 50 |

Scrolling up asks for 200 lines older than the oldest loaded id
([messagemodel.cpp][q-messagemodel]).

**Several clients.** `BufferSyncer` keeps `lastSeenMsg`, `markerLines`,
`activities` and `highlightCounts` per buffer ([buffersyncer.h][q-buffersyncer-h]).
The core moves last-seen only forward and then syncs it to all clients
([buffersyncer.cpp][q-buffersyncer]). Activity and highlights moved to the
core in 0.13: "Handle buffer activity, highlights, ignore rules core-side"
([ChangeLog][q-changelog]).

**Versioning.** See [Protocol versioning](#protocol-versioning).

**Regrets.** The 0.14 ChangeLog lists "Make backlog fetch more efficient,
allow for fetch-on-demand" and "Make syncing and other aspects of the
core/client protocol more efficient" ([ChangeLog][q-changelog]). Moving unread
state to the core (0.13) let clients stop pulling backlog for every buffer
only to compute it. The Quassel bug tracker had an expired TLS certificate on
2026-11-29, so reports of slow first syncs there could not be read and are
not used here.

**For honk:** unread state on the server, and a client that fetches Lines on
demand, are what Quassel moved toward after years. Start there.

### WeeChat relay

WeeChat has two relay protocols.

**The `api` protocol (WeeChat 4.3 and newer).** It is HTTP REST plus a
WebSocket ([relay api docs][weechat-api]). The resources are
`POST /api/handshake`, `GET /api/version`,
`GET /api/buffers[/{id|name}][/lines|/nicks]`, `GET /api/hotlist`,
`POST /api/input`, `POST /api/completion`, `POST /api/ping`, and
`POST /api/sync`, which works only on the WebSocket. On the WebSocket a request
is `{request, body, request_id}`, and pushed events have `code: 0`,
`event_name` (`buffer_line_added`, `buffer_opened`, `nicklist_*`, `upgrade`,
`quit` ...) and `buffer_id`. The docs say to send the first two requests as
one array "so that no events are missed":

```json
[
    {
        "request": "GET /api/buffers?lines=-1000&nicks=true&colors=weechat",
        "request_id": "initial_sync"
    },
    {
        "request": "POST /api/sync",
        "body": {
            "colors": "weechat"
        }
    }
]
```

`lines=-N` returns the newest N Lines ([relay api, lines][weechat-api-lines]).
There is no "Lines before id X" parameter in the list, so a client that wants
older Lines asks again with a bigger N (this is our reading of the parameter
list; the docs do not say it). Each buffer carries `last_read_line_id` and
`first_line_not_read` ([relay-api-msg.c][weechat-api-msg]).

`/remote` makes WeeChat a client of another WeeChat over this protocol. It
asks `GET /api/version` first and disconnects unless the API versions match
exactly, then loads `relay.api.remote_get_lines` (default 1000) Lines per
buffer ([relay-remote-event.c][weechat-remote-event]). The user guide says it
is "highly recommended to use exactly the same WeeChat version"
([user guide, api protocol][weechat-user-api]).

**The older `weechat` binary protocol.** Commands go to the relay as text
lines, answers come back as binary messages with a length, a compression byte
(none, zlib, zstd) and typed objects. Clients walk WeeChat's internal C
structures with "hdata" paths that contain raw pointers, such as
`hdata buffer:gui_buffers(*) number,full_name`. `sync` and `desync` choose
which buffers send updates, and `_nicklist_diff` sends nicklist changes
([weechat protocol docs][weechat-proto]).

**Glowing Bear** (a web client for the binary protocol) fetches one screen
plus 10 Lines when you first open a buffer, and on scroll asks again for at
least twice as many Lines and replaces them all ([glowingbear.js][gb-glowingbear],
[connection.js][gb-connection]). The protocol never pushes hotlist (unread)
changes, so Glowing Bear polls the hotlist every 60 s and guesses the read
position as `lines.length - 1 - unreadSum` ([connection.js][gb-connection],
[handlers.js][gb-handlers]).

**Regrets.** The spec of the `api` protocol, by WeeChat's author, gives the
reasons for a new protocol: the old one is a "custom binary protocol that is
complicated to implement in a client" and "exposes internal structures with
pointers, which is unsafe" ([WeeChat spec 2023-005][weechat-spec]). He plans
that it will in the long term replace the `weechat` protocol
([WeeChat blog, 2024-05-19][weechat-blog]). A Glowing Bear maintainer wrote:
"Sadly the hotlist syncing is one-way ... the relay protocol does not allow for
the other direction" ([glowing-bear #337][gb-337]).

**For honk:** JSON over a WebSocket, with no internal pointers on the wire, a
version request first, read state pushed (not polled), and Lines per Buffer
chosen by the client.

### Neovim remote UI

Links pinned to neovim `ca37970`.

**How sync works.** A UI calls `nvim_ui_attach(width, height, options)`, the
"Entry point of all UI clients" ([api.txt, nvim_ui_attach][nvim-ui-attach]).
Updates come as `redraw` notifications that hold a batch of events, and "The
user should only see the final state (when "flush" is sent)"
([ui protocol][nvim-ui-protocol]). On attach, the server sends every option,
every highlight definition, and a full redraw; for a multigrid UI it marks
every window grid invalid, with the comment "Resend window grids; the new UI
has never seen their contents" ([ui.c][nvim-ui-c]).

**Several UIs.** "If multiple UI clients are attached, the global screen
dimensions degrade to the smallest client. E.g. if client A requests 80x40 but
client B requests 200x100, the global screen has size 80x40"
([nvim_ui_attach][nvim-ui-attach]). Features are the intersection: "the
active capabilities are the intersection of those requested", unless a UI sets
`override` ([ui-override][nvim-ui-override]). The code takes the `MIN` of all
sizes and ANDs the extensions, with at most 16 UIs ([ui.c][nvim-ui-c]).

**Lifecycle.** `nvim --listen {addr}` sets the server address, `--headless`
starts "without UI, and do not wait for nvim_ui_attach", and
`nvim --remote-ui --server {addr}` shows a running server's UI in the terminal
([starting.txt][nvim-starting], [remote.txt][nvim-remote]). The default
address is `<runtime dir>/nvim.<pid>.<n>`, where the runtime dir is
`$XDG_RUNTIME_DIR`, or a temp dir from `$TMPDIR`, `/tmp`, `.`, `~`
([server.c][nvim-server-c], [stdpaths.c][nvim-stdpaths]). That temp dir is
`nvim.<user>`, created 0700 and checked with
`bool valid = isdir && owned && 0700 == (perm & 0777);` ([fileio.c][nvim-fileio]).

**Versioning.** `nvim_get_api_info` gives `api_level`, `api_compatible` and the
`since` of each function and event. The API contract says new functions and
events "are OPTIONAL: old clients may ignore them", and "Event parameters
will not be removed or reordered" ([api-contract][nvim-api-contract]). UIs
"must be prepared to ignore such extensions" ([ui protocol][nvim-ui-protocol]).

**Regrets.** "Multihead: multiple linked clients (like Emacs frames)" has been
open since 2015 ([#2161][nvim-2161]). Since `--remote-ui`, `:quit` "stops the
server for all UIs" ([#42869][nvim-42869]), and plugins cannot tell which UI
acted ([#42870][nvim-42870]). We found no slow-UI policy in the docs.

**For honk:** do not copy "smallest client wins". honk's clients share state,
not a screen, so each client can have its own size. The `:quit` issue is the
same question as honk's `/quit` (see Open decisions).

### tmux

Links pinned to tmux `a228d95`.

**How sync works.** The server is the terminal emulator and redraws the whole
screen for a client that attaches. Control mode (`-C`, `-CC`) is the text
protocol for programs such as iTerm2: each command gets one block between
`%begin` and `%end` (or `%error`), "A notification will never occur inside an
output block", and notifications such as `%output` report changes
([tmux(1), CONTROL MODE][tmux-man-control]). A control client builds its
first state itself with `list-windows`, `list-panes` and `capture-pane`
([Control Mode wiki][tmux-control-wiki]).

**Several clients.** `window-size` is `largest`, `smallest`, `manual` or
`latest`; with `latest`, "tmux uses the size of the client that had the most
recent activity", the default since 3.1 ([window-size][tmux-man-window-size],
[CHANGES][tmux-changes]). Before 2.9 the size was always the smallest client,
shown as dots around the window ([FAQ][tmux-faq]).

**Lifecycle and socket.** The socket is `$TMUX_TMPDIR` (or `/tmp`) +
`tmux-UID/default` ([tmux(1)][tmux-man-L]). `make_label()` creates the
directory with `mkdir(base, S_IRWXU)` and refuses it if
`sb.st_uid != uid || (sb.st_mode & TMUX_SOCK_PERM) != 0`, with "directory %s
has unsafe permissions" ([tmux.c][tmux-c]). The auto-start race is solved in
`client_connect` ([client.c][tmux-client-c]): on `ECONNREFUSED` or `ENOENT`
the client opens `<socket>.lock` with mode 0600, takes `flock(LOCK_EX|LOCK_NB)`
(or waits for it), and connects again:

```c
/*
 * Always retry at least once, even if we got the lock,
 * because another client could have taken the lock,
 * started the server and released the lock between our
 * connect() and flock().
 */
locked = 1;
goto retry;
```

Only the client that holds the lock unlinks a stale socket and starts the
server. If the socket file is deleted, `SIGUSR1` makes the server create it
again ([server.c][tmux-server-c]).

**Security.** The server reads `getpeereid()` for each connection
([proc.c][tmux-proc-c]) and checks an access list that by default holds root
and the owner ([server-acl.c][tmux-server-acl]). `server-access` (3.3) adds
other users, but "File system permissions must still be configured manually"
([CHANGES][tmux-changes]).

**Flow control (backpressure).** A control client that falls behind is
handled in `control.c` ([control.c][tmux-control-c]):

- Without flow control, a client whose oldest unsent output is 300 s old is
  disconnected with "too far behind" (`CONTROL_MAXIMUM_AGE 300000`).
- With `refresh-client -f pause-after=30`, tmux pauses that pane for that
  client instead, throws its queued output away, and sends `%pause`. The
  client asks for more with `refresh-client -A '%0:continue'`, gets
  `%continue`, and must redraw the pane itself, "for example using
  capture-pane" ([Control Mode wiki, flow control][tmux-control-flow]):

```
refresh-client -f pause-after=30
%pause %0
refresh-client -A '%0:continue'
%continue %0
%extended-output %0 1234 : abcdef
```

**Versioning.** `#define PROTOCOL_VERSION 8`. A different version gets
"protocol version mismatch (client %d, server %u)"; there is no negotiation
([tmux-protocol.h][tmux-protocol-h], [client.c][tmux-client-c]).

**Regrets.** Clients of different sizes under `latest` could crash the server
with "fatal: tty_clamp_area: y too big" ([#5268][tmux-5268]), and `latest`
does not resize when one of three clients detaches ([#2657][tmux-2657]).

**For honk:** take the socket directory check, the lock file plus "retry
once even with the lock", unlink only under the lock, and "drop the backlog,
then let the client fetch a fresh state" for slow clients.

### Emacs daemon and emacsclient

Links pinned to emacs-mirror `59f0506`.

- **No shared screen.** Each `emacsclient -c` or `-t` opens its own frame over
  shared buffers ([emacsclient Options][emacs-client-options]). In a daemon,
  "C-x C-c never kills Emacs. To kill a daemon session, type M-x kill-emacs"
  ([misc.texi][emacs-misc]).
- **Auto-start.** `emacsclient -a ""`: "if command is the empty string, then
  emacsclient starts Emacs in daemon mode (as emacs --daemon) and then tries
  connecting again" ([emacsclient Options][emacs-client-options]). The code
  forks, runs `emacs --daemon`, waits for it, and retries; it has no lock file
  ([emacsclient.c][emacs-client-c]). What happens when two clients race was
  not checked.
- **Socket directory.** `$XDG_RUNTIME_DIR/emacs`, else `emacs<uid>` under
  `$TMPDIR` or `/tmp` ([server.el][emacs-server-el]); the XDG default came in
  27.1 ([NEWS.27][emacs-news27]). On macOS, emacsclient uses
  `confstr(_CS_DARWIN_USER_TEMP_DIR)` when `TMPDIR` is unset
  ([emacsclient.c][emacs-client-c]). `server-ensure-safe-dir` checks that
  "there's no symlink involved", "it's owned by us", and "it's not
  readable/writable by anybody else" ([server.el][emacs-server-el]).
- **systemd.** `--fg-daemon` (26.1) runs without forking "for modern init
  systems such as systemd" ([NEWS.26][emacs-news26]). `etc/emacs.service`
  uses `Type=notify` and `ExecStart=emacs --fg-daemon`
  ([emacs.service][emacs-service]). Socket activation is supported, with an
  example unit that sets `DirectoryMode=0700` ([Emacs Server][emacs-server]).
- **Regret.** The move to `$XDG_RUNTIME_DIR` broke clients whose environment
  differs (after `sudo` or `ssh`). emacsclient now prints "Should
  XDG_RUNTIME_DIR='%s' be in the environment?"
  ([emacsclient.c][emacs-client-c]).

**For honk:** `-a ""` is the model for "plain `honk` starts a server", and
the XDG regret says: the client and the server must compute the same socket
path, so print the path in every "cannot connect" message.

### The Lounge

**Initial state.** The server owns all state. Every socket of a user joins a
Socket.IO room named after the user, and `client.emit()` sends to all of them
([client.ts][tl-client], [server.ts][tl-server]). The first message is `init`:

```ts
socket.emit("init", { active: openChannel,
  networks: client.networks.map((network) => network.getFilteredClone(openChannel, lastMessage)),
  token: tokenToSend });
```

`getFilteredClone` sends the last 100 messages of the open channel and exactly
1 message of every other channel, with `totalMessages`, `firstUnread`,
`unread` and `highlight` ([chan.ts][tl-chan]):

```ts
const messagesToSend = lastActiveChannel === true || this.id === lastActiveChannel ? 100 : 1;
```

**History.** The client sends `more {target, lastId, condensed}` and gets the
100 messages before `lastId`, from memory only. Only the asking socket gets
the answer. Each channel keeps at most `maxHistory` messages (default 10000)
([client.ts][tl-client], [config.js][tl-config]).

**Per-client state.** For each socket the server keeps
`attachedClients[socketId] = {token, openChannel}`, and one shared
`lastActiveChannel` where a new socket starts ([client.ts][tl-client]).

**Read state.** `unread`, `highlight` and `firstUnread` are one value per
channel, shared by all clients. A new message does not raise them if any
attached client has the channel open, and the counts go with every `msg` to
every client ([chan.ts][tl-chan]):

```ts
const isOpen = _.find(client.attachedClients, {openChannel: chanId}) !== undefined;
...
client.emit("msg", {chan: chanId, msg, unread: this.unread, highlight: this.highlight});
```

When a client sends `open <chanId>`, the server sets the counts to 0, moves
`firstUnread` to the last message, and sends `open <id>` to all sockets of the
user ([client.ts][tl-client]). The browser ignores the counts in `msg` for its
own active channel, because they "may increase on the server before it
processes channel open event from this client" ([msg.ts][tl-msg]). There is no
focus check on the server: having a channel open counts as read.

**Reconnect.** The browser sends `auth:perform` with `lastMessage`, the
highest message id it holds. Message ids come from one counter per user
(`msg.id = client.idMsg++`), so each channel can send
`messages.filter(m => m.id > lastMessage).slice(-100)`. This replaced sending
1 message per channel, which left gaps ([auth.ts][tl-auth], [chan.ts][tl-chan],
[#1883][tl-1883]).

**Notifications.** Web push uses VAPID keys kept in `vapid.json`. A push goes
only to a session with no attached socket right now, only for a highlight in an
unmuted channel, and only for a message less than 15 minutes old
([webpush.ts][tl-webpush], [message.ts][tl-message]). In the browser, a
notification shows when `!document.hasFocus()` or the message is for another
channel ([msg.ts][tl-msg]).

**Regrets (open issues).**

- [#3358][tl-3358]: "Sync unread counters after client reconnect". A channel
  you click while the client reconnects is never reported, and the old count
  comes back.
- [#4460][tl-4460]: when one device opens a new query, idle devices switch to
  it too, and the badges break.
- [#4284][tl-4284] and [#4285][tl-4285]: the server crashes at start or slows
  down with many users and channels, since all history is in memory.
- [#849][tl-849]: users want to jump back to the first unread message, and the
  issue mentions "performance issues of loading a bajillion lines".

**For honk:** take the shape (one counter for resume, counts on the server,
the open Buffer per client, Lines only for what is on screen). Do not take
"open means read" without presence: honk already knows better.

### soju, `draft/read-marker` and `draft/chathistory`

**The read-marker spec** ([IRCv3 read-marker][ircv3-read-marker]):

- `MARKREAD <target> [timestamp=YYYY-MM-DDThh:mm:ss.sssZ | *]`. With a
  timestamp the client sets the marker, and the server MUST answer with a
  MARKREAD. If the client's time is older than the stored one, the answer
  holds the stored one.
- "after the last read timestamp of a target changes, the server SHOULD send
  a MARKREAD command for that target to all the clients of the user."
- "The last read timestamp of a target MUST only ever increase."
- Clients use events "when the focus shifts to their window or activity, when
  the messages are scrolled, when the user is idle", and "should not assume
  that any message appended to the buffer is being read ... especially when
  the window does not have the focus or is not visible."

```
[s] @time=2019-01-04T14:33:26.123Z :nick!ident@host PRIVMSG #channel :message
[c] MARKREAD #channel timestamp=2019-01-04T14:33:26.123Z
[s] :irc.host MARKREAD #channel timestamp=2019-01-04T14:33:26.123Z
```

The marker carries no count. Each client computes its unread state from the
Lines it has and the timestamp.

**soju.** One row per network and target:
`ReadReceipt (id, network, target, timestamp, UNIQUE(network, target))`
([sqlite_migrations.go][soju-migrations]). A future timestamp is clamped to
now, the row is stored only when the time moves forward, and then every
client on that network gets the new value; if it did not move, only the
sender gets an answer ([downstream.go][soju-downstream]). Clients with
`draft/chathistory` get no automatic replay and pull History themselves, with
at most 1000 Lines per `CHATHISTORY` ([downstream.go][soju-downstream]).

**soju's push.** For a highlight or a DM, soju waits 5 seconds, reads the read
marker again, and skips the push if the marker already covers the message. It
does not check whether a client is connected. When the marker later moves
past a pushed target, it sends a push with the MARKREAD, so phones can remove
the notification ([upstream.go][soju-upstream], [downstream.go][soju-downstream]).

**gamja** (the web client by soju's author) sends MARKREAD when you switch to
a buffer, on window focus, when a new message lands in the active buffer and
`document.hasFocus()` is true, and after loading scrollback
([gamja app.js][gamja-app]). The focus code has a TODO "only do this if
scrolled at the bottom".

**Chathistory** ([IRCv3 chathistory][ircv3-chathistory]): `LATEST`, `BEFORE`,
`AFTER`, `AROUND`, `BETWEEN` and `TARGETS`, with `timestamp=` or `msgid=`
references, answered in a `chathistory` batch. The reconnect recipe is
`TARGETS` over the time you were away, then `LATEST` or `BETWEEN` per target,
with de-duplication by msgid. honk already does this against soju
(`src/irc/missed.ts`, `src/irc/history.ts`).

**Regrets.** We did not search the soju or gamja issue trackers. The only gaps
found are code TODOs: MARKREAD has no msgid form in soju, and gamja's focus
rule ignores the scroll position.

**For honk:** this is the model for read markers. honk's server becomes one
more "client of the user" to the Bouncer, and honk's own clients get the same
rule one level down: a marker per Buffer that only moves forward, moved only
while someone reads.

### Matrix `/sync` (optional)

- `GET /sync` without `since` returns recent events and state per room, and
  `next_batch`. The client long-polls with `since=<next_batch>`. When too many
  events came, a room's timeline is `"limited": true` with a `prev_batch`
  token, and the client fills the gap with `/messages`
  ([Matrix spec, syncing][matrix-sync]).
- Two markers: the read receipt (`m.read`, or `m.read.private`), sent only
  when the user really saw the event ("Simply receiving an event does not
  provide enough certainty"), and the fully-read marker (`m.fully_read`), the
  end of what the user has surely read ([receipts][matrix-receipts],
  [fully read markers][matrix-fully-read]).
- The server computes the counts: "Servers MUST include the number of unread
  notifications in a client's /sync stream"
  ([receiving notifications][matrix-notifications]).
- Regret: MSC4186 (Simplified Sliding Sync) says "/sync ... scales badly as the
  number of rooms on an account increases ... On large accounts with thousands
  of rooms, the initial sync operation can take tens of minutes". Its goal:
  "Sync time should be independent of the number of rooms you are in"
  ([MSC4186][msc4186]).

**For honk:** `limited` plus a cursor is the right shape for "only the last N
Lines". honk has tens of Buffers, not thousands, so a room-list window is not
needed.

## State sync design

### Snapshot, then changes

Every system above starts with a full state and then sends changes:

| System | First message | Changes |
|---|---|---|
| Quassel | `InitData` per object | `Sync` calls per object |
| WeeChat `api` | REST `GET /api/buffers?lines=-N` | events on the WebSocket after `sync` |
| Neovim | a full redraw on attach | `redraw` batches |
| tmux control mode | (the client asks with commands) | `%output`, `%window-add`, ... |
| The Lounge | `init` | `msg`, `open`, `names`, ... |
| Matrix | `/sync` without `since` | `/sync?since=next_batch` |

**Recommendation for honk:** the server sends one `welcome` with a snapshot,
then `patch` messages. A patch holds all the changes of one `flush()`, so one
socket read (or one big **History** batch) is one patch, as it is one render
today.

### Building patches from snapshots

The server subscribes to the manager like the UI does. At each flush it
compares the new snapshot with the last one it sent:

```ts
// Runs after each flush. prev and next are StoreSnapshots.
function diff(prev: StoreSnapshot, next: StoreSnapshot): Op[] {
  const ops: Op[] = [];
  for (const server of next.servers) {
    const old = prev.servers.find((s) => s.id === server.id);
    if (!old) { ops.push({ op: "server-add", server: wireServer(server, LINES_AT_ATTACH) }); continue; }
    const fields = changedServerFields(old, server); // status, nick, reconnectInfo, offline, bufferOrder...
    if (fields) ops.push({ op: "server", id: server.id, set: fields });
    if (old.buffers === server.buffers) continue; // no Buffer changed
    for (const [name, buf] of Object.entries(server.buffers)) {
      const was = old.buffers[name];
      if (was === buf) continue; // same object: unchanged
      ops.push(...bufferOps(server.id, was, buf));
    }
    for (const name of Object.keys(old.buffers)) {
      if (!(name in server.buffers)) ops.push({ op: "buffer-remove", server: server.id, buffer: name });
    }
  }
  // servers removed, update notice...
  return ops;
}
```

`bufferOps` compares the two `messages` arrays:

- The common case: the old array is a prefix of the new one, maybe with some
  oldest Lines trimmed. That is an `add` of the new Lines and a `trim` count.
- History in the middle, a Line moved by `placeOwnLine`, or a changed Line
  (an Echo that confirms delivery, a msgid given later, a Redacted line): send
  the changed Lines by id with `replace`, the new ones with `add` and a
  `before` id.
- When the change is too big to describe (say more than half the Lines), send
  the whole Buffer again. This keeps `bufferOps` simple and always correct.

The test for this is easy and strong: for every fakeircd transcript in the
test suite, apply each patch to the previous client state and check that the
result equals the server snapshot.

### Lines per Buffer at attach (lazy scrollback)

- The Lounge: 100 messages for the open channel, 1 for the rest, then `more`
  for 100 older ones (see Prior art).
- WeeChat `api`: the client asks `lines=-N` per request.
- Matrix: `room.timeline.limit` in the filter, and `limited: true` with
  `prev_batch` when there were more.

**Recommendation:** the client says how many Lines per Buffer it wants in
`hello` (TUI: 200, the size of a scrollback page today; web on a phone: 50).
Each Buffer in the snapshot says whether there is more, as Matrix does:

```json
{ "name": "#honk", "kind": "channel", "unread": 3, "hasMention": false,
  "firstUnreadId": "8120", "more": true, "lines": [ ... last 200 ... ] }
```

`loadOlder` becomes a request. The server answers from the Buffer in memory
first, then from the Log, with the same `before` cursor the Log uses today
(`src/log/scrollback.ts`).

One trap: the UI must show the "new messages" divider at `firstUnreadId`. If
that Line is older than the Lines sent, the client cannot show it.
**Recommendation:** always send at least the Lines from `firstUnreadId` on, up
to a cap (500), and say `more: true` if the cap cut them.

### Sequence numbers and resync

- The server numbers each patch: `seq` grows by 1 per patch, per server run.
- The server has a `session` id, new at each start. A client that comes back
  says `{"resume": {"session": "...", "seq": 4812}}`.
- The server keeps the last patches in a ring (for example 2000 patches or
  8 MiB, whichever is smaller). If the session matches and `seq + 1` is still
  in the ring, it sends the missed patches. If not, it sends a full `welcome`.

A full resync costs 1 to 10 ms on the server (see Measurements). So the ring
is an optimization for a phone that drops for a few seconds. It is not needed
for the first version.

The Lounge's history shows why the resume point must cover all Buffers: it
once sent one message per channel on reconnect and lost Lines, and now sends
everything newer than `lastMessage`, a per-user id ([The Lounge #1883][tl-1883]).
A single `seq` per server run gives honk the same property.

### Slow clients and backpressure

Options, from what others do:

- **Drop:** never right for honk. A dropped patch leaves the client wrong
  until the next resync, and Bun drops silently at `backpressureLimit` (see
  Measurements).
- **Coalesce:** tmux control mode pauses a pane's output for a slow client
  and the client asks to continue (see Prior art). For honk, the cheap form
  is: while a client is behind, stop sending patches; when it drains, send a
  fresh `welcome` if it missed more than a few patches.
- **Disconnect:** Bun's `closeOnBackpressureLimit`. Good as the last guard.

**Recommendation:**

```ts
// Per client. send() returns -1 (queued, backpressure), 0 (dropped), or bytes.
function deliver(client: Client, patch: Patch): void {
  if (client.behind) { client.missed++; return; }
  const status = client.ws.send(JSON.stringify(patch));
  if (status === -1) client.behind = true;
  if (status === 0) client.ws.close(4001, "behind"); // never leave a hole
}
// websocket.drain(ws): the queue is written.
function onDrain(client: Client): void {
  if (!client.behind) return;
  client.behind = false;
  if (client.missed > 0) sendWelcome(client); // a fresh snapshot, not old patches
  client.missed = 0;
}
```

Set `backpressureLimit` to a few MiB and `closeOnBackpressureLimit: true`, so
a client that never reads cannot grow the server's memory.

### Large events

- **A netsplit of 2000 users.** The protocol layer gives the manager 2000 QUIT
  events in one socket read, and the manager makes one snapshot (ADR 0005:
  about 40 ms in-process, #204). That is one patch: 2000 quit Lines in each
  channel where the users were (328 KiB per channel in the measurement), plus a
  new user list. **Recommendation:** send a user list as a whole when it
  changes (2000 users is about 75 KiB, from the measurement of 20 such lists)
  and send Lines as they are. Do not
  invent a special netsplit message: the UI already folds the run (Folded
  run). If this turns out to be too big for phones, send Event Lines only for
  the Buffers a client shows, and a count for the rest.
- **A big History batch** (up to 10,000 Lines in a batch, see THREAT_MODEL.md)
  is also one flush and one patch. For a Buffer that the client did not ask
  Lines for (it only has the last 50), the server sends only the new last Lines
  and `more: true`, not the whole batch.

### Dates and private fields on the wire

**Recommendation:** send times as epoch milliseconds (`"ts": 1795000000123`),
and turn them back into `Date` in `RemoteStore`, so the UI code does not
change. Never send `ServerConfig`: send a `WireServer` with the fields the UI
shows (`host`, `port`, `tls`, `nick`, `autoConnect`) and no `password`,
`serverPassword` or SASL fields.

## Per-viewer state and read markers

### What belongs where

| State | Where | Why |
|---|---|---|
| Active Buffer | client | Two clients show two Buffers. The Lounge keeps `openChannel` per socket. |
| Focus, last input ("present") | client, reported to the server | The server needs it for read markers and notifications. |
| Scroll position, Context view, search hit | client | Pure view state. |
| Input draft, input history | client | Typing on the phone must not change the desk. |
| Theme, mouse, glyphs, nick column, timestamps | client | A browser and a terminal need different ones. |
| Sidebar and nicklist open | client | View state. |
| Recent Omnibox actions | client (TUI keeps `state.json`) | Ranks a client's own Omnibox. |
| Unread count, `hasMention`, `firstUnreadId` | server | Shared by all clients, as in The Lounge and soju. |
| Read markers (MARKREAD) | server (and the Bouncer) | One per target, only moves forward. |
| Open Buffers, open DMs, Buffer order | server | The same list on every client. |
| Offline time, delivery state of a Line | server | Facts about the connection. |
| Update notice | server, plus each client's own version | See Protocol versioning. |

### How read markers move with two clients

The two models:

- **The Lounge:** a channel counts as read while any client has it open. A
  new message does not raise the count if any attached client has the channel
  open, and `open` resets the counts and is sent to all clients
  ([chan.ts][tl-chan], [client.ts][tl-client]). There is no focus check on the
  server, so a browser tab left open on a channel keeps it "read" forever.
- **IRCv3 `draft/read-marker` (soju):** one timestamp per target that "MUST
  only ever increase". The server sends the new value to all clients of the
  user. Clients should not assume that a message appended to the buffer is
  read when the window has no focus ([read-marker spec][ircv3-read-marker]).
  soju stores one row per network and target and broadcasts only when the
  value moved forward ([soju downstream.go][soju-downstream]).

honk already follows the second model inside one process: it sends MARKREAD
only while you are reading, and only forward. **Recommendation:** keep that
rule and make it per client:

- Each client sends `view` when it shows a Buffer, and `presence` when its
  user becomes present or away (focus, blur, input, 2 minutes without input).
- The server's tracker asks "is any present client showing this Buffer?"
  where it asks `isActive && isReading()` today. The `seen` flag of a Mention
  uses the same question.
- A Buffer is marked read (badge cleared, MARKREAD sent) when one present
  client has shown it for 1 s, or when a present client leaves it after
  reading it for 1 s, as today.
- The marker never moves back. If the desk reads `#rust` and the phone shows
  `#honk`, both move forward on their own Buffers. Nothing a client does can
  make a Buffer unread again.

Example: you read `#honk` on the phone at 10:00, while the TUI at the desk
shows `#rust` and has had no input for 20 minutes (not present).

```
phone -> server  {"t":"view","server":"libera","buffer":"#honk"}
phone -> server  {"t":"presence","present":true}
                 ... 1 s later, the server marks #honk read ...
server -> IRC    MARKREAD #honk timestamp=2026-11-29T10:00:03.120Z
server -> all    {"t":"patch","seq":5120,"ops":[{"op":"buffer","server":"libera","buffer":"#honk","set":{"unread":0,"hasMention":false}}]}
```

New Lines in `#rust` still count as unread, because the desk is not present.

## Daemon lifecycle

### Where the socket goes

- The XDG spec says `$XDG_RUNTIME_DIR` "MUST be owned by the user", its mode
  "MUST be 0700", files in it "MUST not survive reboot", and "If
  $XDG_RUNTIME_DIR is not set applications should fall back to a replacement
  directory with similar capabilities and print a warning message"
  ([XDG Base Directory spec][xdg-basedir]).
- macOS has no `$XDG_RUNTIME_DIR` (it is unset on this Mac). Apple's
  per-user temp dir, `confstr(_CS_DARWIN_USER_TEMP_DIR)`, "is created with
  access permissions of 0700", and "files in this location may be cleaned
  (removed) by the system if they are not accessed in 3 days"
  ([confstr(3)][apple-confstr]). `$TMPDIR` points there. Whether the cleanup
  removes a socket file of a live server was not checked; tmux's `SIGUSR1`
  exists for a socket that disappeared.
- tmux uses `$TMUX_TMPDIR` or `/tmp`, then `tmux-UID`; Neovim and Emacs use
  `$XDG_RUNTIME_DIR` first and a temp dir after (see Prior art).

**Recommendation:**

```ts
function socketDir(env = process.env): string {
  const uid = process.getuid!();
  if (env.HONK_RUNTIME_DIR) return env.HONK_RUNTIME_DIR;
  if (env.XDG_RUNTIME_DIR) return join(env.XDG_RUNTIME_DIR, "honk");
  if (process.platform === "darwin" && env.TMPDIR) return join(env.TMPDIR, `honk-${uid}`);
  return `/tmp/honk-${uid}`;
}
// macOS here: /var/folders/7t/.../T/honk-501/honk.sock (67 bytes)
// Linux:      /run/user/1000/honk/honk.sock
```

If the server recreates the socket when the file is gone (checked once a
minute), the macOS cleanup cannot strand it.

### Start, and the race between two clients

Two clients that start at the same time both see "no server", and both start
one. Without a lock, this can go wrong: client A finds a stale socket,
unlinks it and binds; client B, a moment later, also saw the stale file, and
unlinks the socket A just bound. A's server now runs with no socket file.

tmux's answer (see Prior art) is a lock file and one more connect after the
lock is taken. For honk, the lock belongs to the server, not the client,
because the server must keep it for its whole life anyway (it is the only
Log writer):

```
client:  connect(honk.sock)
           ok              -> attach
           ENOENT/ECONNREFUSED -> spawn "honk serve --background", then retry
                              connect every 50 ms for 5 s
server:  flock(honk.lock, LOCK_EX|LOCK_NB)
           fails           -> another server runs or starts: exit 0
           ok              -> if honk.sock exists and connect gets ECONNREFUSED: unlink it
                              bind honk.sock (umask 077), keep the lock until exit
```

Measured: `flock` through `bun:ffi` works and is released on `SIGKILL`;
`Bun.listen` and `Bun.serve` fail with `EADDRINUSE` on a stale file, so the
unlink is needed; and a live server's path cannot be taken.

### Stop

- `honk serve --stop`: a `shutdown` call on the socket.
- `SIGTERM`, `SIGINT`, `SIGHUP`: the same path. QUIT to each IRC server,
  close the Log (it writes the waiting Lines, as `log.close()` does on exit
  today), tell clients `bye`, then `server.stop(true)`, which closes
  WebSockets with 1001 and removes the socket file
  ([Bun WebSockets][bun-ws], measured).
- A crash leaves the socket file. The next server removes it under the lock.

### Running under launchd and systemd

- launchd: per-user agents live in the `LaunchAgents` folder of the user's
  `Library` folder. A job "must not daemonize", because then "launchd thinks
  your process has died". Use `StandardOutPath` and `StandardErrorPath`
  instead of sending output to `/dev/null`. `KeepAlive` means the job "needs
  to be running at all times" ([Apple, Creating launchd Jobs][apple-launchd]).
- systemd: a user unit with `ExecStart=honk serve --foreground`, like Emacs's
  `--fg-daemon` unit. Socket activation passes the socket as fd 3 with
  `LISTEN_FDS` and `LISTEN_PID` ([sd_listen_fds(3)][sd-listen-fds]). Bun's
  `Bun.listen` and `Bun.serve` cannot adopt a listening fd; `node:net`
  `server.listen({ fd })` is listed as supported
  ([Bun Node.js compatibility][bun-node-compat]). Not tested, and not needed
  for a first version.

So `honk serve` needs two modes: `--foreground` (for launchd, systemd and
debugging: logs to stderr) and `--background` (when a client starts it: it
detaches with `Bun.spawn({ detached: true })` and logs to a file).

### Logging with no terminal

Today problems go to `*status` (`addAppNotice`). That keeps working: the
server's `*status` is shared by all clients. What has no `*status` (the
server cannot bind, the lock, a crash) goes to
`$XDG_STATE_HOME/honk/serve.log` (0600). The client prints the path when it
cannot attach:

```
honk: could not start honk serve. See ~/.local/state/honk/serve.log
honk: socket /var/folders/7t/.../T/honk-501/honk.sock
```

## Protocol versioning

### What the others do

- **Quassel:** a binary handshake picks a protocol (Legacy or DataStream).
  Since 0.13, features are a list of strings, "serialized as strings, so order
  does not matter ... do not rename existing enum values". Each side keeps
  feature names it does not know and logs them, and the client checks single
  features at runtime, for example asking for 500 Lines per buffer only when
  the core lacks `BufferActivitySync` ([quassel.h][q-quassel-h],
  [clientauthhandler.cpp][q-clientauth], [backlogrequester.cpp][q-backlogreq]).
- **WeeChat `api`:** a semantic version of the API (`relay_api_version`),
  separate from the WeeChat version, and no feature list. `/remote` refuses
  to connect unless the API versions are exactly the same
  ([relay api versioning][weechat-api-versioning],
  [relay-remote-event.c][weechat-remote-event]).
- **Glowing Bear** finds an old WeeChat by a 2-second timeout, because WeeChat
  2.8 and older ignore the `handshake` command ([connection.js][gb-connection]).
  This is what happens when the first message has no version.
- **Neovim:** "versionless evolution". `api_level` and `api_compatible`
  describe the API, new functions and events are optional for old clients,
  and parameters are only added, never removed or reordered
  ([api-contract][nvim-api-contract]).
- **tmux:** one integer, `PROTOCOL_VERSION 8`, which must match exactly
  ([tmux-protocol.h][tmux-protocol-h]). After a tmux upgrade, a new client
  cannot attach to the old server until it is restarted.

### The `honk upgrade` case

`honk upgrade` replaces the binary on disk (`src/upgrade.ts`). A running
`honk serve` keeps running the old code. The next `honk` is the new code, and
it attaches to the old server.

Three cases:

1. Same protocol version. Everything works. The client shows in the status bar
   that the server runs an older honk, and how to restart it.
2. The client knows the server's older protocol too. It speaks the old one and
   leaves out the features the server does not list.
3. The client does not know the server's protocol. The client says so and
   offers to restart the server, which drops the IRC connections for a few
   seconds.

```
honk 0.4.0 cannot talk to the running honk serve 0.2.3 (protocol 1, needs 2).
Restart it now? This reconnects to your 3 servers. [y/N]
```

**Recommendation:**

- `hello` carries `protocol` (an integer that changes only on a breaking
  change), `version` (the honk version), and `features` (a list of strings).
  The server answers with its own three, and the set of features both sides
  have is what the connection uses.
- The server keeps support for the previous protocol number for at least one
  minor release, so case 2 is the usual one.
- Add features only as new strings, never by changing the meaning of an old
  one (Quassel's rule).
- `honk serve --restart` (or `honk upgrade` itself, with a question) stops the
  old server cleanly and starts the new one. A restart loses the **Offline
  time** list and the in-memory Lines that are not in the Log, so the server
  writes the Log before it exits, as today.

Example of a version that the server does not support:

```json
{"t": "hello", "protocol": 3, "version": "0.5.0", "features": ["lines.ms", "presence"]}
{"t": "error", "code": "protocol", "message": "honk serve 0.4.1 speaks protocol 1 and 2", "protocols": [1, 2], "version": "0.4.1"}
```

## Security

### The Unix socket

- On Linux, "connecting to a stream socket object requires write permission on
  that socket", but "Portable programs should not rely on this feature for
  security", and on some systems (older BSDs) socket permissions are ignored
  ([unix(7)][unix7]). The safe guard is the directory: a 0700 directory owned
  by the user. tmux and Emacs check the owner and mode of their socket
  directory before they use it (see Daemon lifecycle).
- **Recommendation:** create the directory with mode 0700, then check with
  `lstat` that it is a directory (not a symlink), owned by the user's uid, and
  with no group or other bits. Refuse to start otherwise, as tmux does. Bind
  with `process.umask(0o077)`, so the socket is 0700 (measured).
- Peer credentials are a second guard. Bun can read them only on a
  `Bun.listen` socket, through `bun:ffi` (`getpeereid` on macOS, `SO_PEERCRED`
  on Linux). With the recommended `Bun.serve` on the Unix socket, there is no
  fd to ask. **Recommendation:** rely on the directory, as tmux did for years
  before `server-access`. Revisit if honk ever shares a server between users.

### The web UI is a new way in

Today the only remote parties are IRC servers and users. A web listener lets
any web page the user opens, and anyone on the network, try to talk to the
server. A client of the server can do everything the user can: send as the
user, read every DM, read the Log.

The attacks and the guards:

- **Cross-site WebSocket hijacking.** "The same-origin policy doesn't apply to
  WebSocket handshakes." A page on another site can open a socket to
  `ws://127.0.0.1:PORT` and the browser sends the cookies of that origin.
  Bun's docs say to check `Origin` against an allowlist before
  `server.upgrade()` ([Bun WebSockets][bun-ws], [PortSwigger][cswsh]). RFC 6455
  says that without an Origin check, a server "will accept connections from
  anywhere" ([RFC 6455, 4.2.2][rfc6455]). WeeChat has
  `relay.network.websocket_allowed_origins`, but its default `""` allows all
  origins ([WeeChat relay options][weechat-user-relay-options]).
- **DNS rebinding.** A hostile page can make its own name resolve to
  127.0.0.1, so the browser thinks it talks to its own origin. Node.js had
  this bug in its inspector (CVE-2018-7160). The fix was to check the `Host`
  header: a name must be exactly `localhost` or an IP
  ([Node.js March 2018 security release][node-rebind]).
  **Recommendation:** accept only a `Host` of `127.0.0.1:PORT`, `[::1]:PORT`,
  `localhost:PORT`, or the names in a `web.hosts` setting for a reverse proxy.
- **Remote text in the DOM.** The web UI shows nicks, topics and messages from
  anyone on IRC. One cross-site scripting bug is a full takeover of the IRC
  identity. Never use `dangerouslySetInnerHTML`; set a strict
  Content-Security-Policy, as The Lounge does ([The Lounge server.ts][tl-server]).
- **Limit what a client can do.** WeeChat has `relay.network.commands`
  (default `"*,!quit"`) ([WeeChat relay options][weechat-user-relay-options]).
  For honk, `/quit` from the web UI should close the client, not stop the
  server.
- **Off by default.** `honk serve` starts no web listener unless the config
  says `"web": { "listen": "127.0.0.1:8697" }`.
- **Localhost by default.** Reach from a phone goes through a reverse proxy
  or a tunnel (see below), not through a listener on all interfaces.

How the browser proves who it is on the WebSocket:

- The browser `WebSocket` constructor takes only a URL and `protocols`. It
  cannot set an `Authorization` header ([MDN WebSocket()][mdn-ws]).
- WeeChat puts the credentials into a subprotocol:
  `Sec-WebSocket-Protocol: api.weechat, base64url.bearer.authorization.weechat.<base64url>`
  ([WeeChat relay api, authentication][weechat-api-auth]).
- The Lounge sends the token in its first Socket.IO message
  (`auth:perform`) and keeps it in `localStorage`; Socket.IO runs with
  `cookie: false` ([The Lounge server.ts][tl-server], [auth.ts][tl-auth]).
- A cookie goes with the upgrade request on its own, and an `HttpOnly`
  cookie cannot be read by the page's script.

**Recommendation:** an `HttpOnly` session cookie, and on each upgrade check
Host, Origin and the cookie, in that order. The next part says how the
cookie is first given out.

### Remote access from a phone

Most users will want the web UI on their phone, away from home. Then the web
listener is reachable from outside, and login is the main guard. This part
covers how comparable self-hosted apps do it, and what honk should build.

#### How other self-hosted apps do it

| App | How a phone logs in | What the browser keeps | Notes |
|---|---|---|---|
| The Lounge | user name and password once, then a session token | the raw token in `localStorage`; the server keeps only its sha512 | each session is stored with its last use, IP and user agent ([client.ts][tl-client], [init.ts][tl-init]) |
| WeeChat `api` relay | the relay password on every connection, or a hash of it with a timestamp, plus optional TOTP | the client app keeps the password | browsers send it in `Sec-WebSocket-Protocol`; `websocket_allowed_origins` is empty (all allowed) by default ([relay api auth][weechat-api-auth], [relay options][weechat-user-relay-options]) |
| soju with gamja | IRC SASL PLAIN inside the WebSocket, or SASL OAUTHBEARER with an OAuth 2.0 server | with "Remember me", gamja stores the SASL user name and password in `localStorage` | soju allows only the request host as Origin unless `http-origin` lists more; `ws://` without TLS only for `localhost`; proxies only from `accept-proxy-ip` (default: none) ([soju(1)][soju-man], [gamja config][gamja-config], [gamja app.js][gamja-app]) |
| Home Assistant | OAuth 2 authorization code flow (IndieAuth style) | a refresh token, which "expires when it has not been used for 90 days"; revoking it revokes "every access token it ever created" | long-lived tokens are "valid for 10 years"; failed logins can ban an IP (`ip_ban_enabled`, `login_attempts_threshold`); `X-Forwarded-For` only from `trusted_proxies` ([HA auth API][ha-auth-api], [HA http][ha-http]) |
| Jellyfin | Quick Connect: the new device shows "A 6-character code", and you type it on a device that is already signed in | not checked | on by default; an admin can turn it off ([Jellyfin Quick Connect][jellyfin-qc]) |

Two lessons:

- Every app here needs a long-lived session on the phone, and keeps it in
  the browser. The Lounge and gamja use `localStorage`. OWASP says: "Do not
  store session identifiers in local storage as the data is always
  accessible by JavaScript" ([OWASP HTML5 cheat sheet][owasp-html5]).
- Home Assistant's `trusted_networks` provider shows the danger of trusting
  the network: "anyone on your trusted network can log in by selecting a
  username. No password is required" ([HA auth providers][ha-providers]).

#### honk's own login: the main path

**Recommendation:** honk does its own login, with no outside service needed.

1. **Pairing with a one-time code.** `honk serve` (or `/web pair` in the TUI)
   prints a URL with a short code, and a QR code of it:

   ```
   $ honk web pair
   Open https://honk.example.org/pair on your phone and enter: 482-913
   (valid for 5 minutes, one use)
   ```

   The phone opens `/pair`, types the code (or scans the QR code, which fills
   it in), and gives the device a name. The server answers with a session
   cookie. This is Jellyfin's Quick Connect turned around: the trusted device
   is the terminal, which only the user can reach. The code is checked in
   constant time, used once, valid for 5 minutes, and 5 wrong tries end it.
   The code goes in the form body, not in the URL.
2. **Session cookie.** A random 32-byte session id, stored on the server only
   as its SHA-256 (as The Lounge stores only a hash):

   ```
   Set-Cookie: __Host-honk=Q2x1...; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=7776000
   ```

   `HttpOnly` "Forbids JavaScript from accessing the cookie"; `SameSite=Strict`
   sends it "only for requests originating from the same site"; a `__Host-`
   cookie must be `Secure`, have no `Domain`, and have `Path=/`, so it is sent
   only to the host that set it ([MDN Set-Cookie][mdn-set-cookie]). On plain
   `http://localhost`, use the name `honk` without the prefix: MDN says the
   `https:` requirement of `Secure` is ignored for localhost, but the prefix
   needs a secure page. A session that is not used for 90 days ends, as Home
   Assistant's refresh tokens do.
3. **A device list.** Each session keeps a name, when it was made, last use,
   last IP and the user agent. `/web devices` in the TUI lists them and
   revokes one; a revoked session closes its open WebSocket at once (the
   server keeps a map from session to sockets).

   ```
   $ honk web devices
     id  name           last used          from
     1   pixel          2 minutes ago      203.0.113.7
     2   work laptop    3 days ago         198.51.100.4
   $ honk web revoke 2
   ```
4. **Passkeys (WebAuthn), optional.** After pairing, the phone can add a
   passkey, so a new session on that phone needs only a fingerprint. Limits:
   - WebAuthn is exposed only "to callers in secure contexts", and an RP ID is
     "a valid domain string"; for IP addresses, "Only the domain format of
     host is allowed here" ([WebAuthn Level 3][webauthn]). So passkeys need
     HTTPS and a domain name. They do not work on `https://192.168.1.20`.
   - `localhost` is a valid RP ID; SimpleWebAuthn says "'localhost' is okay
     for local dev" and accepts `http://localhost:PORT` as origin
     ([SimpleWebAuthn server][simplewebauthn]).
   - SimpleWebAuthn names Node 22 and Deno 2.4 as its runtimes, not Bun.
     Measured here: `@simplewebauthn/server` 14.1.0 installs into a Bun 1.4.5
     project as 25 packages, and `generateRegistrationOptions` runs. A full
     registration with a real authenticator was not tested. 25 packages is a
     lot next to honk's 33 locked packages and its 7-day release-age rule
     (THREAT_MODEL.md, T2). This is why passkeys come after pairing, not
     instead of it.
5. **A password, optional.** For users who want to log in from a new browser
   without the terminal. Store it with `Bun.password.hash`, which uses
   argon2id by default (`$argon2id$v=19$m=65536,t=2,p=1`) and puts the salt in
   the hash ([Bun hashing docs][bun-hashing]). Measured: one verify takes
   76 ms on this Mac. That cost is a reason to rate-limit before hashing.
6. **Rate limits.** Per IP and overall: at most 5 failed codes or passwords a
   minute per IP, 20 overall, then wait. WeeChat's guide warns that its
   password hashing runs in the main loop, so a flood of logins slows
   WeeChat down ([WeeChat relay protection][weechat-relay-protection]); honk
   has the same single thread. The IP is the socket's address, or
   `X-Forwarded-For` only from a configured proxy (see TLS below).

#### Checking the WebSocket upgrade

The cookie comes with the upgrade request, but the browser also sends it when
another site opens the socket (unless `SameSite` stops it), so the Origin
check stays:

```ts
Bun.serve({
  hostname: "127.0.0.1",
  port: 8697,
  fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      if (!allowedHost(req.headers.get("host"))) return new Response(null, { status: 421 });
      if (req.headers.get("origin") !== publicOrigin) return new Response(null, { status: 403 });
      const session = sessions.fromCookie(req.headers.get("cookie"));
      if (!session) return new Response(null, { status: 401 });
      return server.upgrade(req, { data: { session } }) ? undefined : new Response(null, { status: 400 });
    }
    return routes(req);
  },
  websocket: { maxPayloadLength: 1 << 20, backpressureLimit: 4 << 20, closeOnBackpressureLimit: true, /* ... */ },
});
```

`publicOrigin` is `https://honk.example.org` behind a proxy, or
`http://127.0.0.1:8697` locally. A revoked or expired session closes its
socket with code 4401, and the page goes back to `/pair`.

#### TLS for a phone

A phone on the internet needs HTTPS: the cookie is `Secure`, passkeys need a
secure context, and the session must not cross the network in clear text.
Three ways:

- **A reverse proxy with automatic HTTPS (Caddy as the example).** Caddy gets a
  public certificate when "your domain's A/AAAA records point to your server"
  and "ports 80 and 443 are open externally". With the DNS challenge, "the
  server requesting a certificate does not need to be externally accessible",
  but Caddy needs credentials for the DNS provider
  ([Caddy automatic HTTPS][caddy-https]). Its `reverse_proxy` "sets or augments
  the `X-Forwarded-For` header field" and sets `X-Forwarded-Proto` and
  `X-Forwarded-Host`; WebSockets work with no extra setting
  ([Caddy reverse_proxy][caddy-proxy]). A Caddyfile:

  ```
  honk.example.org {
      reverse_proxy 127.0.0.1:8697
  }
  ```

  honk then keeps listening on `127.0.0.1`, and trusts
  `X-Forwarded-For` only from the address in a `web.trustedProxies` setting
  (here `127.0.0.1`), as soju's `accept-proxy-ip` (default: no proxy) and
  Home Assistant's `trusted_proxies` do ([soju(1)][soju-man], [HA http][ha-http]).
  It uses that header only for the device list and rate limits, never for a
  login decision. The `Host` check accepts `honk.example.org`.
- **Cloudflare Tunnel.** `cloudflared` "initiates an outbound connection
  through your firewall", so the home machine needs no "publicly routable IP
  address" and no open port ([Cloudflare Tunnel][cf-tunnel]). "Cloudflare
  supports proxied WebSocket connections", but restarts on Cloudflare's side
  terminate them ([Cloudflare WebSockets][cf-websockets]), so the client must
  resume (see Sequence numbers and resync). A published hostname means
  "Anyone can now view your application" ([Cloudflare, routing to a
  tunnel][cf-tunnel-routing]); honk's own login stays the guard. Note that
  Cloudflare ends TLS at its edge, so it can read the traffic, DMs included
  (this is how a proxy works; the page above does not say it in those words).
- **HTTPS inside honk.** `Bun.serve` takes `tls: { key, cert }`, the contents
  of the files, not paths ([Bun TLS docs][bun-tls]). But `server.reload()` can
  update "only `fetch`, `error`, `routes`, and `websocket`"
  ([Bun HTTP server docs][bun-server]), so a renewed certificate means a new
  listener, which drops the web clients (they resume). An ACME client such as
  `acme-client` supports http-01 and dns-01 and needs Node 16 or newer; it
  does not mention Bun, and its `auto()` does not describe renewal, so honk
  would write the renewal timer itself ([node-acme-client][acme-client]).
  http-01 needs port 80 open to the internet, and dns-01 needs DNS provider
  credentials in honk's config. **Not practical for a first version:** more
  code, a new secret, and a new dependency, for what Caddy already does.

#### What to avoid

- **Tokens in the URL query string.** "Bearer tokens SHOULD NOT be passed in
  page URLs (for example, as query string parameters)" ([RFC 6750, 5.3][rfc6750]):
  they end up in proxy logs, browser history and `Referer`. The pairing code
  goes in a form body.
- **Tokens in `localStorage`.** See OWASP above. A cross-site scripting bug in
  the page that shows IRC text would leak the session for good. An
  `HttpOnly` cookie cannot be read by script.
- **HTTP Basic auth over plain HTTP.** Basic sends the user name and password
  in every request, only base64-encoded, "as cleartext" in the terms of
  [RFC 7617, section 4][rfc7617]. WeeChat accepts `plain:<password>`; honk
  should not offer this.
- **Listening on all interfaces by default.** The Lounge does
  (`host: undefined`) ([The Lounge config.js][tl-config]).

#### Considered options

- **Identity-aware proxies (Cloudflare Access, oauth2-proxy, Authelia).** The
  proxy logs the user in and passes the identity in a header:
  `Cf-Access-Jwt-Assertion` (a JWT that the app must check against the team's
  certs URL and `aud` tag, to "ensure that the request came from Access and
  not a malicious third party") ([Cloudflare Access JWT][cf-access-jwt]);
  `X-Forwarded-User` and `X-Forwarded-Email` from oauth2-proxy, which warns
  that "a client that can reach OAuth2 Proxy directly may be able to spoof
  forwarded headers" ([oauth2-proxy][oauth2-proxy]); `Remote-User` from
  Authelia, where "your proxy must ensure only Authelia is setting these
  headers" ([Authelia trusted headers][authelia]). These work well in front of
  honk as an extra layer, with honk's own login behind them. Trusting their
  headers instead of a session would make honk's safety depend on the proxy
  setup being exactly right, and on honk never being reachable around it.
  **Recommendation:** do not build header trust into the first version.
- **Tailscale Serve.** Left out on purpose: the owner does not want honk to depend on it.
- **Mutual TLS (client certificates).** Bun supports `requestCert`
  ([Bun TLS docs][bun-tls]), but installing a client certificate on a phone is
  hard for most users.

### What the split adds to THREAT_MODEL.md

New entry points:

| entry_point | trust_boundary | reachable_assets |
|---|---|---|
| Local control socket (`$RUNTIME/honk/honk.sock`) | local process -> server | IRC identity, Chat log, IRC credentials (if the protocol ever carries config) |
| Web listener (HTTP + WebSocket) | browser and network -> server | IRC identity, Chat log, User privacy |
| Web UI rendering of remote text | remote text -> browser DOM | IRC identity (through script in the page) |
| Server lock and socket files | local file -> server start | Client availability |
| Auto-start (`honk` spawns `honk serve`) | client -> process spawn | Local user account |

New assets: web session cookies, pairing codes, passkey public keys and the
optional password hash (high); the server log file (medium: it may hold nicks
and channel names).

New threats, in the style of section 4:

- Another local user, or a process in a container that shares `/tmp`,
  connects to the socket. Guard: a 0700 directory checked at start.
- A web page the user visits drives the server through the WebSocket
  (cross-site WebSocket hijacking or DNS rebinding). Guard: Origin and Host
  checks, `SameSite=Strict` session cookie.
- Someone on the internet guesses a pairing code or password, or floods the
  login (argon2id costs 76 ms of the single thread per try). Guard: short-lived
  one-use codes, rate limits before hashing.
- A spoofed `X-Forwarded-For` hides the attacker in the device list or
  dodges rate limits. Guard: trust it only from `web.trustedProxies`.
- A lost phone keeps a session. Guard: the device list and revoke, which also
  closes the open WebSocket.
- Script in IRC text runs in the web UI. Guard: no raw HTML, a CSP.
- A slow or hostile client makes the server use memory without bound. Guard:
  `backpressureLimit` with `closeOnBackpressureLimit`, `maxPayloadLength`
  lowered to about 1 MiB, a limit on clients (WeeChat's default is 5).
- A client sends an old or wrong protocol and confuses the server. Guard:
  the version check in `hello`, a schema check on every client message.
- An existing threat gets worse: T5 (terminal control sequences) now also
  depends on what the server sends, but the server sends the same strings the
  manager has today, so the client-side guards stay where they are.
- T3 (local reader gets credentials): the server must never send
  `ServerConfig` with passwords to a client. See "Dates and private fields on
  the wire".

## Bun specifics

The installed version is 1.4.5 (`bun --version`). The facts below come from
the Bun docs ([WebSockets][bun-ws], [HTTP server][bun-server], [TCP][bun-tcp])
and from the type definitions of the same version, `bun-types` 1.4.5
(`node_modules/bun-types/serve.d.ts`, [on GitHub][bun-serve-dts]), which
document some options that the web page does not.

### Listening

- `Bun.serve({ unix: "/path" })` serves HTTP and WebSockets on a Unix socket.
  On Linux, a path that starts with `\0` is an abstract socket, with no file
  ([Bun HTTP server docs][bun-server]).
- `Bun.listen({ unix: "/path", socket: {...} })` is a raw stream socket
  ([Bun TCP docs][bun-tcp]). Its `write()` "is unbuffered and non-blocking"
  and "can return less than the input size if the socket's buffer is full",
  so the program must keep the rest and wait for `drain` (`bun.d.ts`, the
  `Socket.write` comment). The TCP docs say: "you must manage backpressure
  manually with the `drain` handler".
- Bun's WebSocket client connects to a Unix socket with `ws+unix:///path`
  (measured, and [Bun's test][bun-ws-unix-test]).
- `Bun.listen` cannot adopt an already open listening socket (its `fd` option
  is for `connect`). `node:net` supports `server.listen({ fd })`
  ([Bun Node.js compatibility][bun-node-compat]), which is what systemd socket
  activation needs. Not tested.

### WebSocket backpressure

From the [WebSockets docs][bun-ws] and `serve.d.ts`:

- `ws.send()` returns `-1` ("enqueued but there is backpressure"), `0`
  ("dropped because the connection is closed or already has more than
  `backpressureLimit` bytes buffered"), or the number of bytes sent.
- "After `-1`, Bun calls the `drain` handler once the buffered data has been
  written."
- "Bun checks `backpressureLimit` before queueing a message, so a connection
  can buffer up to the limit plus one message."
- `backpressureLimit` defaults to 16 MB. `closeOnBackpressureLimit` defaults to
  `false` and closes the connection when the limit is reached (documented only
  in `serve.d.ts`).
- `ws.getBufferedAmount()` is "the number of bytes queued by `send()` or
  `publish()` that haven't been written to the socket yet".
- `idleTimeout` defaults to 120 s, and Bun pings the client shortly before it
  (`sendPings`, default `true`). `maxPayloadLength` defaults to 16 MB; a bigger
  message from the client closes the connection with 1009.
- `ws.pause()` and `ws.resume()` stop and start reading from one client, which
  slows a client that sends too fast.
- Handlers `message`, `open` and `drain` are corked automatically; outside them
  `ws.cork(cb)` batches sends (`serve.d.ts`).

### Compression

`perMessageDeflate: true` uses one shared compressor, "reset after each
message". A size such as `"16KB"` gives each socket its own compressor that
keeps context across messages and "uses that much memory per socket".
`ws.send(data, true)` compresses one message; `ws.send` does not compress
without it, but `server.publish` compresses unless passed `false`
([Bun WebSockets][bun-ws]).

**Recommendation:** turn deflate on for the web listener only, and compress
only the `welcome` and big patches (say over 4 KiB). The snapshot in the
measurement shrank from 881 KiB to 93 KiB. On the Unix socket, compression
only costs CPU.

### Pub/sub topics: is a Buffer a topic?

`ws.subscribe(topic)` and `server.publish(topic, data)` send one message to
all subscribers. ".publish() buffers unsent bytes separately for each
subscriber" ([Bun WebSockets][bun-ws]). Bun unsubscribes closed sockets on its
own.

A topic per Buffer looks attractive, but it does not fit honk well:

- `publish` gives no per-client return value, so the server cannot see that
  one client fell behind, and cannot put it on the "send a fresh snapshot"
  path above.
- All clients need the unread counts of all Buffers for the sidebar, so most
  changes go to everyone anyway.
- `seq` is per client stream. With topics, a client would see the gaps of the
  topics it does not follow.

**Recommendation:** no topics. Send each patch to each client with
`ws.send`. With two or three clients the cost is nothing. If the web UI later
wants only the Lines of the Buffers it shows, filter the patch per client
before sending.

### Other Bun facts that matter

- `Bun.spawn({ detached: true })` calls `setsid()`, so the child "can outlive
  the parent". The comment warns that "stdio may keep the parent process
  alive", so pass `stdio: ["ignore", "ignore", "ignore"]` (`bun.d.ts`, the
  `detached` option). This is how a client starts `honk serve`.
- `bun:ffi` works in a `bun build --compile` binary (measured with
  `getpeereid`).
- Bun's [WebSocket docs][bun-ws] warn: "The same-origin policy doesn't apply
  to WebSocket handshakes ... Check the `Origin` header against an allowlist
  before calling `server.upgrade()`."
- `Bun.CSRF.generate` and `Bun.CSRF.verify` make HMAC-signed tokens with an
  expiry ([Bun CSRF docs][bun-csrf]). They are meant for forms, but show that
  Bun has the pieces for a login page.

## Recommended design

Everything in this section is **Recommendation**.

### The store interface

```ts
/** Where a command runs: the Buffer this client shows. Replaces the manager's own `active`. */
interface Viewer {
  serverId: string;
  buffer: string;
}

interface HonkStore {
  // State, for useSyncExternalStore. Same StoreSnapshot as today, minus `active`.
  subscribe(listener: () => void): () => void;
  getSnapshot(): StoreSnapshot;

  // Commands. The answer comes back as state, so they return nothing.
  sendInput(on: Viewer | null, raw: string): Promise<"quit" | void>;
  runCommandOn(serverId: string, line: string): Promise<"quit" | void>;
  sendLines(on: Viewer, lines: string[]): void;
  openDm(serverId: string, nick: string): void;
  openChannel(on: Viewer | null, serverId: string, channel: string): void;
  close(serverId: string, buffer: string): void; // closeActive / closeSoftly
  connectServer(serverId: string): void;

  // Requests with an answer.
  loadOlder(serverId: string, buffer: string): Promise<number>;
  openLogLine(serverId: string, buffer: string, line: StoredLine): Promise<{ buffer: string; lineId: string } | undefined>;
  search(query: SearchQuery): Promise<SearchResult>;
  context(lineId: number): Promise<LogContext>;

  // This client's view and presence.
  view(on: Viewer | null): void;
  setPresent(present: boolean): void; // from focus, blur, input, 2 minutes idle

  // Events for this client.
  onMention(listener: (event: MentionEvent) => void): () => void;
  onMissedMentions(listener: (events: MentionEvent[]) => void): () => void;

  // Leave: LocalStore disconnects IRC (today's /quit); RemoteStore only detaches.
  detach(): void;
}
```

`cycleBuffer` becomes a pure function in the client: it reads `bufferOrder`
from the snapshot and calls `view()`. The active Buffer is React state in
`App`, or a small client-side store.

- `LocalStore` wraps `IrcManager` in the same process. Its promises resolve
  at once. Plain `honk` with no server uses it, and the tests use it.
- `RemoteStore` speaks the wire protocol below. It keeps a `StoreSnapshot`,
  applies patches to it with the same rules as `putBuffer` (new objects for
  changed Buffers), turns `ts` numbers back into `Date`, and calls its
  listeners. React sees the same kind of snapshot as today.

### The wire messages

JSON text frames on a WebSocket. The same protocol on the Unix socket
(`ws+unix://`) and on the web listener. Field `t` is the message type. Times
are epoch milliseconds.

Client to server:

```json
{"t":"hello","protocol":1,"version":"0.4.0","client":"tui","features":["presence"],"lines":200,
 "resume":{"session":"7f3a9c","seq":4812}}
{"t":"view","server":"libera","buffer":"#honk"}
{"t":"presence","present":true}
{"t":"input","id":12,"on":{"server":"libera","buffer":"#honk"},"text":"/join #rust"}
{"t":"call","id":13,"method":"loadOlder","args":{"server":"libera","buffer":"#honk"}}
{"t":"call","id":14,"method":"search","args":{"text":"release","limit":50}}
```

Server to client:

```json
{"t":"welcome","protocol":1,"version":"0.4.0","features":["presence"],"session":"7f3a9c","seq":4813,
 "state":{"servers":[{"id":"libera","name":"Libera.Chat","status":"connected","nick":"goose",
   "casemapping":"rfc1459","tls":true,"bufferOrder":["*status","#honk"],
   "buffers":{"#honk":{"name":"#honk","kind":"channel","topic":"honk dev","unread":3,
     "hasMention":false,"firstUnreadId":"8120","more":true,"users":[{"prefix":"@","nick":"goose"}],
     "lines":[{"id":"8120","msgid":"01JDQ8","ts":1795000000123,"kind":"message","from":"alice","text":"hi"}]}}}],
  "update":null}}
{"t":"patch","seq":4814,"ops":[
  {"op":"lines","server":"libera","buffer":"#honk","add":[{"id":"8121","ts":1795000004000,"kind":"message","from":"bob","text":"did the build pass?"}],"trim":0},
  {"op":"buffer","server":"libera","buffer":"#honk","set":{"unread":4}}]}
{"t":"patch","seq":4815,"ops":[{"op":"server","id":"libera","set":{"status":"reconnecting","reconnectInfo":{"attempt":1,"nextRetryAt":1795000010000}}}]}
{"t":"reply","id":13,"ok":true,"value":{"lines":[ ... ],"more":true}}
{"t":"reply","id":12,"ok":false,"error":"not connected to libera"}
{"t":"mention","server":"libera","buffer":"#honk","bufferKind":"channel","kind":"message","from":"bob","text":"goose: ping","seen":false}
{"t":"bye","reason":"server stopping"}
```

The op list, all of which the differ in "Building patches from snapshots" can
produce: `server-add`, `server`, `server-remove`, `buffer-add`, `buffer`,
`buffer-remove`, `lines` (with `add`, `before`, `replace`, `trim`), `users`
(the whole list), `update`.

### The attach flow

1. The client connects to the socket. If that fails, see the lifecycle below.
2. It sends `hello`. The server checks `protocol`, then sends `welcome` (or
   `error`). With a `resume` that the ring still covers, it sends the missed
   patches instead of a `welcome`.
3. The client sends `view` and `presence` at once, and again on each change.
4. The server sends a `patch` after each flush, and `mention` events.
5. On a dropped connection, `RemoteStore` keeps the last state on screen,
   shows "reconnecting to honk serve", and tries again with `resume`.

### The lifecycle

- **Paths.** Socket directory: `$XDG_RUNTIME_DIR/honk` when the variable is
  set; else `$TMPDIR/honk-<uid>` on macOS; else `/tmp/honk-<uid>`. Files:
  `honk.sock` and `honk.lock`. Checked as in "The Unix socket" above.
- **`honk`** (plain): try to connect. If a server answers, attach. If not,
  decide by a config setting (see Open decisions): run in-process with
  `LocalStore` as today, or start a server and attach.
- **Start a server** from a client: `Bun.spawn([process.execPath, "serve"],
  { detached: true, stdio: ["ignore", "ignore", "ignore"] })`, then retry the
  connect every 50 ms for up to 5 s.
- **`honk serve`** takes `honk.lock` with `flock(LOCK_EX | LOCK_NB)` (through
  `bun:ffi`) or with the SQLite exclusive lock that `takeWriterLock` already
  uses. If it cannot take the lock, another server runs or is starting: exit
  0. With the lock held: if `honk.sock` exists and a connect gets
  `ECONNREFUSED`, unlink it; then bind. Then open the Log (it is the Log
  writer), then connect to IRC.
- **Stop:** `honk serve --stop` sends `{"t":"call","method":"shutdown"}`.
  SIGTERM and SIGINT do the same: QUIT to each server, write the Log, tell
  clients `bye`, `server.stop(true)` (which removes the socket file).
- **Logs:** with no terminal, write to `$XDG_STATE_HOME/honk/serve.log`, mode
  0600, and keep two files of 1 MiB each. What goes to `*status` today still
  goes to `*status`.
- **launchd and systemd:** optional unit files in `docs/`, with `honk serve
  --foreground`. No socket activation in the first version.

### Security defaults

- Unix socket: 0700 directory, checked at start; socket bound under umask 077.
- Web listener off. When on: `127.0.0.1`, pairing with a one-time code from
  the terminal, a `__Host-` session cookie (`Secure; HttpOnly;
  SameSite=Strict`) stored on the server as a hash, a device list with
  revoke, Host, Origin and cookie checks before `server.upgrade()`, rate
  limits on codes and passwords, `X-Forwarded-For` only from
  `web.trustedProxies`, `maxPayloadLength` 1 MiB, `backpressureLimit` 4 MiB
  with `closeOnBackpressureLimit`, at most 5 clients, a strict CSP.
- HTTPS from a reverse proxy (Caddy) or Cloudflare Tunnel; `docs/` shows
  both. Passkeys and a password come after pairing works.
- No passwords on the wire, ever.

### Where this touches ADR 0005

- The manager keeps its state in place and its one `emit()` per tick. The
  server's differ is one more subscriber, after `flush()`. No reducer.
- The differ relies on a rule that is true today but not written down:
  a changed Buffer is a new `BufferState`, and a changed Line is a new
  object. ADR 0005 should say this, and a test should guard it (for
  example, a check in the differ's test that no Buffer object changes
  between two flushes while keeping its identity). The two `push` calls in
  `initWelcome` and the demo need to follow it.
- Per-viewer state (`active`, focus, input time) moves out of the manager.
  The manager gets "who views what, and who is present" as input. This is a
  change of the manager's interface, not of its style.

### Order of small steps

Each step is one pull request that keeps honk working. The first three change
no behavior.

1. `refactor`: make the target explicit. `handleInput`, `sendLines`,
   `openChannel` and `closeActive` take the Buffer they act on. `active`
   still lives in the manager, set through `view()`. `cycleBuffer` moves to
   the UI.
2. `refactor`: add `HonkStore` and `LocalStore`. `App` takes a store, and
   `loadOlder`, `openLogLine`, search and context become async in the UI.
   Notifications and presence go through the store.
3. `refactor`: the wire codec: `wireSnapshot`, the differ, `applyPatch`, and
   the `Date` revival. Test: replay fakeircd transcripts and check that
   applying every patch gives the server's snapshot. No sockets yet.
4. `feat`: `honk serve` and `honk attach` over the Unix socket, one client,
   behind a flag. Lifecycle with lock, stale socket and `--stop`.
5. `feat`: several clients. Per-viewer presence in `ReadMarkerTracker` ("any
   present client shows it"), `mention` events with `seen` over all clients.
6. `feat`: plain `honk` attaches to a running server, and can start one
   (per the decision below). `honk upgrade` offers a server restart.
7. `perf`: `resume` with the patch ring, and the slow-client rule.
8. `feat`: the web UI (React DOM) on `127.0.0.1`, with pairing codes,
   session cookies and the device list.
9. `docs`: launchd and systemd units, the reverse proxy setup, and new rows
   in THREAT_MODEL.md.

## Open decisions for the user

1. **What plain `honk` does when no server runs.** (a) Run in-process as
   today, and use a server only after `honk serve`; (b) always start a server
   and attach, as `emacsclient -a ""` does; (c) a config setting, default (a).
   (a) is the safest first step; (b) is what makes "the phone sees what the
   desk saw" work without thinking.
2. **What `/quit` means in an attached client.** Close this client only, or
   stop the server too. Suggested: `/quit` detaches, and `/quit --server` (or
   the Omnibox) stops the server.
3. **Who shows a notification when several clients are attached.** (a) every
   client that is not reading the Buffer (simple, duplicates on desk and
   phone); (b) only the client that had input last; (c) The Lounge's rule for
   web push: only when no client is attached. Suggested: (a) first.
4. **Lines per Buffer at attach,** for the TUI and the web UI. Suggested: 200
   and 50, always enough to reach `firstUnreadId` up to 500.
5. **The web login.** Suggested: pairing code plus `HttpOnly` session cookie
   first; then which of passkeys (needs a domain and HTTPS, and about 25 more
   packages with `@simplewebauthn/server`) and a password (`Bun.password`,
   no new package) to add, and in what order.
6. **How long a phone session lives** without use (Home Assistant: 90 days),
   and whether a new session must be confirmed in the TUI.
7. **HTTPS:** document Caddy and Cloudflare Tunnel only, or also build
   `Bun.serve({ tls })` with a certificate file the user supplies (no ACME).
   Cloudflare Tunnel means Cloudflare can read the traffic, DMs included.
8. **The lock:** `flock` through `bun:ffi`, or the SQLite exclusive lock that
   honk already uses. Both work; FFI adds native calls to the binary.
9. **Theme and other display settings:** only per client, or a server default
   that each client can change.
10. **Shared open Buffers:** if the phone opens a DM, does the desk see a new
   DM in its sidebar? Suggested: yes (it is server state), but never switch
   the desk to it (The Lounge [#4460][tl-4460] is the bug to avoid).
11. **Ship a web UI at all in the first round,** or only the TUI over the Unix
   socket first. The web UI adds most of the new threats.

## Sources

Read on 2026-11-29. Pinned commits: Quassel c63fc1e, WeeChat 5fd3c7f,
Glowing Bear b53e42f, tmux a228d95, Neovim ca37970, emacs-mirror 59f0506, Bun
bsd.cpp 0a9bbf5. Links to `master`/`main` branch heads (The Lounge 70db8bc,
soju de8690c, gamja 59ed8b1) may drift.

**Bun**

- `bun-ws`: <https://bun.com/docs/runtime/http/websockets>
- `bun-server`: <https://bun.com/docs/runtime/http/server>
- `bun-tcp`: <https://bun.com/docs/runtime/networking/tcp>
- `bun-tls`: <https://bun.com/docs/runtime/http/tls>
- `bun-hashing`: <https://bun.com/docs/runtime/hashing>
- `bun-csrf`: <https://bun.com/docs/runtime/csrf>
- `bun-node-compat`: <https://bun.com/docs/runtime/nodejs-compat>
- `bun-serve-dts`: <https://github.com/oven-sh/bun/blob/main/packages/bun-types/serve.d.ts>
- `bun-bsd`: <https://github.com/oven-sh/bun/blob/0a9bbf5048b7125b150586e7a9981e95f690ffda/packages/bun-usockets/src/bsd.cpp#L1496-L1615>
- `bun-ws-unix-test`: <https://github.com/oven-sh/bun/blob/main/test/js/web/websocket/websocket-unix.test.ts>

**Quassel**

- `q-protocol-h`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/protocol.h#L187-L262>
- `q-datastream`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/protocols/datastream/datastreampeer.cpp#L377-L403>
- `q-signalproxy`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/signalproxy.cpp#L578-L608>
- `q-syncable`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/syncableobject.h#L45-L49>
- `q-coreconnection`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/coreconnection.cpp#L442-L493>
- `q-client`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/client.cpp#L390-L412>
- `q-backlogreq`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/backlogrequester.cpp#L78-L160>
- `q-backlogsettings`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/backlogsettings.cpp#L29-L118>
- `q-messagemodel`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/messagemodel.cpp#L434-L457>
- `q-buffersyncer-h`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/buffersyncer.h#L37-L122>
- `q-buffersyncer`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/buffersyncer.cpp#L53-L85>
- `q-changelog`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/ChangeLog#L43-L45>
- `q-quassel-h`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/quassel.h#L74-L146>
- `q-clientauth`: <https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/clientauthhandler.cpp#L335-L367>

**WeeChat and Glowing Bear**

- `weechat-api`: <https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html>
- `weechat-api-lines`: <https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html#resource_buffers_lines>
- `weechat-api-auth`: <https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html#authentication_sec_websocket_protocol>
- `weechat-api-versioning`: <https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html#api_versioning>
- `weechat-api-msg`: <https://github.com/weechat/weechat/blob/5fd3c7f3be5ab137bda34fd50122794fc7022e96/src/plugins/relay/api/relay-api-msg.c#L430-L459>
- `weechat-remote-event`: <https://github.com/weechat/weechat/blob/5fd3c7f3be5ab137bda34fd50122794fc7022e96/src/plugins/relay/api/remote/relay-remote-event.c#L1403-L1424>
- `weechat-user-api`: <https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay_api_protocol>
- `weechat-user-relay-options`: <https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay_options>
- `weechat-relay-protection`: <https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay_protection>
- `weechat-proto`: <https://weechat.org/files/doc/weechat/stable/weechat_relay_weechat.en.html>
- `weechat-spec`: <https://specs.weechat.org/specs/2023-005-relay-http-rest-api.html>
- `weechat-blog`: <https://blog.weechat.org/post/2024/05/19/API-relay-and-remote-connection>
- `gb-connection`: <https://github.com/glowing-bear/glowing-bear/blob/b53e42f584bd8165287cee5f680e23ffa05198b7/src/js/connection.js>
- `gb-glowingbear`: <https://github.com/glowing-bear/glowing-bear/blob/b53e42f584bd8165287cee5f680e23ffa05198b7/src/js/glowingbear.js#L196-L204>
- `gb-handlers`: <https://github.com/glowing-bear/glowing-bear/blob/b53e42f584bd8165287cee5f680e23ffa05198b7/src/js/handlers.js#L399-L433>
- `gb-337`: <https://github.com/glowing-bear/glowing-bear/issues/337>

**Neovim**

- `nvim-ui-attach`: <https://neovim.io/doc/user/api.html#nvim_ui_attach()>
- `nvim-ui-protocol`: <https://neovim.io/doc/user/api-ui-events.html#ui-protocol>
- `nvim-ui-override`: <https://neovim.io/doc/user/api-ui-events.html#ui-override>
- `nvim-api-contract`: <https://neovim.io/doc/user/api.html#api-contract>
- `nvim-starting`: <https://neovim.io/doc/user/starting.html#--listen>
- `nvim-remote`: <https://neovim.io/doc/user/remote.html#--remote-ui>
- `nvim-ui-c`: <https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/ui.c#L176-L256>
- `nvim-server-c`: <https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/msgpack_rpc/server.c#L113-L136>
- `nvim-stdpaths`: <https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/os/stdpaths.c#L151-L190>
- `nvim-fileio`: <https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/fileio.c#L3397-L3460>
- `nvim-2161`: <https://github.com/neovim/neovim/issues/2161>
- `nvim-42869`: <https://github.com/neovim/neovim/issues/42869>
- `nvim-42870`: <https://github.com/neovim/neovim/issues/42870>

**tmux**

- `tmux-man-control`: <https://man.openbsd.org/tmux#CONTROL_MODE>
- `tmux-man-window-size`: <https://man.openbsd.org/tmux#window-size>
- `tmux-man-L`: <https://man.openbsd.org/tmux#L>
- `tmux-control-wiki`: <https://github.com/tmux/tmux/wiki/Control-Mode>
- `tmux-control-flow`: <https://github.com/tmux/tmux/wiki/Control-Mode#flow-control>
- `tmux-faq`: <https://github.com/tmux/tmux/wiki/FAQ#why-do-i-see-dots-around-a-session-when-i-attach-to-it>
- `tmux-changes`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/CHANGES>
- `tmux-c`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/tmux.c#L228-L296>
- `tmux-client-c`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/client.c#L78-L185>
- `tmux-server-c`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/server.c#L107-L137>
- `tmux-proc-c`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/proc.c#L331-L334>
- `tmux-server-acl`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/server-acl.c#L71-L119>
- `tmux-control-c`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/control.c#L32-L137>
- `tmux-protocol-h`: <https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/tmux-protocol.h#L23>
- `tmux-5268`: <https://github.com/tmux/tmux/issues/5268>
- `tmux-2657`: <https://github.com/tmux/tmux/issues/2657>

**Emacs**

- `emacs-server`: <https://www.gnu.org/software/emacs/manual/html_node/emacs/Emacs-Server.html>
- `emacs-client-options`: <https://www.gnu.org/software/emacs/manual/html_node/emacs/emacsclient-Options.html>
- `emacs-misc`: <https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/doc/emacs/misc.texi#L2350-L2364>
- `emacs-client-c`: <https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/lib-src/emacsclient.c#L1687-L1808>
- `emacs-server-el`: <https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/lisp/server.el#L557-L600>
- `emacs-news26`: <https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/etc/NEWS.26#L237-L241>
- `emacs-news27`: <https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/etc/NEWS.27#L317-L324>
- `emacs-service`: <https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/etc/emacs.service>

**The Lounge**

- `tl-server`: <https://github.com/thelounge/thelounge/blob/master/server/server.ts>
- `tl-client`: <https://github.com/thelounge/thelounge/blob/master/server/client.ts>
- `tl-chan`: <https://github.com/thelounge/thelounge/blob/master/server/models/chan.ts#L69-L230>
- `tl-config`: <https://github.com/thelounge/thelounge/blob/master/defaults/config.js#L21-L88>
- `tl-webpush`: <https://github.com/thelounge/thelounge/blob/master/server/plugins/webpush.ts#L95-L127>
- `tl-message`: <https://github.com/thelounge/thelounge/blob/master/server/plugins/irc-events/message.ts#L225-L263>
- `tl-msg`: <https://github.com/thelounge/thelounge/blob/master/client/js/socket-events/msg.ts>
- `tl-auth`: <https://github.com/thelounge/thelounge/blob/master/client/js/socket-events/auth.ts#L47-L75>
- `tl-init`: <https://github.com/thelounge/thelounge/blob/master/client/js/socket-events/init.ts#L16>
- `tl-1883`: <https://github.com/thelounge/thelounge/issues/1883>
- `tl-3358`: <https://github.com/thelounge/thelounge/issues/3358>
- `tl-4460`: <https://github.com/thelounge/thelounge/issues/4460>
- `tl-4284`: <https://github.com/thelounge/thelounge/issues/4284>
- `tl-4285`: <https://github.com/thelounge/thelounge/issues/4285>
- `tl-849`: <https://github.com/thelounge/thelounge/issues/849>

**IRCv3, soju and gamja**

- `ircv3-read-marker`: <https://ircv3.net/specs/extensions/read-marker>
- `ircv3-chathistory`: <https://ircv3.net/specs/extensions/chathistory>
- `soju-downstream`: <https://codeberg.org/emersion/soju/src/branch/master/downstream.go#L3271-L3380>
- `soju-upstream`: <https://codeberg.org/emersion/soju/src/branch/master/upstream.go#L766-L806>
- `soju-migrations`: <https://codeberg.org/emersion/soju/src/branch/master/database/sqlite_migrations.go#L104-L111>
- `soju-man`: <https://codeberg.org/emersion/soju/src/branch/master/doc/soju.1.scd>
- `gamja-app`: <https://codeberg.org/emersion/gamja/src/branch/master/components/app.js>
- `gamja-config`: <https://codeberg.org/emersion/gamja/src/branch/master/doc/config-file.md>

**Matrix**

- `matrix-sync`: <https://spec.matrix.org/latest/client-server-api/#syncing>
- `matrix-receipts`: <https://spec.matrix.org/latest/client-server-api/#receipts>
- `matrix-fully-read`: <https://spec.matrix.org/latest/client-server-api/#fully-read-markers>
- `matrix-notifications`: <https://spec.matrix.org/latest/client-server-api/#receiving-notifications>
- `msc4186`: <https://github.com/matrix-org/matrix-spec-proposals/blob/main/proposals/4186-simplified-sliding-sync.md>

**Other self-hosted apps and auth**

- `ha-auth-api`: <https://contributors.home-assistant.io/core/internals/auth-api/>
- `ha-http`: <https://www.home-assistant.io/integrations/http/>
- `ha-providers`: <https://www.home-assistant.io/docs/authentication/providers/>
- `jellyfin-qc`: <https://jellyfin.org/docs/general/server/quick-connect/>
- `webauthn`: <https://www.w3.org/TR/webauthn-3/#rp-id>
- `simplewebauthn`: <https://simplewebauthn.dev/docs/packages/server>
- `mdn-set-cookie`: <https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie>
- `mdn-ws`: <https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/WebSocket>
- `owasp-html5`: <https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#local-storage>
- `rfc6455`: <https://www.rfc-editor.org/rfc/rfc6455#section-4.2.2>
- `rfc6750`: <https://www.rfc-editor.org/rfc/rfc6750#section-5.3>
- `rfc7617`: <https://www.rfc-editor.org/rfc/rfc7617#section-4>
- `cswsh`: <https://portswigger.net/web-security/websockets/cross-site-websocket-hijacking>
- `node-rebind`: <https://nodejs.org/en/blog/vulnerability/march-2018-security-releases>
- `caddy-https`: <https://caddyserver.com/docs/automatic-https>
- `caddy-proxy`: <https://caddyserver.com/docs/caddyfile/directives/reverse_proxy>
- `cf-tunnel`: <https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/>
- `cf-tunnel-routing`: <https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/>
- `cf-websockets`: <https://developers.cloudflare.com/network/websockets/>
- `cf-access-jwt`: <https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/>
- `oauth2-proxy`: <https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview>
- `authelia`: <https://www.authelia.com/integration/trusted-header-sso/introduction/>
- `acme-client`: <https://github.com/publishlab/node-acme-client>

**Platform**

- `unix7`: <https://man7.org/linux/man-pages/man7/unix.7.html>
- `xdg-basedir`: <https://specifications.freedesktop.org/basedir-spec/latest/>
- `apple-confstr`: <https://github.com/apple-oss-distributions/Libc/blob/71bbe350ab79eef58113991d817ccc6165061a64/gen/confstr.3#L100-L108>
- `apple-launchd`: <https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html>
- `sd-listen-fds`: <https://www.freedesktop.org/software/systemd/man/latest/sd_listen_fds.html>

[bun-ws]: https://bun.com/docs/runtime/http/websockets
[bun-server]: https://bun.com/docs/runtime/http/server
[bun-tcp]: https://bun.com/docs/runtime/networking/tcp
[bun-tls]: https://bun.com/docs/runtime/http/tls
[bun-hashing]: https://bun.com/docs/runtime/hashing
[bun-csrf]: https://bun.com/docs/runtime/csrf
[bun-node-compat]: https://bun.com/docs/runtime/nodejs-compat
[bun-serve-dts]: https://github.com/oven-sh/bun/blob/main/packages/bun-types/serve.d.ts
[bun-bsd]: https://github.com/oven-sh/bun/blob/0a9bbf5048b7125b150586e7a9981e95f690ffda/packages/bun-usockets/src/bsd.cpp#L1496-L1615
[bun-ws-unix-test]: https://github.com/oven-sh/bun/blob/main/test/js/web/websocket/websocket-unix.test.ts
[q-protocol-h]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/protocol.h#L187-L262
[q-datastream]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/protocols/datastream/datastreampeer.cpp#L377-L403
[q-signalproxy]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/signalproxy.cpp#L578-L608
[q-syncable]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/syncableobject.h#L45-L49
[q-coreconnection]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/coreconnection.cpp#L442-L493
[q-client]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/client.cpp#L390-L412
[q-backlogreq]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/backlogrequester.cpp#L78-L160
[q-backlogsettings]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/backlogsettings.cpp#L29-L118
[q-messagemodel]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/messagemodel.cpp#L434-L457
[q-buffersyncer-h]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/buffersyncer.h#L37-L122
[q-buffersyncer]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/buffersyncer.cpp#L53-L85
[q-changelog]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/ChangeLog#L43-L45
[q-quassel-h]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/common/quassel.h#L74-L146
[q-clientauth]: https://github.com/quassel/quassel/blob/c63fc1eecc4abc130b742ffc678b22f6a852f782/src/client/clientauthhandler.cpp#L335-L367
[weechat-api]: https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html
[weechat-api-lines]: https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html#resource_buffers_lines
[weechat-api-auth]: https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html#authentication_sec_websocket_protocol
[weechat-api-versioning]: https://weechat.org/files/doc/weechat/stable/weechat_relay_api.en.html#api_versioning
[weechat-api-msg]: https://github.com/weechat/weechat/blob/5fd3c7f3be5ab137bda34fd50122794fc7022e96/src/plugins/relay/api/relay-api-msg.c#L430-L459
[weechat-remote-event]: https://github.com/weechat/weechat/blob/5fd3c7f3be5ab137bda34fd50122794fc7022e96/src/plugins/relay/api/remote/relay-remote-event.c#L1403-L1424
[weechat-user-api]: https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay_api_protocol
[weechat-user-relay-options]: https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay_options
[weechat-relay-protection]: https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay_protection
[weechat-proto]: https://weechat.org/files/doc/weechat/stable/weechat_relay_weechat.en.html
[weechat-spec]: https://specs.weechat.org/specs/2023-005-relay-http-rest-api.html
[weechat-blog]: https://blog.weechat.org/post/2024/05/19/API-relay-and-remote-connection
[gb-connection]: https://github.com/glowing-bear/glowing-bear/blob/b53e42f584bd8165287cee5f680e23ffa05198b7/src/js/connection.js
[gb-glowingbear]: https://github.com/glowing-bear/glowing-bear/blob/b53e42f584bd8165287cee5f680e23ffa05198b7/src/js/glowingbear.js#L196-L204
[gb-handlers]: https://github.com/glowing-bear/glowing-bear/blob/b53e42f584bd8165287cee5f680e23ffa05198b7/src/js/handlers.js#L399-L433
[gb-337]: https://github.com/glowing-bear/glowing-bear/issues/337
[nvim-ui-attach]: https://neovim.io/doc/user/api.html#nvim_ui_attach()
[nvim-ui-protocol]: https://neovim.io/doc/user/api-ui-events.html#ui-protocol
[nvim-ui-override]: https://neovim.io/doc/user/api-ui-events.html#ui-override
[nvim-api-contract]: https://neovim.io/doc/user/api.html#api-contract
[nvim-starting]: https://neovim.io/doc/user/starting.html#--listen
[nvim-remote]: https://neovim.io/doc/user/remote.html#--remote-ui
[nvim-ui-c]: https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/ui.c#L176-L256
[nvim-server-c]: https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/msgpack_rpc/server.c#L113-L136
[nvim-stdpaths]: https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/os/stdpaths.c#L151-L190
[nvim-fileio]: https://github.com/neovim/neovim/blob/ca379703e51ce2f4386c142bdded84657bc45ee8/src/nvim/fileio.c#L3397-L3460
[nvim-2161]: https://github.com/neovim/neovim/issues/2161
[nvim-42869]: https://github.com/neovim/neovim/issues/42869
[nvim-42870]: https://github.com/neovim/neovim/issues/42870
[tmux-man-control]: https://man.openbsd.org/tmux#CONTROL_MODE
[tmux-man-window-size]: https://man.openbsd.org/tmux#window-size
[tmux-man-L]: https://man.openbsd.org/tmux#L
[tmux-control-wiki]: https://github.com/tmux/tmux/wiki/Control-Mode
[tmux-control-flow]: https://github.com/tmux/tmux/wiki/Control-Mode#flow-control
[tmux-faq]: https://github.com/tmux/tmux/wiki/FAQ#why-do-i-see-dots-around-a-session-when-i-attach-to-it
[tmux-changes]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/CHANGES
[tmux-c]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/tmux.c#L228-L296
[tmux-client-c]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/client.c#L78-L185
[tmux-server-c]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/server.c#L107-L137
[tmux-proc-c]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/proc.c#L331-L334
[tmux-server-acl]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/server-acl.c#L71-L119
[tmux-control-c]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/control.c#L32-L137
[tmux-protocol-h]: https://github.com/tmux/tmux/blob/a228d95d7031543ed277e9cf9b3d0453056aca85/tmux-protocol.h#L23
[tmux-5268]: https://github.com/tmux/tmux/issues/5268
[tmux-2657]: https://github.com/tmux/tmux/issues/2657
[emacs-server]: https://www.gnu.org/software/emacs/manual/html_node/emacs/Emacs-Server.html
[emacs-client-options]: https://www.gnu.org/software/emacs/manual/html_node/emacs/emacsclient-Options.html
[emacs-misc]: https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/doc/emacs/misc.texi#L2350-L2364
[emacs-client-c]: https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/lib-src/emacsclient.c#L1687-L1808
[emacs-server-el]: https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/lisp/server.el#L557-L600
[emacs-news26]: https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/etc/NEWS.26#L237-L241
[emacs-news27]: https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/etc/NEWS.27#L317-L324
[emacs-service]: https://github.com/emacs-mirror/emacs/blob/59f05062f1a039bbbb46781dae82072bfea3db12/etc/emacs.service
[tl-server]: https://github.com/thelounge/thelounge/blob/master/server/server.ts
[tl-client]: https://github.com/thelounge/thelounge/blob/master/server/client.ts
[tl-chan]: https://github.com/thelounge/thelounge/blob/master/server/models/chan.ts#L69-L230
[tl-config]: https://github.com/thelounge/thelounge/blob/master/defaults/config.js#L21-L88
[tl-webpush]: https://github.com/thelounge/thelounge/blob/master/server/plugins/webpush.ts#L95-L127
[tl-message]: https://github.com/thelounge/thelounge/blob/master/server/plugins/irc-events/message.ts#L225-L263
[tl-msg]: https://github.com/thelounge/thelounge/blob/master/client/js/socket-events/msg.ts
[tl-auth]: https://github.com/thelounge/thelounge/blob/master/client/js/socket-events/auth.ts#L47-L75
[tl-init]: https://github.com/thelounge/thelounge/blob/master/client/js/socket-events/init.ts#L16
[tl-1883]: https://github.com/thelounge/thelounge/issues/1883
[tl-3358]: https://github.com/thelounge/thelounge/issues/3358
[tl-4460]: https://github.com/thelounge/thelounge/issues/4460
[tl-4284]: https://github.com/thelounge/thelounge/issues/4284
[tl-4285]: https://github.com/thelounge/thelounge/issues/4285
[tl-849]: https://github.com/thelounge/thelounge/issues/849
[ircv3-read-marker]: https://ircv3.net/specs/extensions/read-marker
[ircv3-chathistory]: https://ircv3.net/specs/extensions/chathistory
[soju-downstream]: https://codeberg.org/emersion/soju/src/branch/master/downstream.go#L3271-L3380
[soju-upstream]: https://codeberg.org/emersion/soju/src/branch/master/upstream.go#L766-L806
[soju-migrations]: https://codeberg.org/emersion/soju/src/branch/master/database/sqlite_migrations.go#L104-L111
[soju-man]: https://codeberg.org/emersion/soju/src/branch/master/doc/soju.1.scd
[gamja-app]: https://codeberg.org/emersion/gamja/src/branch/master/components/app.js
[gamja-config]: https://codeberg.org/emersion/gamja/src/branch/master/doc/config-file.md
[matrix-sync]: https://spec.matrix.org/latest/client-server-api/#syncing
[matrix-receipts]: https://spec.matrix.org/latest/client-server-api/#receipts
[matrix-fully-read]: https://spec.matrix.org/latest/client-server-api/#fully-read-markers
[matrix-notifications]: https://spec.matrix.org/latest/client-server-api/#receiving-notifications
[msc4186]: https://github.com/matrix-org/matrix-spec-proposals/blob/main/proposals/4186-simplified-sliding-sync.md
[ha-auth-api]: https://contributors.home-assistant.io/core/internals/auth-api/
[ha-http]: https://www.home-assistant.io/integrations/http/
[ha-providers]: https://www.home-assistant.io/docs/authentication/providers/
[jellyfin-qc]: https://jellyfin.org/docs/general/server/quick-connect/
[webauthn]: https://www.w3.org/TR/webauthn-3/#rp-id
[simplewebauthn]: https://simplewebauthn.dev/docs/packages/server
[mdn-set-cookie]: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie
[mdn-ws]: https://developer.mozilla.org/en-US/docs/Web/API/WebSocket/WebSocket
[owasp-html5]: https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#local-storage
[rfc6455]: https://www.rfc-editor.org/rfc/rfc6455#section-4.2.2
[rfc6750]: https://www.rfc-editor.org/rfc/rfc6750#section-5.3
[rfc7617]: https://www.rfc-editor.org/rfc/rfc7617#section-4
[cswsh]: https://portswigger.net/web-security/websockets/cross-site-websocket-hijacking
[node-rebind]: https://nodejs.org/en/blog/vulnerability/march-2018-security-releases
[caddy-https]: https://caddyserver.com/docs/automatic-https
[caddy-proxy]: https://caddyserver.com/docs/caddyfile/directives/reverse_proxy
[cf-tunnel]: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/
[cf-tunnel-routing]: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/
[cf-websockets]: https://developers.cloudflare.com/network/websockets/
[cf-access-jwt]: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
[oauth2-proxy]: https://oauth2-proxy.github.io/oauth2-proxy/configuration/overview
[authelia]: https://www.authelia.com/integration/trusted-header-sso/introduction/
[acme-client]: https://github.com/publishlab/node-acme-client
[unix7]: https://man7.org/linux/man-pages/man7/unix.7.html
[xdg-basedir]: https://specifications.freedesktop.org/basedir-spec/latest/
[apple-confstr]: https://github.com/apple-oss-distributions/Libc/blob/71bbe350ab79eef58113991d817ccc6165061a64/gen/confstr.3#L100-L108
[apple-launchd]: https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html
[sd-listen-fds]: https://www.freedesktop.org/software/systemd/man/latest/sd_listen_fds.html
