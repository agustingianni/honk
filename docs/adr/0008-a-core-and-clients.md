# honk splits into a Core that stays connected and Clients that attach to it

`honk serve` starts the **Core**: one long-running process that owns the IRC
connections, the **Log**, read markers, unread counts, and the list of open
**Buffers**. A **Client** attaches to it and shows it: the TUI over a Unix
socket, and the web UI over a WebSocket. Several Clients can attach at once,
such as the TUI at a desk and a browser on a phone.

```
$ honk serve &     # connects to your servers and keeps running
$ honk             # finds the Core and attaches
  (close the terminal: the IRC connections stay up)
$ ssh myserver honk
```

Without a Core, plain `honk` runs in one process as it does today. Both modes
use one interface, `HonkStore`. `LocalStore` wraps the manager in the same
process. `RemoteStore` speaks the protocol below to a Core. `App.tsx` does not
know which one it has.

## Starting and stopping

- Plain `honk` attaches to a running Core. With no Core, it runs in one
  process. With `"autoServe": true` in the config, it starts a Core and
  attaches to it instead. Starting a Core leaves a process behind after you
  quit, so this is off by default.
- `honk --demo` always runs in one process. It never attaches to a Core and
  never starts one.
- `/quit` in an attached Client detaches that Client. The IRC connections stay
  up. `honk serve --stop`, or the Omnibox action "Stop the server", stops the
  Core. In one-process mode `/quit` quits, as today.
- One honk at a time owns the connections. The lock is a SQLite file held with
  an exclusive lock, as `takeWriterLock` does for the Log. It is released when
  the process dies, even on SIGKILL, and needs no FFI. It lives in a fixed
  place: `$XDG_STATE_HOME/honk/honk.lock`, or `$HONK_HOME/honk.lock`. The
  Core writes its socket path next to it, so a Client finds the Core even when
  its environment differs (`XDG_RUNTIME_DIR` is set in an SSH login but not in
  a tmux server that started earlier).
- One-process mode takes the lock too. A second `honk` then says that a honk
  already runs in one process, and that `honk serve` lets you share it. It does
  not connect to the same servers a second time.
- A Client started with a different `--config` than the Core's refuses to
  attach, and says why. ADR 0006 keeps one server list per config file, so
  `honk --config test.json` must not silently show the usual servers.
- The socket is in `$XDG_RUNTIME_DIR/honk`, else `$TMPDIR/honk-<uid>` on
  macOS, else `/tmp/honk-<uid>`, in a 0700 folder. A crash leaves the socket
  file behind; the next Core removes it while it holds the lock.
- launchd and systemd get example unit files in `docs/`. There is no
  `honk serve --install`.

## Versions

A phone app (ADR 0011) updates from its store on its own schedule, so it can
be older or newer than the Core it attaches to. One rule serves every Client:
a protocol number for breaking changes, and feature lists in both directions,
as IRCv3 `CAP LS 302` does.

```
Core   -> {"t":"welcome","protocol":3,"minClient":2,"features":["search","read-markers"],...}
Client -> {"t":"hello","protocols":[2,3],"features":["read-markers"]}
```

- The protocol number goes up only for a breaking change, which should be
  rare. The Core speaks the highest number both sides list, and refuses a
  Client below `minClient`.
- A new field needs no feature. Every Client ignores fields it does not know.
- A new message type, or a new meaning for an old one, needs a feature. The
  Core sends it only to a Client that listed that feature. A Client that
  dropped an unknown message would show state the Core no longer has.
- A Client offers a command only when the Core listed its feature, because an
  app can be newer than a self-hosted Core.

When the two sides share no protocol number, the Client does not attach, and
the message says which side to update:

```
honk: the running core speaks protocol 2 and this honk needs 3 or newer.
Restart it with: honk serve --restart
```

`honk upgrade` offers to restart the Core. An open web tab reloads itself when
the Core it reconnects to has a new version, because the Core serves the web
UI. The Core checks for updates once a day, not once per start, and compares
its own version with the binary on disk.

## What is shared and what belongs to one Client

| The Core (shared) | Each Client |
|---|---|
| IRC connections, the Log | the active Buffer |
| open Buffers, pins, renamed channels | display settings: theme, mouse, ascii, timestamps, nickColumnMax |
| unread counts, read markers, Mentions | its scrollback window and `/clear` |
| `state.json` (servers, open DMs, pins) | `client.json` (recent Omnibox actions, last active Buffer) |

- Opening a DM on the phone adds it to the desk's sidebar. The desk stays on
  its own Buffer. Closing a channel on the phone parts it, so it leaves every
  sidebar.
- Scrolling up and `/clear` change only that Client's view. The Core's Buffer
  keeps its last 500 Lines. When the desk scrolls #honk up five pages, the
  phone receives nothing.
- Each file has one writer. The Core writes `state.json`; the TUI writes
  `client.json`. ADR 0006's "the last writer wins" stays true only for the
  rare case of two configs.
- The Core and the TUI read the same `honk.json`. The Core uses `servers`,
  `logs`, `web` and the notification rules. The TUI uses the display keys.
- `/connect`, `/reload` and ADR 0006 work live in the Core, from any Client.
  `/reload` reloads the servers in the Core and the display keys in the
  Client that typed it.

### Effects that belong to the Client that asked

Many effects of a command happen later, when the server answers. The Core
remembers which Client asked, and sends the result to that Client only:

- the reply to `/whois`, `/topic`, `/mode`, and errors from the server;
- the switch to a channel when the JOIN of a `/join` arrives;
- a DM that follows a nick change. The protocol has a `buffer-rename` change,
  so a Client that shows the DM keeps showing it.

Notices meant for one Client never go into the shared `*status`: the Mac
Option-key hint, tmux advice, theme and time-format warnings, and "Read the
config from ...".

## Presence, read markers and notifications

A Client is **present** when its window has focus and its user gave input in
the last 2 minutes (`PRESENT_AFTER_INPUT_MS`). This is the rule
`ReadMarkerTracker.isReading()` uses today. Focus alone is not enough: a
focused window on a locked screen must not mark everything read overnight.

- TUI input: a key, a paste, a click, a wheel turn, or focus coming back.
- Web input: a key, a touch, a scroll, or the pointer. The tab must be
  visible and focused.

A Buffer counts as read when a present Client has shown it for 1 s
(`MARK_READ_DELAY_MS`). The read marker then moves as it does today, with
MARKREAD on servers that have `draft/read-marker`.

Notifications follow one rule: if a present Client shows the Buffer, no
Client notifies. Otherwise every Client notifies.

```
desk shows #honk, you are away;   phone closed   -> the desk notifies (as today)
desk shows #honk, you are away;   phone on #rust, present
                                  Mention in #rust -> nobody notifies
                                  Mention in #honk -> desk and phone notify
```

When a Client attaches, or becomes present again, it shows the Mentions since
it was last present, as "3 mentions while you were away" does today after a
reconnect. An always-on Core has no reconnect to trigger that summary.

The Core keeps read positions on disk for Networks without
`draft/read-marker`, so a Core restart does not clear every badge.

## The protocol

JSON messages over a WebSocket. On the Unix socket the same WebSocket runs
over `ws+unix://`. The Core sends one full state when a Client attaches, then
numbered changes, per Client:

```json
{"t":"welcome","protocol":1,"seq":0,"servers":[...],"lines":{"libera\n#rust":[/* last 200 */]}}
{"t":"lines","seq":41,"buf":"libera\n#rust","add":[{"id":"m812","from":"erin","text":"hi","ts":1764432000000}]}
{"t":"buffer","seq":42,"buf":"libera\n#rust","unread":3,"hasMention":true}
{"t":"buffer-rename","seq":43,"from":"libera\nbob","to":"libera\nbobby"}
```

- At attach, a Client gets the last 200 Lines of each Buffer (50 on the web),
  and always enough to reach its first unread Line, up to 500. Older Lines
  come on request, from the Log.
- The Core builds the changes by comparing its last two snapshots by object
  identity, after `flush()`. That works because a changed Buffer or Line is a
  new object (see ADR 0005). The `welcome` is built from `getSnapshot()`, never
  from live state.
- A Client that falls behind (Bun's `ws.send` returns `-1`) gets no more
  changes until it drains. It then gets a fresh full state, so it never misses
  a change in the middle. A Client that reconnects asks to resume from its
  last `seq`; if the Core no longer has that change, it sends a full state.
- The Channel list is sent only when a Client asks for it. A user list is
  sent only for the Buffers a Client shows.
- Commands go from a Client to the Core as calls that name their target:
  `{"t":"input","server":"libera","buf":"#rust","text":"/join #bun"}`.

### One source for the protocol

Every message is defined once, in `src/core/protocol.ts`, with TypeBox. Its
schemas already are JSON Schema, and `Static<typeof X>` gives the TypeScript
type, so the Core, the TUI and the web UI share one definition.

- The Core checks every message from a Client against that schema. The
  WebSocket is a trust boundary, and phone apps run older versions. A message
  that fails gets an error reply, and the connection stays open.
- A small script made for honk writes the Swift and Kotlin types from the
  schema. Each tagged union keeps its `t` tag and gets a case for tags it does
  not know:

  ```swift
  enum ServerMessage: Decodable { case welcome(Welcome), lines(Lines), unknown(String) }
  ```

  ```kotlin
  @JsonClassDiscriminator("t") sealed interface ServerMessage
  ```

- Each field is either "may be absent" or "may be null", never both.
- The TypeScript side writes JSON fixtures, such as `welcome.v3.json` and a
  message with an unknown tag. The Swift and Kotlin tests decode them. CI
  fails when the generated files or the fixtures are out of date.

### Formatted text

The Core parses mIRC formatting and finds links, so no Client has its own
parser. A Line carries its raw `text`, for copying and search, and, when it
has any formatting or link, `spans`:

```json
{"id":"m812","from":"erin","text":"see www.x.com \u0002now","fmt":1,
 "spans":[{"text":"see "},{"text":"www.x.com","link":"https://www.x.com"},{"text":" "},{"text":"now","bold":true}]}
```

- A plain Line sends no `spans`. A Client shows `text` as one run.
- `link` holds the URL to open, so the Core alone decides that `www.x.com`
  opens `https://www.x.com`. A link that crosses a format change becomes
  several spans with the same `link`.
- `fmt` versions the span format. A Client ignores span keys it does not
  know and still shows the text.
- Colors stay mIRC numbers (`"fg":4`). Each Client maps them through its
  theme, and picks nick colors itself.
- One link rule, kept as JSON test vectors in the repo, together with the
  formatting cases of the ircdocs "IRC Formatting" page:

  | Input | Link found |
  |---|---|
  | `https://bun.sh.` | `https://bun.sh` |
  | `(https://bun.sh)` | `https://bun.sh` |
  | `https://x.org/a_(b)` | `https://x.org/a_(b)` |
  | `<https://x.org>` | `https://x.org` |

## Why

- Today, closing the terminal drops every connection, so people run honk in
  tmux on a server. The Core gives that without tmux, and lets a phone see
  what the desk saw.
- The TUI speaks the same protocol every day, so the web UI never depends on a
  protocol that only it uses.
- The manager stays as ADR 0005 describes it: state in place, one `emit()`
  per tick. The protocol is one more subscriber after `flush()`.

## Considered options

- **Run the TUI in a web terminal (ttyd, ghostty-web).** No code changes, but
  it looks like a terminal on a phone, its notifications go nowhere, and it
  exposes a live process. Fine to document, not a web UI.
- **A browser client that speaks IRC over WebSocket, as gamja does.** Most
  networks offer no WebSocket, and it loses the Log and the always-on
  connection.
- **honk as a Bouncer that speaks IRC to any client, as soju does.** Much
  larger, and the web UI would not be honk's.
- **Presence as "focus or input".** A focused honk on a locked screen would
  mark everything read and silence every notification.
- **Notify only from the Client that had input last.** A phone in a pocket
  would stay silent after you typed at the desk.
- **The lock as `flock` through `bun:ffi`.** It works, but `bun:ffi` is
  experimental and calls libc directly.
- **One protocol version that must match exactly.** It works while every
  Client ships with the Core, but a store app would stop working each time
  its user upgrades the Core.
- **quicktype for the Swift and Kotlin types.** It merges a union of object
  types into one class with every field optional, so the `t` tag is lost
  (quicktype issues #493 and #1392).
- **Protobuf.** It handles unknown values best, but it changes the wire format
  for every Client, and its JSON form has no tag field for a oneof.
- **Raw text, and each Client parses it.** Smallest messages, but IRCCloud
  keeps three parsers (web, iOS, Android) in step, and every change to the
  link rule would wait for store reviews.
- **Text plus style ranges by offset, as Telegram does.** Smaller than spans,
  but every Client slices strings by UTF-16 offset, a common source of bugs
  around emoji, and Swift does not index strings by UTF-16 natively.
- **Server changes apply at the next Core start.** It would take `/reload` and
  live `/connect` away from users, and leave a user who only has a phone with
  no way to add a network.

## Consequences

- The manager loses its one `active` Buffer. It gets "which Client views what,
  and who is present" as input. `handleInput`, `sendLines`, `openChannel` and
  `closeActive` take the Buffer they act on, and each pending request
  remembers its Client.
- `loadOlder`, `openLogLine`, `requestChannelList`, Log search and the
  Context view become async in the UI.
- Paths: when `HONK_HOME` is set, everything lives under it: config, Log,
  state, sessions, lock. A container mounts that one folder.
- The Core exits cleanly on SIGTERM within 10 s: QUIT to each server, write
  the Log, tell Clients `bye`.
- The web UI and its login are in ADR 0009. The iOS and Android apps, and
  push, are in ADR 0011.
- Research: `docs/research/server-and-clients.md` (written against 8036fe2;
  where it differs from this ADR, this ADR wins) and
  `docs/research/deploy-and-hosting.md`.
