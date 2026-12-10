---
title: The config file
description: Where the config file lives, the server keys, and how to change the file while honk runs.
---

To change a setting such as the theme or the join lines without editing a file,
type `/settings` (see [Settings](/honk/docs/config/settings/)).

To connect to several servers at startup, create a config file. honk reads the
file given with `--config`, else `~/.config/honk/config.json`. At start, it
says in `*status` which file it read:

```
Read the config from ~/.config/honk/config.json.
```

honk never reads a config file from the folder you start it in. Such a file in
a folder you cloned could replace your config, and `/save` would write your
passwords into it.

Start from [`honk.example.json`](https://github.com/agustingianni/honk/blob/main/honk.example.json):

```sh
mkdir -p ~/.config/honk
curl -fL -o ~/.config/honk/config.json \
  https://raw.githubusercontent.com/agustingianni/honk/main/honk.example.json
```

The example names honk's JSON Schema in its `"$schema"` key. With it, an editor that
knows JSON Schema (VS Code, Zed, or Neovim with the JSON language server) checks
the file as you type: it underlines a misspelled key such as `"autoconect"` or a
wrong value such as `"joinPart": "some"`, suggests keys and values, and shows
what each key does. To use it in a config you already have, add the same key:

```json
{
  "$schema": "https://raw.githubusercontent.com/agustingianni/honk/main/honk.schema.json",
  "servers": []
}
```

The schema follows the newest honk on main. With an older honk, the editor may
suggest a key your honk does not have yet. honk still checks the file when it
starts, also the rules the schema can't express, such as `tlsFingerprint`
needing TLS.

Each server takes `id`, `host`, `nick`, and optionally `name`, `altNicks`, `port`, `tls`,
`channels`, `username`, `realname`, `password`, `passwordCommand`, `serverPassword`,
`serverPasswordCommand`, `authMethod`
(`sasl`, `scram`, `saslExternal` or `NickServ`), `allowPlaintextPassword`, `autoConnect`,
`logExclude`, `highlights`, `ignore`, `bridges` (see [Bridge bots](/honk/docs/config/chat/#bridge-bots)), `onConnect`, `regainNick`, `tlsFingerprint`, `tlsServerName`
(see [Over SSH](/honk/docs/guides/over-ssh/)), `tlsCert`, `tlsKey`, `proxy` (see [Proxy and Tor](/honk/docs/guides/proxy-and-tor/)) and
`images` (see [Image previews](/honk/docs/using/image-previews/)), and `via`.

The sidebar shows, next to a server's name, the bouncer you reach it through.
honk finds it by itself when the bouncer says what it is, or when `username`
has a `/` in it, as in soju's `goose/libera`. Otherwise, `via` names it:

```json
{ "id": "libera", "host": "bouncer.lan", "nick": "goose", "via": "znc" }
```

`channels` maps each channel to its settings, in the order honk joins them. A
channel with a key (a channel password, mode +k) gives it as `key`:

```json
{ "id": "libera", "host": "irc.libera.chat", "nick": "goose",
  "channels": { "#honk": {}, "#locked": { "key": "sekrit" } } }
```

A config with a key in it should be readable only by you: `chmod 600` it.
`/save` does that for you when it writes a key.

honk joins the `channels` at every start. A channel you close with `/close`
or Alt+W stays closed until honk quits, also across reconnects, and honk never
edits the config. To leave a channel for good, remove it from `channels`.
The same goes for servers: `/close` in a server's `*status` disconnects it and
removes it until honk quits, and it comes back at the next start with its DMs.
Alt+W closes a server only when it is not connected, so pressing it once too
often never drops all of a server's channels.

When you are kicked from a channel, it stays open with the kick in it, and its
name in the sidebar turns muted. honk does not send what you type there, and
does not rejoin it by itself, also after a reconnect. Type `/join` in it to
rejoin, with its key if it had one, or close it.

Set `id` on each server, and don't change it later. The log files each line
under the server's `id`. Without an `id`, honk uses the `name` or the `host`, so
renaming the server would start a new log for it.

## Change the file while honk runs

honk changes your config file only when you type `/save`, `/ignore` or
`/unignore`, pick "Treat as a bridge" in a nick's menu, pick a theme, or change
a setting in `/settings`. It reads the
file again at that moment, so your own edits are kept. It keeps your
spacing and the order of your keys, and writes nothing if the file is not
valid JSON.

After you edit the servers in your config file, type `/reload` to use them
without a restart. honk matches servers by `"id"`: a new entry connects, a
removed one closes, and a server whose host, port, nick or login changed
connects again. Give each entry an `"id"`: without one, honk uses its
`"name"`, else its `"host"`, so renaming the entry changes its id. Two
entries can't share an id: two accounts on one network, both named
`"Libera"`, need an `"id"` each, or honk refuses the config. Say you moved OverTheWire to your soju bouncer:

```json
{ "id": "otw", "name": "OverTheWire", "host": "bouncer.lan", "port": 6667, "tls": false,
  "nick": "goose", "username": "goose/overthewire", "password": "hunter2", "authMethod": "sasl",
  "channels": { "#social": {} } }
```

```
/reload
Reloaded /Users/goose/.config/honk/config.json: reconnected OverTheWire.
```

A new channel in `"channels"` is joined without a new connection. A server you
disconnected takes the new settings and stays disconnected. Servers you added
with `/connect` stay. A login from `/register` and a pin from `/trust` that you
have not saved yet are kept, and so are `--server`, `--nick` and `--password`
from the command line. If the file is missing or not valid, honk says why and
changes nothing.

`/reload` also applies the other settings of the file, such as `"joinPart"`,
`"highlights"`, `"theme"` and `"keys"` (see [Change the keys](/honk/docs/using/keys/#change-the-keys)),
and names each one it changed. A few can change only when honk starts: today
`"notifications"`, `"title"` and `"programStatus"`. `/reload` says so, at each
`/reload` until the next start:

```
/reload
Reloaded /Users/goose/.config/honk/config.json: changed "joinPart" and "theme".
"title" changes when honk starts again.
```

`"logs"`, `"dcc"` and the top-level `"images"` are read only when honk starts. A
server's own `"images"` changes with `/reload` (see [Image previews](/honk/docs/using/image-previews/)).
