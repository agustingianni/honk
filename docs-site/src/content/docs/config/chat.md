---
title: Chat
description: Highlight words, join and part lines, away users, bots, bridge bots, the ignore list, and pasting.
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

## Join and part lines

Three or more joins, parts and quits in a row show as one line, such as
`carol, dave joined ← frank quit`. To also hide the lines of people who are not
talking:

```json
{ "joinPart": "smart", "servers": [] }
```

| Value | Shows |
|---|---|
| `"all"` | every join, part and quit line (the default) |
| `"smart"` | a line only if that person sent a message, an action or a notice in the channel within 10 minutes before or after it |
| `"none"` | no join, part or quit lines |

So with `"smart"`, someone who joins and then talks keeps their join line.
Your own joins, kicks and nick changes always show. The lines are only hidden:
change the setting, in `/settings` or with `/reload`, to see them again.

## Away users

The user list shows away users dimmed, and you too while you are `/away`.
honk learns who is away from a WHO it sends after it joins a channel, and then
from each AWAY the server sends when someone leaves or comes back. This needs
a server with the IRCv3 `away-notify` capability. Without it, nothing tells
honk when someone comes back, so it dims no one but you.

## Bots

A nick is a bot when its message, notice or join carries the IRCv3 `bot` tag,
when `/whois` says it is one, or when the WHO that honk sends after it joins a
channel has the server's bot flag for it. So a quiet bot that joins after you is
marked as it joins, on servers that tag a bot's join, as UnrealIRCd, Ergo and
Solanum (Libera) do. honk then draws a gear before the nick on its
lines (`[b]` in ASCII mode):

```text
14:02     ⚙︎ ci │ build passed
14:02    alice │ nice
```

In the user list, bots get their own section under the people, so they need no gear
there. A bot keeps its mode prefix, such as `@` for an op, and the title bar counts
the two apart, as in "2 users, 1 bot":

```text
USERS (2)
 @alice
  goose

BOTS (1)
 @ci
```

honk keeps the mark for each server until the bot quits. A nick change keeps
it on the new nick. Lines from a bot count as unread like any other line. To
leave them out of the unread count, set `countBotUnread` to false:

```json
{ "countBotUnread": false, "servers": [] }
```

A bot line that is a mention, such as one that names your nick, still marks
the buffer and notifies you.

## Bridge bots

Some channels have a bridge bot that copies messages from Discord, Matrix or
Telegram into the channel. Every bridged message comes from the bot's nick,
with the real name in the text. List the bot in the server's `bridges`, and
honk shows each of its lines under the real name, with the bot dimmed after
it:

```text
before:  14:02        d │ <alice> morning
after:   14:02  alice@d │ morning
```

```json
{ "servers": [{ "id": "work", "host": "irc.example.org", "nick": "goose",
                "bridges": ["d"] }] }
```

To add or remove a bot without editing the file, right-click its nick and pick
"Treat d as a bridge" or "Stop treating d as a bridge". The lines already on
screen change at once.

honk reads the two formats that bridges use by default: `<alice> text`
(discord-irc) and `[discord] <alice> text` (matterbridge). It leaves out the
colors and zero-width spaces that bridges put in a name. Other lines from the
bot, such as `alice joined the Discord`, notices, actions, and DMs from the
bot stay as the bot sent them.

A relayed name is not on IRC, so a click on it opens no DM. Its right-click
menu offers to search its messages, to ignore it, and a `/whois` of the bot.
An `ignore` entry with only a nick, such as `"alice"`, also hides the relayed
lines of that name; an entry with a user or host never does. `from:alice`
in the log search finds them too.

When the bot is away, anyone can take its nick and post `<yourfriend> hi`. A
mask such as `"d!*@bridge.example.org"` keeps a fake bot's lines as they are.
The log keeps only the nick of a line, so with a mask, lines that load from
the log, as when a buffer opens, also stay as the bot sent them.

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
you had typed before the paste, and keeps the paste: Ctrl+Y asks about it again,
in any buffer. A paste with a password, such as `/oper`, is not kept. On a server with draft/multiline, a paste goes
out as one message, or as several when it is bigger than the server allows in
one, up to 100 lines. Without it, each line is its own message, up to 10 lines.
A bigger paste is refused, with no question.
To ask from another number of lines, or never (`0`):

```json
{ "pasteConfirmLines": 20, "servers": [] }
```
