---
title: Mouse and links
description: Click, select, right-click, and open links.
---

honk uses the mouse: you can click a channel, a nick, a link or an omnibox
row, and scroll the chat with the wheel. A sidebar row under the mouse shows a
close mark at its end (`×`, or `x` with `--ascii`): click it, or middle-click
the row, to close it as `/close` does. The `*status` of a connected server has no close mark, so a stray
click never drops all of its channels. A channel or DM also shows a pin mark
(see Pinned buffers). A click on a server's name opens its
`*status`, and connects the server if it is disconnected or honk stopped
retrying it (`⊘`, or `!` with `--ascii`). Such a server shows `↻` (`r` with
`--ascii`) in place of its status under the mouse.

A right-click on a nick, in the user list, as the sender of someone else's
message, or inside a message (`ask alice`, `* alice waves`), opens the omnibox
with that nick's actions: Message (open the DM), Whois, Search their messages
in the log (`from:alice on:libera`, when the log is on), Send a File (when DCC
is on; you type the path next), and Ignore or Unignore.

In a channel where you are an operator (`@` or above), it also offers Op or
Deop, Halfop or Dehalfop (on servers with halfops), Voice or Devoice, Kick, Ban
and Kickban. Each rank shows the one that applies: "Deop alice" when she is an
operator, "Op alice" when she is not. A halfop (`%`) gets Voice or Devoice and
Kick. None of these show for someone above you, such as an owner (`~`) when you
are `@`, or another halfop when you are `%`.

Type to narrow the list; Esc closes it. On your own row in the user list it
offers only Whois. A left-click on a nick still opens the DM.

A right-click on a sidebar row opens the omnibox with that row's actions, and
each one works on that row, without switching to it:

- A channel: Set Topic (you type the topic next), Ban List, Close (or Rejoin
  after a kick), Pin or Unpin, Load Older Messages, Search it in the log
  (`in:#go on:libera`), and Clear Buffer.
- A DM: the nick's actions above, without Message, plus Close, Pin or Unpin,
  Load Older Messages and Clear Buffer.
- A server's name: List Channels, Join a Channel (the `#` list, with that
  server's "+ Join" row first), Reconnect and Disconnect, and Close. When the
  server is down: Connect and Close.

A right-click on a channel name inside a message (`try #go`) opens the same
actions when you are in that channel on that server. When you are not, it
offers to join it, on each connected server that is not in it, and to search
the log for it. A left-click on a row or a channel name still opens it, and a
middle click on a row still closes it.

The `>` list builds its rows for the buffer on screen the same way, with a
group in front: "Channel: Ban List", "Chat: Clear Buffer".

To copy text, select it with the mouse: a drag, a double-click for a word, or
a triple-click for a whole message. honk copies it when you let go of the
button, and the status line says how much, such as
"copied 18 chars to clipboard". You get the text as the screen
shows it, with wrapped lines joined. A drag that starts on the time also
copies the time and the nick of each message:

```
14:02 kai 0.9.8 adds renderer-wide selection colors
14:04 * fern waves
```

honk writes to the system clipboard and also sends the text to the terminal
(OSC 52). Over SSH it only sends it to the terminal, and the status line says
"sent 18 chars to the terminal clipboard"; iTerm2 ignores that by default, and tmux
passes it on only with `set -g allow-passthrough on`. Shift+Up and
Shift+Down move the end of the selection one line up or down and copy it again,
so after a triple-click each press adds or removes a whole line. At the top or
bottom of the chat they scroll it, and at the very top honk loads older lines
from the Log, as when you scroll up. Shift+Left and Shift+Right move the end one
character on its line, or one word after a double-click; once you type in the
input, they select text there instead. Esc clears the
selection, and any other key clears it and then does its normal job. Ctrl+C
with text selected clears it and does not quit. In the input, text you select
with Shift and the arrow keys is copied by Ctrl+C.

To use the terminal's own selection instead, hold a key while you drag: Shift
in most terminals, Option in iTerm2, or Fn in Terminal.app.

To leave the mouse to the terminal, add this to the top level of the config
file, or run `honk --no-mouse` for one run:

```json
{ "mouse": false, "servers": [] }
```

Then a plain drag selects text, the terminal's copy and search work, and tmux
copy mode works on honk's pane. These stop working:

- Clicking a channel in the sidebar, a nick in the user list, a row in the
  omnibox, a nick, channel or link in the chat or the topic, and the "new
  messages below" bar.
- The hand pointer over things you can click.
- Scrolling the chat with the wheel. Use PageUp and PageDown, or Shift+Up and
  Shift+Down. Some terminals turn the wheel into Up and Down keys in
  full-screen programs, so the wheel walks through the lines you sent instead.
  Your unsent text is not lost: when the wheel went up first, scroll back
  down to get it back, and when it went down first, scroll up.

## Clicked links

A click on a link in the chat or the topic opens it in your browser, with
`open` on macOS and `xdg-open` on Linux. Over SSH, and on Linux without a
display, honk opens nothing, and leaves the link to your terminal's own
Cmd+click or Ctrl+click.

To open links with another program, set `linkCommand` at the top level of the
config file. honk adds the URL as one more word and runs the command without a
shell, so the URL can't add options or commands of its own:

```json
{ "linkCommand": ["/usr/bin/open", "-a", "Safari"], "servers": [] }
```

A click on `https://example.com/café` then runs:

```
/usr/bin/open -a Safari https://example.com/caf%C3%A9
```

If the command can't start, or exits with an error, honk says so in the chat
where you clicked:

```
could not open the link: "linkCommand" ["/usr/bin/open","-a","Safarii"] exited with code 1
```

honk runs `linkCommand` everywhere, also over SSH, where it runs on the remote
machine. Only http and https links open, never one with a user name, such as
`https://github.com@evil.example/`.

`"linkCommand": false` makes a click open nothing. honk still marks links for
the terminal, so its own Cmd+click or Ctrl+click can still open them in your
normal browser. A change to `linkCommand` applies at once in `/settings`, or
after `/reload`.
