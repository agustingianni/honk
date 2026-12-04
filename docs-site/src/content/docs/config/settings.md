---
title: Settings screen
description: Change settings inside honk with /settings, with each setting's help next to it.
---

<figure class="clip">
  <video controls muted loop playsinline preload="none" width="1400" height="820"
    poster="/honk/clips/settings.webp" aria-label="A recording of the settings screen: moving through the settings with their help, finding Join part by typing, and changing it">
    <source src="/honk/clips/settings.webm" type="video/webm">
    <source src="/honk/clips/settings.mp4" type="video/mp4">
  </video>
  <figcaption>The help follows the selection. Type to find a setting, and Left or Right to change it: here the join and part lines go away.</figcaption>
</figure>

`/settings`, Ctrl+X `,`, or "Preferences: Settings" in the omnibox opens the
settings in the chat pane's place. Each setting shows its value. Under the list
are the selected setting's help and its key as the config file writes it:

```
Chat
>* Join part            smart
   Highlights           none
   Paste confirm lines  more than 5 lines
   Count bot unread     [x]
----------------------------------------------------------------------------
Which join, part and quit lines a channel shows: "all" (the default),
"smart" (only of people who talked in the last 10 minutes) or "none".
"joinPart" is set in your config file (the *).
```

- Type to find a setting by its title, its key or its help, such as `join`.
- Left and Right change the value: on and off, the next choice, or a number one up or down.
  On `theme`, they and Enter open the theme picker, which shows each theme as you move to it.
- An on/off setting shows a checkbox, `[x]` or `[ ]`. Enter, Left, Right or a click
  on the box toggles it.
- Enter on a setting with a few values, such as `joinPart`, lists them under it with
  what each one does. Up and Down move, Enter chooses, Esc goes back.
- Enter on `highlights`, `linkCommand`, `proxy` or a number opens a field to type the value.
  Enter saves it, Esc goes back.
- A `*` marks a setting your config file sets. Ctrl+R takes it out of the file,
  so honk uses the default again.
- Esc goes back to the chat.

Each change is written to the config file and applies at once, as `/reload` would
apply it. honk edits only that key, so your spacing, key order and other keys stay
as they were. A value honk can't use is not written, and the screen says why.
`notifications`, `title` and `programStatus` change at the next start, and the
screen says so. A flag such as `--theme` wins over the file until honk restarts.
The servers, `"keys"`, `"logs"`, `"dcc"` and `"images"` are not on this screen:
edit the file, then `/reload`.
