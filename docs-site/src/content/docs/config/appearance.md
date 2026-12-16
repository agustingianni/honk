---
title: Look and layout
description: Themes, timestamps, the nick column, lag, short terminals, and symbols that break the layout.
---

## Themes

To choose a color theme, press Ctrl+O and type `theme`, or pick
"Preferences: Color Theme..." from the `>` actions. Up and Down show each theme
on the whole screen, Enter keeps it, and Esc goes back to the theme you had.
honk saves the theme in the config file it read, or creates
`~/.config/honk/config.json` if there was none. It changes only the `theme`
line and leaves the rest of the file as it was.

<figure class="clip">
  <video controls muted loop playsinline preload="none" width="1400" height="820"
    poster="/honk/clips/themes.webp" aria-label="A recording of the theme picker: each theme colors the whole screen as the selection moves, and typing finds one by name">
    <source src="/honk/clips/themes.webm" type="video/webm">
    <source src="/honk/clips/themes.mp4" type="video/mp4">
  </video>
  <figcaption>Each theme shows on the whole screen as you move to it. Type to find one, such as <code>nord</code> or <code>light</code>.</figcaption>
</figure>

You can also set the theme yourself at the top level of the config file, or for
one run with `--theme`:

```json
{ "theme": "catppuccin-mocha", "servers": [] }
```

The default is `tokyo-night`. honk also has more than 60 built-in themes from
[Tinted Theming](https://github.com/tinted-theming/schemes), such as `nord`,
`dracula` and `gruvbox-dark`.
[src/themes/SOURCE.md](https://github.com/agustingianni/honk/blob/main/src/themes/SOURCE.md) lists all of them, with their
authors. If you write a name honk does not know, it uses `tokyo-night` and lists
the valid names in `*status`.

To add a theme, put any Base16 or Base24 scheme file from that collection in
`~/.config/honk/themes/`. The file name is the theme's name, so
`~/.config/honk/themes/kanagawa.yaml` is `"theme": "kanagawa"`. honk skips a
file whose text would be hard to read on its background, and says why in
`*status`. A theme whose accent colors or muted text stay hard to read on some
background, or whose text is hard to read on a row such as the selected one,
still loads, with one warning in `*status` that names that background and the
slot to change.

## Timestamps

Each chat line starts with the time it was sent, as `HH:mm` on a 24-hour
clock. To show it another way, set `timestamps` at the top level of the config
file, or use `--timestamps` for one run:

```json
{ "timestamps": "HH:mm:ss", "servers": [] }
```

| Value | Example |
|---|---|
| `"HH:mm"` (default) | `09:05` |
| `"HH:mm:ss"` | `09:05:42` |
| `"h:mm a"` | ` 9:05 AM` |
| `"none"` | no time, so the messages get 6 more columns |

If you write a format honk does not know, it uses `HH:mm` and lists the valid
formats in `*status`. Log search (Ctrl+F) always shows `HH:mm`.

### Narrow screens

On a narrow screen, such as a phone held upright, the time would take room
the messages need. So when the terminal is narrower than 60 columns, honk
leaves the time out. When nobody spoke for 15 minutes or more, a dim line with the
time goes above the next message instead. The line that marks unread messages
says when the first one came, such as `new since 14:29`:

```
     fern │ are you around?
 ─────────────── 14:29 ───────────────
    alice │ back now
```

To change the width, set `hideTimeBelow`. `0` always shows the time:

```json
{ "hideTimeBelow": 0, "servers": [] }
```

## Nick column

The nick column in the chat is as wide as the longest nick in the buffer, from
8 columns up to 16, and never more than half of the chat. A longer nick is cut and ends with `…`. The column only
grows while you look at a buffer, so the lines do not move when people leave.
To let it grow wider, up to 32, or keep it narrower:

```json
{ "nickColumnMax": 20, "servers": [] }
```

The sidebar and the user list fit the names in them too. On a narrow terminal
they get smaller, so the chat keeps at least 40 columns, and they hide when
even that is not enough.

## Lag

Every 30 seconds honk sends the server a PING and times how long the PONG takes
to come back. When that lag is above 1 second, the status bar shows it after
your nick, such as `nick: goose  lag 1.4s`. Above 5 seconds it turns yellow.
While a PONG is late, the number keeps growing each second, so a link that
stopped working shows it. Through a bouncer such as soju or ZNC, this is the
lag to the bouncer, not to the network behind it.

To show the lag only above another number of seconds:

```json
{ "lagThreshold": 3, "servers": [] }
```

`0` shows it all the time, and `false` never. honk measures the lag either way.
A change applies at once in `/settings`, or after `/reload`.

## Names in messages

The nicks and channel names in a message are drawn in their colors. A nick has
the same color as in the user list, and a channel name has the channel color,
so in `bob: ask in #bun` you see at once who the line is for. Only nicks of
people in the channel count, and text the sender colored keeps its own colors.
To draw messages in one color:

```json
{ "colorNamesInText": false, "servers": [] }
```

## Short terminals

The headers above the sidebar, the chat and the user list, the input line, and
the status bar each have a row of padding above and below their text. On a
terminal with fewer than 30 rows, such as 80x24, they drop it and the chat gets
6 more rows.
The switch follows a resize. To choose yourself:

```json
{ "density": "compact", "servers": [] }
```

| Value | Padding |
|---|---|
| `"auto"` | only with 30 rows or more (the default) |
| `"comfortable"` | always |
| `"compact"` | never |

## Symbols that show as boxes or break the layout

honk draws a few Unicode symbols, such as the connection dot and the arrows on
join and part lines. If your font has no glyph for them, or your terminal draws
them 2 columns wide (iTerm2 does with "Treat ambiguous-width characters as
double width"), draw plain ASCII instead, in the config file or for one run
with `--ascii`:

```json
{ "ascii": true, "servers": [] }
```

honk turns this on by itself when `TERM` is `dumb` or `linux`. `--no-ascii`
turns it off for one run.

## Emoji that break the layout

Terminals do not agree on how many columns some emoji take. A family emoji
such as 👨‍👩‍👧‍👦 takes 2 columns in Ghostty and 8 in Terminal.app. honk asks
the terminal at startup and measures text the same way. If emoji still leave
marks on the screen or push text out of line, tell honk to count each code
point on its own:

```sh
OPENTUI_FORCE_WCWIDTH=1 honk
```

`OPENTUI_FORCE_UNICODE=1` does the opposite, for a terminal that keeps an
emoji sequence together but that honk does not recognize.
