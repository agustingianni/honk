---
title: Notifications
description: Desktop notifications, the terminal bell, the terminal title, and program status.
---

## Desktop notifications

When someone mentions your nick or one of your [highlight
words](/honk/docs/config/chat/#highlight-words), or sends you a DM, honk shows a desktop
notification. It does not notify for the buffer on screen while you are at the
terminal: its window has focus, and in the last 2 minutes you pressed a key,
clicked, scrolled, or came back to the window. In a terminal that does not report focus, such as tmux
without `set -g focus-events on`, only the input counts. honk sends at most one
notification per buffer every 10 seconds.

honk asks your terminal to show the notification, so it works over SSH too: the
notification appears on the computer you are sitting at. Terminals that support
it include iTerm2, Ghostty, WezTerm, kitty, foot, GNOME Terminal and other VTE
terminals, and Windows Terminal. In other terminals, honk shows no notification.

The terminal posts the notification, so the system must allow it to. On macOS,
the first notification may ask; if you see none, allow your terminal app in
System Settings > Notifications.

Inside tmux, let the notification through to the outer terminal:

```sh
# ~/.tmux.conf
set -g allow-passthrough all
```

With `on` instead of `all`, tmux passes notifications only while honk's window
is on screen, so a mention that arrives while you are in another window shows
nothing. Either value lets any program in a pane send escape sequences
straight to your terminal.

honk then asks tmux which terminal it runs in, and sends the notification that
terminal shows. If tmux blocks notifications, or honk does not know the
terminal, honk says so in `*status`.

Inside zellij, notifications work with no setup, also from a hidden tab.

Where honk can't find out the terminal, name the kind of notification in the
config file: `"osc777"` for Ghostty, WezTerm and VTE terminals, `"osc9"` for
iTerm2, or `"osc99"` for kitty and foot. You need this inside GNU screen, and
when you run honk on an SSH host from inside a tmux on your own computer:

```json
{ "notifications": "osc777", "servers": [] }
```

mosh does not pass notifications through, so honk can't show them over mosh.

To turn notifications off, add this to the top level of the config file:

```json
{ "notifications": false, "servers": [] }
```

## Terminal bell

honk can also ring the terminal bell for a mention or a DM you did not see. It
rings for the same lines as a desktop notification, at most once per buffer in
10 seconds. It is off by default. To turn it on, add this to the top level of
the config file:

```json
{ "bell": true, "servers": [] }
```

The terminal decides what the bell does. Ghostty bounces the Dock icon and puts
a bell in front of the tab's title until you look at it. kitty can mark the tab
with `bell_on_tab`. tmux marks the window with `!`. Windows Terminal plays a
sound, unless you set `bellStyle` to `taskbar` or `none`.

## Terminal title

honk puts the buffer on screen in the terminal's title, so the tab or window
shows it. When buffers have a mention or a DM you have not read, the number of
them comes first, so a narrow tab still shows it:

```
#rust - honk
(2) #rust - honk
```

When you quit, the terminal gets back the title it had before honk started.
Terminals that keep a title stack do this, such as kitty, Ghostty, WezTerm,
iTerm2 and xterm. In others the title is left empty, and many shells set it
again at the next prompt.

To keep honk's names out of the title, add this to the top level of the config
file. honk still gives back the title you had when it quits:

```json
{ "title": false, "servers": [] }
```

## Program status

While a mention or a DM waits unread, honk tells the terminal with the
[Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)
(OSC 7501): the state is "blocked", and the message names the buffers, such as
`waiting in #rust, @bob`. When you have read them, or when honk quits,
honk clears it. Rex keeps it as the tab's program status, and it marks the tab
when its program status tab indicators are on in its Settings. Terminals that
don't know OSC 7501 ignore it.

To turn it off, add this to the top level of the config file:

```json
{ "programStatus": false, "servers": [] }
```
