---
title: What others see
description: CTCP replies, typing notices, and what honk tells other people about you.
---

## CTCP replies

When someone sends you a CTCP VERSION, honk answers with its version and its
website, and nothing more. It does not tell your OS, your CPU or your time:

```
-> NOTICE alice :\x01VERSION honk v0.2.0 - https://agustingianni.github.io/honk/\x01
```

CLIENTINFO gets the list of requests honk understands:
`CLIENTINFO ACTION CLIENTINFO PING TIME VERSION`. PING gets back the text it
sent, so the other person can measure the round trip:

```
-> NOTICE alice :\x01PING 1733061802123\x01
```

TIME gets the time in UTC, which tells nothing about where you are:

```
-> NOTICE alice :\x01TIME 2026-12-01T14:03:22Z\x01
```

To send your local time with its offset instead, such as
`2026-12-01T15:03:22+01:00`, add `"ctcpTime": "local"` to the top level of the
config file. This tells others your time zone, so it is off unless you set it.
Nothing shows on your screen when someone asks.

honk answers only a request sent to you, not one sent to a channel. It answers
at most one request every 2 seconds on each server, so a flood of requests
can't make the server disconnect honk for flooding. To answer none at all, add
this to the top level of the config file:

```json
{ "ctcpReplies": false, "servers": [] }
```

To ask someone yourself, use `/ctcp` or `/ping`. The reply shows in the buffer
you are in:

```
/ctcp bob version     -> bob: VERSION WeeChat 4.1
/ping bob             -> bob: 184 ms
```

A CTCP reply that you did not ask for shows in *status, at most one every 2
seconds on each server.

## Typing

When someone in a channel or DM types, and their client sends typing notices
(Goguma, gamja and senpai do), honk shows it at the right end of the input
line, dimmed:

```
  libera/#honk > hello wor_              alice is typing
```

The text you type comes first: when it reaches the notice, the notice hides
until there is room again. A notice shows for 6 seconds after the last
"typing" from that person, or 30 seconds after "paused", and goes away at once
when they send their message, stop, leave or quit.

honk sends no typing notices of its own unless you add this to the top level
of the config file:

```json
{ "sendTyping": true, "servers": [] }
```

Then honk tells the channel or DM you type in that you are typing, at most
once every 3 seconds, and that you stopped when you clear the input without
sending. It tells nothing while you type a slash command other than `/me`.
Changing the key needs a restart of honk.

honk sends typing notices only to a server with the `message-tags` and
`labeled-response` capabilities whose `CLIENTTAGDENY` does not block `+typing`,
such as Ergo, InspIRCd, UnrealIRCd and soju. Libera.Chat blocks them. The
label tells honk which error answers a notice: a server refuses one as it
refuses a message (alice left, or you have no voice in a `+m` channel). honk
shows no such error, and sends that channel or DM no more notices until you
send it a message.

## What honk tells other people

A feature that tells other people something about you is off by default, and
one key turns it on ([ADR 0007](https://github.com/agustingianni/honk/blob/main/docs/adr/0007-features-that-tell-others-about-you-are-off-by-default.md)):

| What       | What others learn                                        | The key that changes it                     |
|------------|----------------------------------------------------------|---------------------------------------------|
| VERSION    | honk's version and website, nothing about your OS        | `"ctcpReplies": false` turns all CTCP replies off |
| PING       | your own text back                                       | `"ctcpReplies": false`                      |
| TIME       | the time in UTC; your local time only with the key       | `"ctcpTime": "local"`                       |
| Typing     | nothing; with the key, that you are typing in a channel or DM, and when you stop | `"sendTyping": true`         |
| DCC        | nothing: offers are ignored and you can't send, unless the key is set; then your IP address to whoever you accept from or send to | `"dcc": { "enabled": true }` |
| Realname   | `realname` from your config, or your nick                | `realname` on each server                   |
| Images     | nothing until you click an image link or type /preview; then the image's server sees your IP address | `"images": { "preview": "off" }`, at the top level or on one server |
| Links      | nothing until you click a link; then the site sees your IP address, also with a `proxy` set | `linkCommand`: another command, or `false` |
