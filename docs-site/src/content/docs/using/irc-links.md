---
title: Open irc:// links
description: Make honk open irc:// and ircs:// links from your browser.
---

To open `irc://` and `ircs://` links from your browser in honk, make honk the
handler for them. The handler runs `honk open-link <url>`. This command takes
exactly one `irc://` or `ircs://` link and no options, so a web page cannot add
a flag such as `--config` to it. The link then opens like
`honk ircs://irc.libera.chat/#rust`: its channels wait for you to press Enter,
and honk does not keep the server for the next start. Anything else stops with
an error and exit code 2:

```
$ honk open-link ircs://irc.example.org/ --config /tmp/evil.json
honk open-link: takes one irc:// or ircs:// link and no options, but got 3 words.
```

honk needs a terminal, so on Linux the handler starts one. Save this as
`~/.local/share/applications/honk.desktop`:

```ini
[Desktop Entry]
Type=Application
Name=honk
Comment=IRC client for your terminal
Exec=honk open-link %u
Terminal=true
NoDisplay=true
MimeType=x-scheme-handler/irc;x-scheme-handler/ircs;
```

Then make it the handler for both schemes:

```sh
xdg-mime default honk.desktop x-scheme-handler/irc
xdg-mime default honk.desktop x-scheme-handler/ircs
```

`Terminal=true` opens honk in your desktop's default terminal. If `honk` is not
on the `PATH` of your desktop session, give its full path in `Exec`, such as
`Exec=/home/you/.local/bin/honk open-link %u`. Each link starts a new honk; honk
does not hand the link to one that is already running.

If honk refuses a link, it exits at once, and the terminal may close before you
can read why. To see the error, run the same command in a terminal, such as
`honk open-link 'ircs://irc.example.org/#chat'`.

On macOS, a link handler must be an app, and honk has none. Copy the link
and paste it into honk with `/connect`, which takes the same links:

```
/connect ircs://irc.libera.chat/#honk
```
