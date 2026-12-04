---
title: Commands
description: Type slash commands with hints, and the commands for channel operators.
---

While you type a command, honk shows dimmed after the cursor the arguments
still to type, what the command does and, before any argument, an example:

```
❯ /join   <#channel>[,#more] [key]  - Join channels  e.g. /join #rust
❯ /connect irc.libera.chat   [port] [nick] [#channel...]  - Connect to a server
```

On a narrow screen it shows what fits, the arguments first. Flags such as
`-notls` show while you type a `-`.

`/topic` works on the channel you are in, or on the one you name first, from any
buffer of that server:

```
/topic Release on Friday          sets the topic of this channel
/topic #rust Release on Friday    sets the topic of #rust
/topic #rust                      shows the topic of #rust
/topic -delete #rust              clears the topic of #rust
```

A topic that starts with a channel name names the channel twice:
`/topic #rust #rust is the place`.

`/echo` shows your own text in the buffer you are in, and sends nothing. honk
does not keep it in the Log, so it is gone at the next start:

```
/echo deploy at 5
```

Some commands also answer to the names other IRC clients use, so a line from
an irssi or HexChat setup works as it is: `/quote` is `/raw`, and `/ns` and
`/cs` message NickServ and ChanServ. There is no `/server`: in those clients its
third word is the server password, and `/connect` would send it as your nick.

```
/ns identify goose hunter2    same as /msg NickServ identify goose hunter2
/cs op #honk                  same as /msg ChanServ op #honk
```

They hide a password as `/msg NickServ` does.

For channel operators, honk has the usual commands. Each works on the channel
you are in, and `/help kick` explains one:

```
/kick troll spam            remove troll from this channel, with a reason
/ban troll                  ban troll; /unban takes the ban away
/kickban troll              ban troll, then kick them
/op alice bob               make alice and bob operators; /deop undoes it
/voice alice                let alice talk in a moderated channel; /devoice undoes it
/halfop alice               give alice halfop; /dehalfop undoes it
/mode +m                    set a channel mode
/banlist                    show the ban, exception, invite and quiet lists
/invite alice               invite alice to this channel
```

To look people up, use `/whois`, `/whowas` (for someone who left), `/who` and
`/names`.
