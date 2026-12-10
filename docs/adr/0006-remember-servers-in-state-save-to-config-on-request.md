# honk remembers the servers you connect to, and writes the config only when you ask

A **Server** you add while honk runs, with `/connect` or `--server` on the
command line, is remembered in honk's state file, `~/.local/state/honk/state.json`,
under the key `servers`. honk writes it there by itself, the first time the
server logs you in (001). A typo such as `/connect irc.libera.chta` is never
saved.

```json
"servers": {
  "/home/goose/.config/honk/config.json": [
    { "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "port": 6697, "tls": true,
      "nick": "goose", "channels": ["#wargames", "#locked"], "channelKeys": { "#locked": "sekrit" },
      "name": "OverTheWire", "connect": true }
  ]
}
```

- At the next start, each remembered server comes back in the sidebar. It
  connects if it was connected when honk quit. After a `/disconnect` it comes
  back disconnected. Open DMs already come back this way.
- Its channels are the channel buffers you had open on it. `/join` adds one,
  and `/part` or `/close` removes it.
- A channel's key is saved with it, under `channelKeys`: the key you gave `/join`,
  or the one a `MODE +k` set while you were in the channel. A `MODE -k`
  removes it, and so does closing the channel. Without the key, every start
  would try the channel and fail.
- A typed `/close` in its *status forgets it. Alt+W and a middle click close
  it for this run only, as they do for a config server.
- No login password is ever saved in state.json. A password is saved only when you
  type `/save`, and then it goes in the config file. So a server added with a
  password (`--password`) is not remembered: honk could not log in the same
  way at the next start. A server that got a login from `/register` stays
  remembered without it, and honk says "Type /save to log in at every start."
- A certificate pin set with `/trust` or `/connect -fingerprint` is saved: it
  is not a secret, and without it the server fails its TLS check at the next start.
- Channel keys are secrets, so honk writes state.json with mode 0600: only you
  can read it (not on Windows).
- Each config file has its own list, keyed by its path. A test run with
  `--config test.json` does not connect to the servers of the usual config.
- Running `honk --server host` for a remembered server keeps what honk
  remembered, its nick too unless `--nick` names one, and adds the channels
  of `--channel`.
- Two honk processes that share a state file each write the whole file, so
  the one that saves last wins. This was already true for the open DMs and
  the pins.
- The config wins. A config server with the same host and port replaces the
  remembered one, and the remembered one is dropped.

## A link is for this run only

A link on the command line, such as `honk ircs://evil.example/#chat`, is
never remembered. honk is the handler for irc:// links, so a web page
chooses that link. If honk remembered its server, every later start would
connect to the web page's server.

- A new server from a link lives for this run only. When it opens, honk
  says so: "honk will not open evil.example at the next start: it came
  from a link. To keep it in your config file, type /save."
- `/save` still copies it into the config, because the user asks for it.
- A link to a server that honk remembers, or that the config has, uses that
  server, with its TLS. The link changes nothing that honk saves: its nick
  is for this run. honk saves the remembered nick, and a server saved as off
  stays saved as off, also after a reconnect when the computer wakes. A
  typed `/connect` or `/disconnect` makes the server yours again: what you do
  then is saved. A `--nick` you type next to the link is saved too.
- The link's channels open but wait for Enter before honk joins them. A
  channel you join that way, or with `/join`, is saved, as after any `/join`.
  So is the key that the link gave it (`irc://host/#locked?sekrit`): until
  you press Enter, the key is for this run only.
- A typed `/connect`, also `/connect ircs://host`, is remembered as before:
  the user typed it, a web page did not. But a link's server closed with
  Alt+W and brought back with `/connect` stays a link's server.

The config file stays the user's file. honk writes it in two cases only,
and both happen when the user asks:

- Picking a theme saves `"theme"`. This was already true.
- `/save` copies the current server into the `servers` array of the config.
  It saves the login honk uses on that server, if it has one: `username`,
  `password`, and `authMethod`. That is the login from `--password`, or from
  `/register` and `/verify`. A new entry gets the channels with their keys, in the
  config's form: `"channels": { "#honk": {}, "#locked": { "key": "sekrit" } }`.
  `/save` prints one line, such as "Saved HonkLab
  to /home/goose/.config/honk/config.json.", and never the password. When
  the file gets a password or a key, honk makes it mode 0600, so only you can
  read it (not on Windows).
- When the config already has that server (the same host and port), `/save`
  updates its entry instead: only the keys a command changed in this run.
  That is `username`, `password` and `authMethod` after `/register` or
  `/verify`, and `tlsFingerprint` after `/trust` or `/connect -fingerprint`.
  The login honk loaded at start may be old, because you may have edited the
  file since, so `/save` does not write it back. It never rewrites `nick`, `channels` or any other key, because
  the nick honk runs with may be a fallback such as `goose_`, and it never
  deletes a key. It prints "Updated HonkLab in ...", or "HonkLab in ... is
  already up to date." and writes nothing. A different server with the same
  id stays an error. So do several entries with the same host and port when
  none has this server's id: they may be two accounts, and honk can't tell
  which one to write.

To write the config, honk reads the file again at that moment. It changes
the text, not a parsed copy, so spacing and key order stay the same. It
parses the result before it writes, writes a temporary file, and renames it
over the old one, following a symlink. If the file is not valid JSON, honk
writes nothing and says why.

## Why not write the config every time

WeeChat and irssi save their whole config when they quit. When the user
edited the file while the client ran, one of the two copies is lost; irssi
writes `config.autosave` instead in that case. honk's config is JSON that
people write by hand and keep in dotfiles repositories. A file that changes
by itself is a surprise there.

## Considered options

- **Only print the JSON to paste into the config.** Honest about who owns
  the file, but someone who is not a regular IRC user must then edit JSON to
  keep a server. Printing a password would also put it on the screen and in
  the Log.
- **Save the server but never its password.** The user must then add the
  password to the JSON by hand. After `/register`, that is the one step left
  before honk logs in at every start, and it is easy to get wrong. The user
  types `/save`, so the user asks for the password to be written.
- **Ask after the first connection: "Save this server?".** It interrupts the
  first connection, which is the moment honk tries to make easy. Most clients
  do not ask: WeeChat, irssi and The Lounge save without a question.
- **Never save a channel key.** A key would then be a password in
  state.json, which honk writes by itself. But a key is not a login: everyone
  in the channel knows it, and it is often in the topic. Without it, a keyed
  channel fails at every start, and the user must type `/join #chan key`
  again each time. irssi, WeeChat and HexChat all save keys with the channels
  they join.
- **A separate `servers.json`.** `state.json` already keeps the open DMs, the
  pins and the renamed channels by server id, and has the same rules: a
  missing or broken file means nothing is remembered, and it never stops
  honk.
- **A list of recently closed servers, apart from the sidebar.** A second
  list is one more idea to learn. `/connect` with the host brings a server
  back.

The research is in `docs/research/first-connect.md`, section 6.
