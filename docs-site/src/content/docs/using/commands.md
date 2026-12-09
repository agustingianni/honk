---
title: Commands
description: Type slash commands with hints, and the commands for channel operators.
---

Type a command in the input line, starting with `/`. These are the ones you
need first. `/help` lists them all, and `/help join` explains one.

| Command | Does |
|---|---|
| `/join #rust` | Join a channel. `/join #secret hunter2` joins a channel that has a key (here hunter2), and `/join #a,#b` joins several |
| `/part` | Leave this channel, or close this DM. `/part #rust bye` leaves another, with a reason |
| `/msg alice hi` | Open a DM (a private message) with alice, and send "hi". `/query alice` opens it only |
| `/me waves` | Send an action, shown as "goose waves" |
| `/nick goose_` | Change your nick |
| `/away lunch` | Set yourself away. `/away` alone brings you back |
| `/whois alice` | Look someone up |
| `/list rust` | List the channels on this server, searched for "rust" (see [Channel list](/honk/docs/using/channel-list/)) |
| `/mentions` | List your unread mentions on every server (see [Mentions](/honk/docs/using/mentions/)) |
| `/connect irc.libera.chat` | Connect to another server (see [Connect to a server](/honk/docs/start/connect/)) |
| `/register you@example.org pw` | Register your nick (see [Register your nick](/honk/docs/config/nicks-and-login/#register-your-nick)) |
| `/settings` | Change settings (see [Settings screen](/honk/docs/config/settings/)) |
| `/close` | Close this channel or DM. In `*status`, close the server |
| `/update` | Check for a newer release of honk now (see [Install](/honk/docs/start/install/)) |
| `/quit` | Quit honk at once. Ctrl+C twice on an empty input does the same |

A word in this page: a buffer is one channel, one DM, or a server's `*status`,
where the server's own messages go. Each has a row in the sidebar.

## Hints as you type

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
