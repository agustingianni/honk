---
title: Pinned buffers
description: Pin channels and DMs to the top of the sidebar and reach them with Alt+1 to Alt+9.
---

Type `/pin` in a channel or DM to keep it in the Pinned section at the top of
the sidebar, above all servers. It leaves its server's group, and pins keep the
order you pinned them in. `/unpin` puts it back in its server's group. In the
omnibox (Ctrl+O, then `>`), "Sidebar: Pin" and "Sidebar: Unpin" work on any
channel or DM of any server (type part of its name, such as `>pin rust`), and
"Sidebar: Move Pin Up" and "Sidebar: Move Pin Down" change the order.

With the mouse, point at a channel or DM in the sidebar: a `☆` shows next to
the close mark `×`, and a click on it pins the row. A pinned row shows `★`
there instead, and a click on it unpins the row. With `--ascii`, the marks are
`-` and `+`.

```
 Pinned           ★
  #rust libera   3
  #rust oftc
  @erin libera

 libera           ●
  *status
  #bun
```

With more than one server, a pinned row shows its server's `id` after its name.
Alt+1 to Alt+9, or Ctrl+X 1 to Ctrl+X 9, go to the 1st to 9th pinned row, on any
server, also with the sidebar hidden. The status bar names the keys you can use,
such as `Alt+1-3 pins`, or `^X 1-3 pins` on macOS.
A pinned row has no close mark, and Alt+W and a middle click don't close it.
`/close` and `/part` do, and they also remove the pin. A kick keeps it.

honk saves the pins in its state file, `~/.local/state/honk/state.json`, not
in your config. At the next start, a pinned channel is joined even if
it is not in `channels` (except behind a bouncer that restored your channels),
and a pinned DM opens again. A pin of a server that is not connected stays in
its place, muted. A pin of a server you closed comes back when you reopen it.
The pins of a server that is not in this run, such as one removed from the
config, stay in the state file without showing, and come back with it.

<figure class="clip">
  <video controls muted loop playsinline preload="none" width="1400" height="820"
    poster="/honk/clips/pins.webp" aria-label="A recording of pins: pinning #bun and #birds, jumping to each, and showing only the pinned and unread buffers">
    <source src="/honk/clips/pins.webm" type="video/webm">
    <source src="/honk/clips/pins.mp4" type="video/mp4">
  </video>
  <figcaption><code>/pin</code> in #bun and #birds, then Ctrl+X 1 and Ctrl+X 2 to reach them, and Ctrl+X H to hide the rest. Alt+1, Alt+2 and Alt+H do the same.</figcaption>
</figure>

## Show only pinned and unread

Alt+H, or Ctrl+X H, makes the sidebar show only the buffers you need to look
at: the pinned ones, the ones with unread lines, and the one on screen. A
server's `*status` also shows while the server is not connected. Every server
keeps its header, so you still see its connection state. A hidden buffer shows
again as soon as a new line arrives in it. The buffer on screen stays until
you switch away from it.

```
 lab              ●
  #rust          3
▎ @erin

 oftc             ●

 12 hidden
```

The last row says how many buffers are hidden, and a click on it shows them
all again. Alt+H again does the same. In the omnibox, the actions are
"Sidebar: Show Only Pinned and Unread" and "Sidebar: Show All". Alt+Up and
Alt+Down walk only the buffers that are not hidden, also with the sidebar
closed (Ctrl+B), and closing the buffer on screen goes to one of them. Ctrl+O
still finds the hidden ones. honk saves the choice in its state file, so it stays on after a
restart.
