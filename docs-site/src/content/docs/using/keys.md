---
title: Keys
description: honk's keys, how to change them, and the Option key on macOS.
---

<figure class="clip">
  <video controls muted loop playsinline preload="none" width="1400" height="820"
    poster="/honk/clips/omnibox.webp" aria-label="A recording of the omnibox: jumping to #bun, to a DM with alice, back to #honk, and hiding the user list with an action">
    <source src="/honk/clips/omnibox.webm" type="video/webm">
    <source src="/honk/clips/omnibox.mp4" type="video/mp4">
  </video>
  <figcaption>Ctrl+O, then part of a name: <code>bun</code> for a channel, <code>@ali</code> for a DM, <code>&gt;user list</code> for an action.</figcaption>
</figure>

| Key | What it does |
|---|---|
| Ctrl+O | Open or close the omnibox: switch buffers, join channels, run actions |
| Ctrl+F | Search your chat logs (see [Search](/honk/docs/using/log/#search)) |
| Ctrl+B | Show or hide the sidebar |
| Alt+U, Ctrl+X U | Show or hide the user list |
| Alt+H, Ctrl+X H | Show only the pinned and unread buffers in the sidebar, or all of them (see [Show only pinned and unread](/honk/docs/using/pins/#show-only-pinned-and-unread)) |
| Ctrl+X , | Open the settings (see [Settings](/honk/docs/config/settings/)) |
| Alt+L, Ctrl+X L | List and search the channels on this server (see [Channel list](/honk/docs/using/channel-list/)) |
| Alt+M, Ctrl+X M | List your unread mentions on every server (see [Mentions](/honk/docs/using/mentions/)) |
| Alt+W, Ctrl+X W | Close this channel or DM (as `/close`; a channel is also left), or a disconnected server in its `*status`. Not a pinned one |
| Alt+Up, Alt+Down, Ctrl+X Up, Ctrl+X Down | Go to the previous or next buffer, in sidebar order |
| Alt+1 to Alt+9, Ctrl+X 1 to Ctrl+X 9 | Go to the 1st to 9th [pinned buffer](/honk/docs/using/pins/) |
| Tab, Shift+Tab | Complete the nick, channel or command at the cursor. With one match, it goes in at once. With several, the best one goes in and a list shows the others: Tab, Shift+Tab, Up and Down put the next or previous match in, typing goes on from the match, Enter closes the list and keeps the match, and Esc puts back what you typed. A `#` word also completes from the server's channel list, loaded on the first Tab when there is none. A `:` word completes to an emoji (`:thu` finds 👍 `:thumbsup:`): the list shows the matches but your text stays, typing filters them, Tab, Up and Down move the selection, Enter puts the emoji in, and Esc closes the list. A whole name such as `:tada:` goes in at once. With `--ascii` there is no emoji completion |
| Up, Down, Ctrl+P, Ctrl+N | Walk through the lines you sent. Down on a message you are typing puts it away: the input clears, and Up brings the message back. A message with a password, such as one of `/oper`, stays in the input. A long line you are typing wraps onto up to 5 rows: there they first move the cursor a row, and go to the lines you sent from the first or last row |
| Ctrl+A, Ctrl+E, Home, End | Move to the start or end of the input |
| Alt+A, Alt+E | Move to the start or end of the row in a long line that wraps. In a line on one row, the same as Ctrl+A and Ctrl+E |
| Ctrl+K | Delete from the cursor to the end of the input |
| Ctrl+W, Alt+D, Ctrl+U | Delete a word back, a word forward, or to the start of the input |
| Ctrl+Y | Paste the text deleted last. In the chat input, every key that deletes a word or to the start or end saves what it deletes, as in a shell: Ctrl+W, Alt+D, Ctrl+U, Ctrl+K, Ctrl+Shift+D, and Ctrl or Alt with Backspace or Delete. Deletes in a row add up: Ctrl+W twice saves two words. Backspace, Delete and Ctrl+D save nothing, and neither does a line with a password, such as one of `/oper`. The saved text is the same in every buffer, and is not the clipboard. Esc on the question before a big paste saves the paste too, and Ctrl+Y asks about it again. The omnibox's input does not save |
| PageUp, PageDown | Scroll the chat by half a screen |
| Shift+Up, Shift+Down | Scroll the chat by three lines. With chat text selected, move the end of the selection one line up or down instead, and copy it again (Esc clears the selection) |
| Shift+Left, Shift+Right | With chat text selected and nothing typed in the input, move the end of the selection one character left or right, and copy it again. After a double-click, one word |
| Ctrl+C | Clear the input. Up brings the text back, unless it holds a password. On an empty input, press it twice in a row, within 5 seconds, to quit: the status bar asks for the second press. With no servers, the first press quits. With text selected, copy it and clear the selection instead. With the omnibox, an image preview, or a paste that asks first open, close it instead |

In the omnibox, Up and Down (or Ctrl+P and Ctrl+N) move the selection, Enter
runs it, and Esc or Ctrl+C closes the omnibox. A click outside the omnibox closes it too, and does nothing else.

Each buffer keeps the message you are typing in it. Go to another buffer with half
a message in #rust, and the input there starts empty; back in #rust, your message and
the cursor are where you left them. The lines you sent, which Up brings back, are one
list for all buffers. Messages you never sent are kept only while honk runs.

## The leader key

Ctrl+X is the leader key: press it, let go, then press the second key. Ctrl+X W
closes the buffer, and Ctrl+X 1 goes to pin 1. While honk waits for the second
key, the status bar lists them. It waits 2 seconds, and Esc stops it. The second
key never goes into the input line, also when it does nothing. Every Alt key has
one of these, because the second key is a plain key: it works in every terminal,
also where Option types characters, as it does by default on a Mac.

Ctrl+X Up and Ctrl+X Down repeat. For 1 second after them, Up or Down alone
switches the buffer again, and each press starts the second over. So Ctrl+X Down
Down Down goes three buffers down. The status bar says "switch again" while this
lasts. Any other key ends it and does what it always does, so a letter goes into
the input line.

## Change the keys

Set `"keys"` in the config file to give an action other keys:

```json
{
  "keys": {
    "nextBuffer": ["alt+down", "ctrl+g"],
    "previousBuffer": ["alt+up", "ctrl+t"],
    "closeBuffer": []
  }
}
```

`"<leader>w"` is the leader key, then W, and `"leader"` sets the leader key
itself, such as `"leader": "ctrl+g"`. After the leader, a plain key such as
`"<leader>q"` is fine: it never types into the input line. The leader key works
in the chat view, so the channel list's keys can't start with `<leader>`, and
Ctrl+C, Ctrl+Z, Ctrl+H, Ctrl+I, Ctrl+M and Ctrl+J stay out after it too.

An action you leave out keeps its keys. `"none"`, `false` or `[]` leave an action
with no key. A string can hold several keys with commas, such as
`"alt+down,ctrl+g"`. The hints in the status bar, the omnibox and `/help` name the
keys you set. `/reload` reads them again.

A key is `ctrl`, `alt` or `shift`, joined with `+`, then a letter, a digit, a
symbol such as `!`, or one of `up`, `down`, `left`, `right`, `home`, `end`,
`pageup`, `pagedown`, `insert`, `delete`, `backspace`, `space` and `f1` to `f12`.
`option` and `meta` also mean Alt, `enter` and `esc` name those keys, and `plus`
is the `+` key. This is the syntax of opencode's key config, from
[@opentui/keymap](https://www.npmjs.com/package/@opentui/keymap).

honk refuses a key that would get in the way, and says why:

- A key without `ctrl` or `alt` that types a character, such as `"w"`.
- A key honk or the input already uses, such as `"ctrl+w"` (delete a word) or `"ctrl+h"` (Backspace in most terminals).
- A key most terminals can't send as itself: `ctrl` with a digit or a symbol, `ctrl+shift` with a letter, and `ctrl` or `shift` with `tab`, `enter` or `esc` (but `shift+tab` is fine).
- `super`, `cmd` and `hyper`: honk does not take them yet. They reach honk only in a terminal with the kitty keyboard protocol, such as kitty, Ghostty or WezTerm. honk turns the protocol on in each terminal that has it.
- With `shift` and a digit or symbol, write the character Shift types instead: `"alt+!"`, not `"alt+shift+1"`.

A key you give one action is taken from the keys another action has by default.
With `"closeBuffer": ["alt+l"]`, Alt+L closes the buffer, and the channel list
has no key until you give it one. The omnibox is the exception: a key can take
Ctrl+O only when `"omnibox"` gets another key too.

A comma right after `+` is the comma key, so write `"alt+,"` for Alt+Comma, and
`"alt+,,ctrl+g"` for Alt+Comma and Ctrl+G.

| Action | Keys | What it does |
|---|---|---|
| `leader` | Ctrl+X | Start a key in two parts, such as Ctrl+X W |
| `omnibox` | Ctrl+O | Open or close the omnibox |
| `search` | Ctrl+F | Search your chat logs |
| `preview` | none: use `/preview` | Offer the newest image link |
| `toggleSidebar` | Ctrl+B | Show or hide the sidebar |
| `toggleUserList` | Alt+U, Ctrl+X U | Show or hide the user list |
| `toggleHideRead` | Alt+H, Ctrl+X H | Show only the pinned and unread buffers in the sidebar, or all of them |
| `settings` | Ctrl+X , | Open the settings |
| `listChannels` | Alt+L, Ctrl+X L | List the channels on this server |
| `mentions` | Alt+M, Ctrl+X M | List your unread mentions |
| `closeBuffer` | Alt+W, Ctrl+X W | Close this channel or DM |
| `previousBuffer` | Alt+Up, Ctrl+X Up | Go to the buffer above |
| `nextBuffer` | Alt+Down, Ctrl+X Down | Go to the buffer below |
| `pin1` to `pin9` | Alt+1 to Alt+9, Ctrl+X 1 to Ctrl+X 9 | Go to the 1st to 9th pinned buffer |
| `reloadChannels` | Ctrl+R | In the channel list: ask the server for the list again |
| `smallChannels` | Ctrl+S | In the channel list: show or hide the small channels |

## Zellij

Zellij's default keys take Ctrl+O (session mode), Ctrl+B, Ctrl+P and Ctrl+N
before honk sees them, so in Zellij Ctrl+O does not open the omnibox. Pick
Zellij's "Unlock-First" preset, which leaves these keys to the program in the
pane, or give the omnibox a key after the leader in honk (Ctrl+X O):

```json
"keys": { "omnibox": ["ctrl+o", "<leader>o"] }
```

## Option on macOS

Mac keyboards have Option where other keyboards have Alt, so on macOS honk
names these keys Option+L, Option+U, and so on. On Linux and Windows, Alt
works as it is.

By default, a Mac terminal makes Option type characters instead of acting as
Alt, so these keys never reach honk. Instead, you see a character in the input
line. When honk sees one of these in an empty input line, it says once what
happened. It stays quiet for `£` and `§`, which other layouts type without
Option:

| Key | Types instead (U.S. layout) |
|---|---|
| Option+H | `˙` |
| Option+L | `¬` |
| Option+W | `∑` |
| Option+1 to Option+9 | `¡ ™ £ ¢ ∞ § ¶ • ª` |
| Option+U | nothing yet: it waits for a letter to put an umlaut on |

The fix is to make the left Option key act as Alt in your terminal. The right
Option key keeps typing characters, which matters on layouts that need Option
for `@` or brackets:

| Terminal | Setting |
|---|---|
| Ghostty | `macos-option-as-alt = left` in its config |
| iTerm2 | Settings > Profiles > Keys > General: "Left Option key" to "Esc+" |
| kitty | `macos_option_as_alt left` in `kitty.conf` |
| Alacritty | `option_as_alt = "OnlyLeft"` in the `[window]` table |
| WezTerm | Nothing to do: the left Option key is Alt by default |
| Terminal.app | Settings > Profiles > Keyboard: "Use Option as Meta key" (both Option keys) |
| Rex | Bind the keys in `init.lua`, as shown below. This covers both Option keys |

Rex has no Option-as-Alt setting, so bind each key honk uses to send it as
Alt. Add this to `~/.config/rex/init.lua`, then run `rex config reload`:

```lua
for _, k in ipairs({ "H", "L", "U", "W" }) do
  rex.bind("alt+[Key" .. k .. "]", "pane.send_key", { key = "alt+" .. k:lower() })
end
for d = 1, 9 do
  rex.bind("alt+[Digit" .. d .. "]", "pane.send_key", { key = "alt+" .. d })
end
```

Without the setting, use the leader key, such as Ctrl+X W or Ctrl+X 1 (see
[The leader key](#the-leader-key)). Or use the omnibox: pick "Server: List Channels on ...",
"View: Toggle User List" or "Channel: Close ...", type `/list`, or type part of a pinned
buffer's name to go to it.

In Ghostty, Option+Up and Option+Down work without this, because Option with
an arrow key types no character.
