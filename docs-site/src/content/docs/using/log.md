---
title: Log and search
description: honk keeps your chats on disk, so scrollback survives a restart, and Ctrl+F searches it.
---

honk keeps a log of your chats on disk, in one SQLite file:
`~/.local/share/honk/logs.db`, or `$XDG_DATA_HOME/honk/logs.db`. It holds the
messages, actions, notices and topic changes of your channels and DMs, the
lines you sent once the server confirmed them, and joins, parts, quits, nick
changes and kicks. It does not hold `*status`, lines that failed to send, or
anything from `--demo`. Only you can read the file (mode 0600).

Each channel and DM opens with its last 200 lines from the log, so the
scrollback is still there after a restart. Scroll to the top of a buffer, with
the mouse wheel or PageUp, to load 200 older lines at a time. A buffer keeps
the newest 500 lines as they arrive, and up to 5000 as you scroll back; search
(Ctrl+F) finds the older ones. A deleted message
shows as `[message deleted by alice]`.

The log also remembers how far you read each channel and DM, so the lines you
had not read still show as unread after a restart, with the "new messages"
divider and the red name for a mention. A bouncer such as soju keeps this for
you and shares it with your other clients; honk keeps it in the log only for a
server without one, such as Libera on its own. A buffer you never read since
this honk version starts with all its lines read.

After a reconnect, or when honk starts again, honk asks for the lines it
missed, if the network or bouncer keeps chat history (such as Ergo or soju).
It asks only for the lines after the last ones in the log, and adds each line
to the log and the screen once. That includes DMs sent to you while honk was
closed: each one opens with its unread count and a red name.

The first time honk connects to a network that keeps chat history, it also
copies the older history into the log, once: every channel and DM the server
has lines for, up to the newest 10,000 lines of each. This runs in the
background and shows nothing on screen. Search finds those lines, and they
show when you scroll back in a buffer. If you quit before it is done, the
next start goes on where it stopped.

The settings go at the top level of the config file. These are the defaults:

```json
{
  "logs": { "enabled": true, "retentionDays": 0, "eventRetentionDays": 30, "exclude": [] },
  "servers": [{ "id": "libera", "host": "irc.libera.chat", "nick": "you", "logExclude": [] }]
}
```

- `enabled`: `false` keeps no log.
- `retentionDays`: days to keep chat lines. `0` keeps them forever.
- `eventRetentionDays`: days to keep joins, parts, quits, nick changes and
  kicks. `0` keeps them forever.
- `exclude`: channels and nicks never logged on any server, such as
  `["nickserv"]`. A server's `logExclude` adds names for that server only,
  such as `["#secret"]`.

Only one honk writes the log. A second honk running at the same time says so
in `*status` and does not write to it.

## Search

Ctrl+F, or `/search words`, searches the log of every channel and DM on every
server. The results show as you type, newest first:

```
14:02  #rust  alice: the borrow checker is happy
```

<figure class="clip">
  <video controls muted loop playsinline preload="none" width="1400" height="820"
    poster="/honk/clips/search.webp" aria-label="A recording of log search: results for tls from every channel and DM, a read-only view around a DM line, narrowing to alice's lines, and jumping to a line in #rust">
    <source src="/honk/clips/search.webm" type="video/webm">
    <source src="/honk/clips/search.mp4" type="video/mp4">
  </video>
  <figcaption><code>tls</code>, then <code>from:alice</code>, then <code>in:#rust borrow*</code>. Enter opens a result. Recorded with a log of made-up chat.</figcaption>
</figure>

Every word must match. A `*` at the end of a word also matches longer words:
`check*` finds "checker". There is no OR, NOT, or "quoted phrase". Filters
narrow the search:

- `from:alice`: lines alice wrote.
- `in:#rust`: lines in #rust. A nick, such as `in:alice`, picks a DM.
- `on:libera`: lines on the server with that `id`, or that network name.
- `after:2026-09-01` and `before:2026-10-01`: lines from that day on, and
  lines before that day. Together, these two find September.

Filters work without words too: `from:alice in:#rust` lists what alice wrote
there. Enter opens a result, highlighted, and Esc goes back to the results:

- In a channel or DM that is open, honk goes there and scrolls up to the
  result. A second Esc closes the results and leaves you at the result. Scroll
  down for the newest lines.
- In one that is not open, or one with too many lines after the result, honk
  shows the lines around the result in a read-only view. A second Esc goes back
  to where you were.

A second honk that does not write the log can still search it.

To back the log up, copy `logs.db` together with `logs.db-wal` and
`logs.db-shm` when they exist, or run
`sqlite3 ~/.local/share/honk/logs.db "VACUUM INTO 'backup.db'"`.
