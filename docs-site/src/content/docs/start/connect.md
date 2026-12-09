---
title: Connect to a server
description: Connect from the command line or from inside honk, and keep servers for the next start.
---

Connect to one server from the command line:

```sh
honk --server irc.libera.chat --nick goose --channel '#honk'
honk ircs://irc.libera.chat/#honk
```

A link on the command line may come from a web page, so honk does not join its
channels by itself. It opens `#honk` and shows "Press Enter to join #honk on
irc.libera.chat." Press Enter there to join. A channel in your config, or one
honk remembers for that server, joins as usual. So does a `--channel` that you
type, and a link that you type with `/connect`.

## From inside honk

Or start honk and connect from inside it. With no servers, honk opens on a
welcome screen: choose your nick, then Libera.Chat, OFTC, another server, or the
demo, and press Enter. Once honk logs in, the server's channel list opens. To
type a command there instead, type `/`. honk uses TLS on port 6697 and your
user name as the nick, unless you give a port or a nick:

```
/connect ircs.overthewire.org #wargames
/connect irc.libera.chat #honk alex
```

honk tells the words apart by how they look: digits are a port, a word that
starts with `#` or `&` is a channel, and the first other word after the host is
your nick. So the word after the port is your nick. In irssi
(`/connect host port password nick`) and HexChat (`/server host port password`),
that word is a password:

```
/connect irc.example.org 6697 secret
```

In honk, this logs in with the nick `secret` and no password. A password of
only digits is read as a second port, so `/connect irc.example.org 6697 123456`
stops with an error. honk ignores a password in a URL, such as
`ircs://alex:secret@irc.example.org`.

`/connect` cannot take a password. To log in with one, start honk with
`--password`: `honk --server irc.example.org --nick alex --password secret`.
Then type `/save` to keep the server and its password (see below). Or add the
server with `/connect`, type `/save`, and add `"password"` (SASL) or
`"serverPassword"` to that server in your config file.

`/connect` also takes the forms that web pages and other clients print, such as
`/connect -ssl ircs.overthewire.org 6697`, `irc.libera.chat/6697`, and
`ircs://` or `irc://` URLs. An IPv6 host goes in brackets when a port follows it,
as in `/connect [2001:db8::1]:6697` or `ircs://[2001:db8::1]/`; alone it needs
none: `/connect 2001:db8::1`. honk uses TLS on any port, except 6667, which
means plain text. To connect without TLS on another port, add `-notls`. If the
port has no TLS, honk stops and shows the command to type:

```
irc.example.org:7000 does not offer TLS.
honk stopped reconnecting.
Without TLS, anyone on the network path can read your messages. To connect anyway, type:
  /connect -notls irc.example.org 7000
Or add this to the server in your config, then start honk again:
  "tls": false
```

The same rule holds for `--server` and for a server in the config file. So a
config server with `"port": 6667` and no `"tls"` connects without TLS; add
`"tls": true` if your server offers TLS on 6667. honk checks the port in plain
text, with `CAP LS`, only after a TLS hello fails, and never for a server that
asked for TLS with STS.

## Servers honk remembers

honk remembers a server you add with `/connect` or `--server`, once it logs
you in. At the next start, it comes back with the channels you were in, and it
connects if it was connected when you quit honk:

```
Connected to ircs.overthewire.org:6697 (TLS) as goose.
honk will remember ircs.overthewire.org and connect to it at the next start.
To keep it in your config file, type:
  /save
To forget it, type this here:
  /close
```

After `/disconnect`, it comes back disconnected. Typing `/close` in its
*status forgets it; Alt+W or a middle click closes it for this run only. honk keeps these servers in its state file,
`~/.local/state/honk/state.json`, not in your config, with one list for each
config file: `honk --config test.json` does not connect to the servers you use
every day. It saves the channels you are in, with their keys: after
`/join #locked sekrit`, the next start joins `#locked` with `sekrit`. Only you
can read the file (not on Windows). When `/save` adds the server to your config
file, it writes the keys with the channels. honk never saves a login password there, so a server you
first add with `--password` is not kept in state.json: type `/save` to keep it
in your config file. If you later add the same host and port to your config, the config's
entry replaces the remembered one.

A server you open with a link, such as `honk ircs://irc.example.org/#rust`,
is for this run only, because a web page can make that link. honk does not
open it at the next start. A link to a server honk remembers or has in the
config uses that server, and its nick changes nothing that honk saves. Its
channels wait for you to press Enter in them. `/save` keeps a server from a
link.

## Save a server and its login

To keep the server in your config file instead, type `/save`. honk adds it
to `"servers"`, with the channels you are in:

```
/save
Saved OverTheWire to /Users/goose/.config/honk/config.json.
```

```json
{ "id": "ircs.overthewire.org", "name": "OverTheWire", "host": "ircs.overthewire.org", "nick": "goose", "channels": { "#wargames": {} } }
```

`/save` also saves the login honk uses on that server, if it has one: from
`--password`, or an account you just made with `/register`:

```
/register * correct-horse
Registered the account goose: Account successfully registered.
Until honk quits, it logs in as goose each time it reconnects to HonkLab.
Type /save to log in at every start.
/save
Saved HonkLab to /Users/goose/.config/honk/config.json.
```

The entry then has `"password"` and `"authMethod": "sasl"`, and after
`/register` also `"username"`, so honk logs in at every start. honk never prints the password. When the file
gets a password, honk makes it mode 0600, so only you can read it.

When the server is in your config file already, `/save` updates its entry. It
writes only what you changed with a command since honk started: the login from
`/register` or `/verify`, and a `tlsFingerprint` from `/trust`. Your other keys
stay as you wrote them, also `"nick"`, and also a password you changed in the
file while honk ran:

```
/save
Updated HonkLab in /Users/goose/.config/honk/config.json.
```

```json
{ "id": "lab", "host": "lab.example", "nick": "goose", "username": "goose", "password": "correct-horse" }
```

The entry had `"id"`, `"host"` and `"nick"`; `/save` added the last two keys.
When nothing changed, it says "HonkLab in ... is already up to date." and
writes nothing.

At the next start, honk opens on the buffer you had on screen when you quit,
such as `#rust` on libera. A channel shows once honk has joined it; until then
you see its server's *status. If that channel is no longer in your config, or
honk can't join it, honk opens as before: on the first channel it joins.

## The offline demo

To look around first, without connecting anywhere, run the offline demo. It has
made-up networks, channels and people, and sends nothing over the network:

```sh
honk --demo
```
