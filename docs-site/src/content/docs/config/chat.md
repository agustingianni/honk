---
title: Chat
description: Highlight words, away users, bots, the ignore list, pasting, and lag.
---

## Highlight words

A channel line that names your nick is a mention: honk colors the line, marks
the channel in the sidebar, and sends a notification. To get the same for
other words, list them in `highlights` at the top level of the config file. A
server's own `highlights` add words for that server only:

```json
{ "highlights": ["honk", "c++"],
  "servers": [{ "id": "work", "host": "irc.example.org", "nick": "goose",
                "highlights": ["deploy failed"] }] }
```

With this config, `<alice> anyone tried Honk?` is a mention on every server,
and `<bob> Deploy failed on web1` is one on `work`. A word matches only as a
whole word, in any case: `honk` matches `Honk!` and `[honk]`, but not
`honking`. A word can
hold spaces, and characters such as `+` and `.` match as they are. Your own
lines are never mentions. An empty word is a config error.

## Away users

The user list shows away users dimmed, and you too while you are `/away`.
honk learns who is away from a WHO it sends after it joins a channel, and then
from each AWAY the server sends when someone leaves or comes back. This needs
a server with the IRCv3 `away-notify` capability. Without it, nothing tells
honk when someone comes back, so it dims no one but you.

## Bots

A nick is a bot when its message or notice carries the IRCv3 `bot` tag, when
`/whois` says it is one, or when the WHO that honk sends after it joins a
channel has the server's bot flag for it. honk then draws a gear before the nick, on its
lines and in the user list (`[b]` in ASCII mode):

```text
14:02      ⚙ci │ build passed
14:02    alice │ nice
```

honk keeps the mark for each server until the bot quits. A nick change keeps
it on the new nick. Lines from a bot count as unread like any other line. To
leave them out of the unread count, set `countBotUnread` to false:

```json
{ "countBotUnread": false, "servers": [] }
```

A bot line that is a mention, such as one that names your nick, still marks
the buffer and notifies you.

## Ignore list

`/ignore spambot` hides the lines of `spambot` on the server you are on. They
do not show, do not count as unread, do not notify, and a DM from them opens no
buffer. An entry is a nick or a `nick!user@host` mask with `*` and `?`, and
then the types of line it hides: `msgs`, `notices`, `ctcp`, `joins` (joins,
parts, quits and nick changes) and `invites`. With no type it hides all of
them. Names match the way the server compares them, so on most servers
`Foo[` also matches `foo{`.

```text
/ignore spambot              -> hide every line of spambot
/ignore *!*@1.2.3.4 ctcp     -> drop CTCP queries from that host; honk does not answer them
/ignore                      -> list the entries
/unignore spambot
```

honk saves the list in the server's entry of the config file:

```json
{ "servers": [{ "id": "work", "host": "irc.example.org", "nick": "goose",
                "ignore": ["spambot", "*!*@1.2.3.4 ctcp"] }] }
```

For a server you added with `/connect`, the list holds until honk quits; `/save`
writes the server to the config file with its list. The [log](/honk/docs/using/log/) still
keeps ignored lines, so `/unignore` loses nothing: they show again the next time
the buffer loads from the log. The log keeps only the nick of a line, so there
an entry for a host hides nothing. When the server offers `SILENCE`,
`/ignore -server spambot` also asks it to drop their messages, until you
disconnect.

## Pasting

A paste with line breaks goes out at once if it has 5 lines or fewer. A bigger
paste asks first, in a dialog over the chat, because everyone in the channel
sees it and it can't be taken back:

```text
Paste 40 lines to #honk?
It goes out as 3 messages. Everyone in #honk will see it.

fn main() {
    let names = ["goose", "duck", "swan"];
    ...
... and 34 more lines

                                   Enter Send 40 lines   Esc Cancel
```

The first lines are there so you notice a wrong clipboard. Esc gives back what
you had typed before the paste. On a server with draft/multiline, a paste goes
out as one message, or as several when it is bigger than the server allows in
one, up to 100 lines. Without it, each line is its own message, up to 10 lines.
A bigger paste is refused, with no question.
To ask from another number of lines, or never (`0`):

```json
{ "pasteConfirmLines": 20, "servers": [] }
```

## Lag

Every 30 seconds honk sends the server a PING and times how long the PONG takes
to come back. When that lag is above 1 second, the status bar shows it after
your nick, such as `nick: goose  lag 1.4s`. Above 5 seconds it turns yellow.
While a PONG is late, the number keeps growing each second, so a link that
stopped working shows it. Through a bouncer such as soju or ZNC, this is the
lag to the bouncer, not to the network behind it.

To show the lag only above another number of seconds:

```json
{ "lagThreshold": 3, "servers": [] }
```

`0` shows it all the time, and `false` never. honk measures the lag either way.
A change applies at once in `/settings`, or after `/reload`.
