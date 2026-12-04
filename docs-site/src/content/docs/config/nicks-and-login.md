---
title: Nicks and login
description: Other nicks, commands after connecting, SASL, passwords from a password manager, and client certificates.
---

## Register your nick

On most networks, anyone can take any free nick. To keep yours, register it:
the network makes an account named after your nick, and from then on you log
in to it with a password. Networks run this through a service called NickServ.

```
/register you@example.org correct-horse
```

`/register` makes the account on servers that offer it (the IRCv3
`draft/account-registration` capability, as Ergo does). Give `*` instead of
the email address if the server needs none. When the server emails you a code,
finish with `/verify <account> <code>`. Then type `/save`, so honk logs in at
every start (see [Save a server and its login](/honk/docs/start/connect/#save-a-server-and-its-login)).

A server without that capability answers:

```
irc.example.org does not let honk create an account. Its NickServ may: /msg NickServ HELP REGISTER
```

There, register through NickServ, as its help explains. On Libera.Chat:

```
/msg NickServ REGISTER correct-horse you@example.org
```

Then follow the email, and put the password in your config file so that honk
logs in with SASL at every start (see [Log in](#log-in)).

## Other nicks

When the server refuses your `nick` at login, because someone else has it or
the server holds it, honk tries each nick in `altNicks`, in order. When the
server refuses them all, honk adds `_` to your nick, up to three times, and
then stops. honk never sends the same nick twice at one login. When the server
calls your nick erroneous (432), which some servers do for a nick held for
services, honk tries only `altNicks`, and adds no `_`. `/nick` and the saved config keep your `nick`.

```json
{ "id": "libera", "host": "irc.libera.chat", "nick": "goose", "altNicks": ["goose_", "gooseirc"] }
```

```
433 goose    -> NICK goose_
433 goose_   -> NICK gooseirc
001 gooseirc    (you are gooseirc)
```

Often the nick is taken by your own ghost: after a dropped connection, the old
session stays online until the server's ping timeout, which can take a few
minutes. So when the server refused `nick` as taken, honk watches it with
IRCv3 MONITOR and takes it back when it goes offline. *status then says
`You are goose again.` honk tries once each time the nick goes offline, so two
clients that want the same nick never take it back and forth. After a `/nick`
you type, honk stops until the next login. Behind a Bouncer, or on a server
without MONITOR, honk does nothing. `"regainNick": false` turns it off.

```
433 * goose :Nickname is already in use
NICK goose_
001 goose_
MONITOR + goose                  (honk watches the nick it wanted)
731 goose_ :goose                (the ghost timed out)
NICK goose
:goose_!u@h NICK goose           (you are goose again)
MONITOR - goose
```

## Commands after connecting

`onConnect` is a list of slash commands that honk runs, in order, each time it
logs in to the server: at the start, and again after each reconnect, when the
server's welcome (its MOTD) ends. They run before honk joins the channels, so a
`/mode` that hides your host is set before anyone sees you join. Each runs as if
you typed it in the server's *status, but it does not move you to another
buffer. When honk refuses a command, it says why in *status, and the next one
still runs. An error from the server shows where its errors always show. A line
without `/` is a config error. Channels go in `channels`, not in a `/join` here:
honk rejoins those by itself after a reconnect.

```json
{ "id": "lab", "host": "irc.example.org", "nick": "goose",
  "onConnect": ["/mode goose +x", "/msg bot hi"] }
```

```
376 goose        (end of the MOTD)
MODE goose +x
PRIVMSG bot hi
JOIN #honk
```

A `/msg` here opens its DM, as a typed one does. A `/msg NickServ IDENTIFY`
reaches the Log as `IDENTIFY (hidden)`, and `/oper` and `/raw PASS` are never
written down.

`/delay <seconds>` in the list waits before the next line, for a server that
needs time to answer one line before the next one makes sense. It takes more
than 0 and at most 60 seconds, such as `/delay 2` or `/delay 0.5`. The channels
wait too: honk joins them after the last line. A disconnect during a delay
stops the rest of the list, and the next login runs it again from the top.
`/delay` works only here: typed, honk refuses it.

```json
"onConnect": ["/msg BotServ LOGIN goose pw", "/delay 3", "/msg bot !op"]
```

```
376 goose        (end of the MOTD)
PRIVMSG BotServ :LOGIN goose pw
                 (3 seconds)
PRIVMSG bot !op
JOIN #honk
```

In a line, `$nick` is the nick honk logged in with, which is not always your
`nick`: when the server refuses it, honk takes one from `altNicks`. Only the exact
lowercase word `$nick` changes: `$nickname`, `$NICK` and `$$` stay as you wrote
them, so a password with `$` in it is safe.

```json
{ "id": "lab", "host": "irc.example.org", "nick": "goose", "altNicks": ["goose_"],
  "onConnect": ["/mode $nick +x"] }
```

```
433 goose        (goose is taken)
001 goose_       (you are goose_)
376 goose_       (end of the MOTD)
MODE goose_ +x
```

## Log in

With a `password`, honk logs in with SASL unless `authMethod` says otherwise.
`sasl` uses SCRAM-SHA-512 or SCRAM-SHA-256 when the server lists one (Libera
lists SCRAM-SHA-512, Ergo SCRAM-SHA-256), and PLAIN otherwise. With SCRAM the
password itself never goes to the server, and the server proves that it knows
your password too; when that proof is wrong, honk stops and does not try PLAIN.
When the server refuses SCRAM (an account may have no SCRAM key yet), honk
tries PLAIN once on the same connection, if the server lists it.
`scram` uses SCRAM only, and stops on a server without it. `NickServ` sends
`/msg NickServ IDENTIFY <account> <password>` after the server welcomes you,
but first asks `WHOIS NickServ`. The password goes only when the reply says
NickServ is a network service (313, or 310 on ngIRCd). While services are down, anyone can take
the nick NickServ; then honk keeps the password and says why in *status:

```
NickServ does not show as a network service in WHOIS, so honk did not send your password: while services are down, anyone can take the nick. If you trust it, log in with /msg NickServ IDENTIFY.
```

Atheme hides the 313 of its clients on UnrealIRCd, and on InspIRCd with the
hideoper module, so on those networks the NickServ method never sends the
password. Use `sasl` there, which Atheme supports. When a server you log in to
with `NickServ` offers SASL with PLAIN or SCRAM, *status suggests `sasl` once
per run, except behind a bouncer, whose SASL logs you in to the bouncer.

An `authMethod` of `sasl`, `scram` or `NickServ` without a `password` or `passwordCommand` (in the config, or from
`--server host --password`) is an error, because honk would connect without
logging in. `--password` keeps the server's `authMethod`; `--sasl` switches it
to `sasl`, unless it is `scram` or `saslExternal`.

## A password from a password manager

To keep a password in a password manager instead of the config file, give the
command that prints it as `passwordCommand`. honk runs it when it connects
and uses the first line it prints as the password. Without `authMethod`, honk
logs in with SASL, as with `password`.

```json
{ "id": "libera", "host": "irc.libera.chat", "nick": "goose",
  "passwordCommand": ["pass", "show", "libera.chat/goose"] }
```

```json
"passwordCommand": ["security", "find-generic-password", "-s", "libera", "-w"]
"passwordCommand": ["op", "read", "op://Private/Libera/password"]
```

The command is a list of words, and honk runs it without a shell, so no word
needs quotes. For a pipe or a variable, write `["sh", "-c", "..."]`. The
command gets no terminal: a password manager that asks for a passphrase must
ask in a window, such as pinentry-mac for pass, or the fingerprint prompt of
1Password. A prompt in the terminal can't work. When the command fails, prints
nothing, or takes longer than 60 seconds, honk does not connect, says why in
*status, and stops until you type `/connect`. The message has the command's
last error line, never what it printed on its output. `serverPasswordCommand`
does the same for `serverPassword`. A server can't have both `password` and
`passwordCommand`, or both `serverPassword` and `serverPasswordCommand`.
`--password` on the command line replaces `passwordCommand` for that run.
`/save` never writes a password to a server with `passwordCommand`.

honk keeps the password in memory until it quits, as it keeps one from the
config. A reconnect that honk starts by itself, after a lost connection, a
network change or sleep, uses the kept password and does not run the command.
So a password manager behind a YubiKey does not ask for a touch while you are
away. honk runs the command again when you type `/connect`, and once more when
the server refuses the kept password, which may have changed. If the server
refuses a password the command just gave, honk stops. When several servers
have a command, honk runs them one after the other, never at the same time, so
you touch the key once for each, and each command gets its own 60 seconds.

Never write the password itself in the command, as in
`["sh", "-c", "echo hunter2"]`: it is then in your config file again, and any
user of the computer sees the command's words in `ps`.

## A client certificate

To log in with a client certificate (CertFP), set `authMethod` to
`saslExternal`, and set `tlsCert` and `tlsKey` to the paths of the certificate
and its private key, as PEM files. A relative path starts at the config file's
folder, and `~/` is your home folder. Both files can be the same file. honk
shows the certificate in the TLS handshake, and the server logs you in to the
account that has it, with no password. First add the certificate's
fingerprint to your account, for example with `/msg NickServ CERT ADD` while
you are logged in. To make a certificate and its key in one file, which
honk takes as both `tlsCert` and `tlsKey`:

```sh
openssl req -x509 -new -newkey rsa:4096 -sha256 -days 1096 -nodes \
  -subj "/CN=goose" -keyout ~/.config/honk/libera.pem -out ~/.config/honk/libera.pem
```

Connect once with your password, type `/msg NickServ CERT ADD`, then switch
the server to `saslExternal`. [Libera.Chat's guide](https://libera.chat/guides/certfp)
explains the same steps.

```json
{ "id": "libera", "host": "irc.libera.chat", "nick": "goose",
  "authMethod": "saslExternal", "tlsCert": "~/.config/honk/libera.pem", "tlsKey": "~/.config/honk/libera.key" }
```
