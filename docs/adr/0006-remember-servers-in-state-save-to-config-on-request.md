# honk remembers the servers you connect to, and writes the config only when you ask

A **Server** you add while honk runs, with `/connect` or a URL on the command
line, is remembered in honk's state file, `~/.local/state/honk/state.json`,
under the key `servers`. honk writes it there by itself, the first time the
server logs you in (001). A typo such as `/connect irc.libera.chta` is never
saved.

```json
"servers": {
  "/home/goose/.config/honk/config.json": [
    { "id": "ircs.overthewire.org", "host": "ircs.overthewire.org", "port": 6697, "tls": true,
      "nick": "goose", "channels": ["#wargames"], "name": "OverTheWire", "connect": true }
  ]
}
```

- At the next start, each remembered server comes back in the sidebar. It
  connects if it was connected when honk quit. After a `/disconnect` it comes
  back disconnected. Open DMs already come back this way.
- Its channels are the channel buffers you had open on it. `/join` adds one,
  and `/part` or `/close` removes it.
- A typed `/close` in its *status forgets it. Alt+W and a middle click close
  it for this run only, as they do for a config server.
- No password is ever saved. Passwords and SASL belong in the config, so a
  server added with a password (`--password`) is not remembered: honk could
  not log in the same way at the next start.
- A certificate pin set with `/trust` or `/connect -fingerprint` is saved: it
  is not a secret, and without it the server fails its TLS check at the next start.
- Each config file has its own list, keyed by its path. A test run with
  `--config test.json` does not connect to the servers of the usual config.
- Running `honk ircs://host` again for a remembered server keeps what honk
  remembered, its nick too unless the URL names one, and adds the channels of
  the URL.
- Two honk processes that share a state file each write the whole file, so
  the one that saves last wins. This was already true for the open DMs and
  the pins.
- The config wins. A config server with the same host and port replaces the
  remembered one, and the remembered one is dropped.

The config file stays the user's file. honk writes it in two cases only,
and both happen when the user asks:

- Picking a theme saves `"theme"`. This was already true.
- `/save` copies the current server into the `servers` array of the config.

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
  keep a server. `/save` prints what it wrote, so it teaches the same thing.
- **Ask after the first connection: "Save this server?".** It interrupts the
  first connection, which is the moment honk tries to make easy. Most clients
  do not ask: WeeChat, irssi and The Lounge save without a question.
- **A separate `servers.json`.** `state.json` already keeps the open DMs, the
  pins and the renamed channels by server id, and has the same rules: a
  missing or broken file means nothing is remembered, and it never stops
  honk.
- **A list of recently closed servers, apart from the sidebar.** A second
  list is one more idea to learn. `/connect` with the host brings a server
  back.

The research is in `docs/research/first-connect.md`, section 6.
