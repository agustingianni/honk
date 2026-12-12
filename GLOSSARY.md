# honk

honk is a terminal IRC client. These are the words its code, issues, and docs
use for the things a user sees and the things honk keeps.

## Where lines come from

**Server**:
One entry in the config that honk connects to, named by its `id`.
_Avoid_: connection, account

**Setting**:
One top-level key of the config file that holds one value, such as `bell` or
`joinPart`. The settings screen edits it. Its scope says where `/reload`
applies it: in the **Core**, in the **Client**, or not at all, when it waits for
the next start. The **Client** owns the settings: it saves them, runs `/reload`,
and hands the **Core** the ones whose scope is core.
_Avoid_: option, preference, config key (`servers`, `logs` and the other keys
that hold an object are config keys, but not Settings)

**Network**:
An IRC network, such as Libera.Chat, reached through a **Server**. Behind a
**Bouncer**, each **Server** entry reaches one **Network**.
_Avoid_: server (when you mean the network)

**Bouncer**:
A program, such as soju or ZNC, that stays connected to a **Network** for you
and keeps the **Lines** you missed.
_Avoid_: proxy, BNC

## What the user sees

**Buffer**:
One conversation in honk: a channel, a **DM**, or the status buffer of a
**Server**.
_Avoid_: window, tab, pane, room

**DM**:
A **Buffer** for private messages with one nick. A new nick means a new **DM**.
_Avoid_: query, PM, private chat

**DCC chat**:
A **Buffer** named after the other person with "=" in front, such as `=bob`,
for a chat that goes straight between two computers, not through a **Server**.
It opens only when you accept a DCC offer, and is not kept in the **Log**.
_Avoid_: direct chat, private chat

**Pinned buffer**:
A channel or **DM** that you chose to keep in the Pinned section at the top of
the sidebar, apart from its **Server**'s group. `*status` is never pinned.
_Avoid_: starred, favorite

**Command hint**:
The dimmed text after the cursor while you type a slash command: the arguments
still to type, what the command does, and an example.
_Avoid_: ghost text, autosuggestion, placeholder

**Line**:
One entry in a **Buffer**: a **Chat line** or an **Event**.
_Avoid_: message (except for the "message" kind of Chat line), entry, row

**Chat line**:
A **Line** someone wrote: a message, an action (/me), a notice, or a topic.
_Avoid_: text, post

**Event**:
A **Line** that records something happening, not something said: a join, part,
quit, nick change, kick, or mode change in a channel.
_Avoid_: status line, system message

**Folded run**:
Three or more joins, parts, and quits in a row, shown as one **Event** line, such
as "carol, dave joined  <- frank quit". A **Chat line**, a nick change, a kick, or
a divider ends a run. The quits of a netsplit, or the joins of a netjoin, fold
apart from other Events and name the two servers, such as
"ann, ben +298 quit (netsplit irc.a <-> irc.b)". Only the display folds: the
**Buffer** and the **Log** keep each **Event**.
_Avoid_: collapsed events, batch, group (a group is a nick's **Chat lines** in a
row, each after the first with its nick drawn dim)

**Echo**:
The **Network**'s copy of a **Line** you sent, which confirms that it arrived.
_Avoid_: ack, receipt

**Mention**:
A **Chat line** from someone else that names your nick or one of your
**Highlight words**, in a channel or in a **DM**. A kick of you is a Mention too,
though it is an **Event**.
_Avoid_: highlight, ping

**Line for you**:
A **Mention**, or any **Chat line** someone else sent in a **DM**. It notifies,
rings the bell, and marks its **Buffer** in the sidebar. A **Line** that names the
nick you had before a reconnect is also for you: a live one while honk waits to
take that nick back, and an unread one from **History** that came while you were
away.
_Avoid_: personal line, alert

**Mentions list**:
The omnibox mode (Alt+M, `/mentions`) that lists your unread **Mentions** and the
**DMs** with unread **Lines**, then the **Mentions** you read in the last 7 days.
_Avoid_: inbox, notifications

**Highlight word**:
A word or phrase from the `highlights` config, such as "deploy failed". A
**Chat line** from someone else that contains it as a whole word, in any case,
is a **Mention**, as one with your nick is.
_Avoid_: keyword, trigger

**Offline time**:
The time from honk losing a registered connection to a **Server** until it
registers again. Each channel and **DM** shows it as a divider after its last
**Line** from before the drop. Kept only while honk runs, not in the **Log**.
_Avoid_: outage, downtime, gap (a gap is missing **History**)

**Redacted line**:
A **Chat line** that its author or an operator deleted after it was sent.
_Avoid_: deleted message, removed line

**Bridge bot**:
A nick in a **Server**'s `bridges` list: a bot that copies messages from
another network, such as Discord, into a channel, with the real name in the
text: `<alice> morning`.
_Avoid_: relay bot, bridge (alone)

**Relayed line**:
A **Chat line** from a **Bridge bot** that honk shows under the real name, with
the bot after it: `alice@d  morning`. The **Log** keeps it as the bot sent it.
_Avoid_: bridged message, puppet (a puppeting bridge gives each person a real IRC nick)

## What honk keeps

**Log**:
honk's own record on disk of the **Lines** from every **Network**, kept
across restarts and searchable.
_Avoid_: history, archive, backlog, database

**History**:
**Lines** that a **Network** or **Bouncer** sends again when honk asks, to
fill a gap.
_Avoid_: backlog, playback, log

**Replay**:
A **Line** that arrives again, through **History** or a **Bouncer**, after
honk may already have it.
_Avoid_: duplicate (a duplicate is a Replay that was wrongly kept)

**Sync marker**:
For each **Network**, the time up to which its **History** is already in the
**Log**.
_Avoid_: last seen, checkpoint

**Backfill**:
The one time copy of a **Network**'s older **History** into the **Log**, the
first time honk sees that **Network**, up to 10,000 **Lines** per **Buffer**.
_Avoid_: import, initial sync

**Retention**:
How long the **Log** keeps **Chat lines** and **Events** before removing them.
_Avoid_: expiry, cleanup

**Context view**:
A read-only view of the **Log** around one search result, apart from the live
**Buffer**.
_Avoid_: preview, jump view

**Channel list**:
The channels a **Server** reports for LIST, and the picker (Alt+L, `/list`)
that searches them and joins one. The last complete list is saved in the state
folder, so the picker shows it at once after a start, for up to 7 days.
_Avoid_: channel directory, channel browser

## Where honk runs

**Core**:
The long-running honk process (`honk serve`) that owns the IRC connections,
the **Log**, read markers and the open **Buffers**. See ADR 0008.
_Avoid_: server (a **Server** is an IRC server), daemon, backend

**Client**:
A honk process, web page or phone app attached to the **Core**: the TUI over
a Unix socket, the web UI or the iOS and Android apps over a WebSocket. Each
has its own active **Buffer**.
_Avoid_: client (when you mean another IRC client of the same **Bouncer**;
say "your other IRC clients")

**Device**:
A browser or phone app that logged in by pairing. `honk devices` lists them.
See ADR 0009 and ADR 0011.
_Avoid_: session (a Device's cookie or token is its session), user

**Push relay**:
The service the honk project runs that takes Web Push from a **Core** and
passes it to Apple's or Google's push service for the phone apps. It cannot
read the text. See ADR 0011.
_Avoid_: push server, gateway
