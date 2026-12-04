---
title: DCC
description: Receive and send files, and chat directly, over DCC.
---

DCC lets another person send you a file, or chat with you, straight from
their computer, not through the server, and lets you send a file the same way.
It is off by default: accepting an offer connects to the sender, and sending
a file tells the receiver, who then sees your IP address. With DCC off, an
offer only shows a line:

```
bob offered the file notes.txt (1.2 KB) over DCC. DCC is off: accepting would show bob your IP address.
```

To turn it on, add `dcc` to the top level of the config file. Only `enabled`
is needed; the other keys show their defaults:

```json
"dcc": { "enabled": true, "downloads": "~/Downloads/honk", "maxSizeMB": 100, "allowLan": false,
         "ports": [5000, 5010], "passive": "auto" }
```

`publicAddress`, `ports` and `passive` are for files you send (see "Send a
file" below).

Even then, honk asks for each offer, and nothing connects until you accept it:

```
bob (b@93.184.216.34) offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting connects to bob, who then sees your IP address. Type /dcc accept 1 to save it in ~/Downloads/honk, or /dcc decline 1.
/dcc accept 1              -> saves ~/Downloads/honk/notes.txt
/dcc accept 1 todo.txt     -> saves it as todo.txt
/dcc                       -> lists the offers, and how far each file is
/dcc close 2               -> stops a transfer or a chat
```

The user and host in parentheses come from the server, so they tell you who
sent the offer, while anyone can take the nick bob. When the host is an IP
address other than the one in the offer, the line adds ", not bob's host".
That is common behind NAT or a bouncer, so honk does not refuse the offer.

A chat opens a buffer named `=bob`. What you type there goes straight to bob.
It is not in the log, and it ends when either of you closes it.

honk protects you from a sender who means harm:

- The file name is cleaned: honk keeps only the part after the last `/` or
  `\`, and removes control characters, a dot at the start, and `:`. A file goes
  only into the `downloads` folder (created so that only you can open it), and
  never over another file: a second `notes.txt` becomes `notes (1).txt`.
- An offer bigger than `maxSizeMB`, or with no size, is refused. honk writes
  at most the size the offer gave, and gives up after 60 seconds with no data.
  A file that does not arrive whole is deleted.
- honk refuses offers that point to your own network or computer
  (`192.168.x.x`, `10.x.x.x`, `127.0.0.1` and the like), so a stranger can't use
  honk to reach a machine only you can reach. That includes this computer's
  own global IPv6 address and the devices next to it, such as `2a02:1:2:3::5`.
  Set `"allowLan": true` to accept DCC from people on your LAN. Link-local
  addresses (`169.254.x.x`, where a cloud server hands out its keys, and
  `fe80::`), multicast and reserved addresses, and ports below 1024, are always
  refused.
- At most 3 offers show on each server in 30 seconds, and an offer you don't
  answer is gone after 10 minutes.
- An offer that a bouncer plays back, or that comes in history, can't be
  accepted.
- An offer from someone you ignore with `/ignore` (all types, or `ctcp`)
  shows nothing.

### Send a file

```
/dcc send bob ~/notes.txt
Offering notes.txt (1.2 KB) to bob from 203.0.113.5 port 5000. The offer shows bob your IP address. honk waits 5 minutes for bob to connect. /dcc close 3 cancels it.
bob connected from 203.0.113.5: sending notes.txt.
Sent notes.txt to bob (1.2 KB).
```

`/dcc` lists the files you send with how far each one is and its speed, and
`/dcc close 3` stops one. A file of less than 64 KB shows no speed: its time is
mostly the connect. Closing an offer that still waits sends bob `DCC REJECT`,
so a client that knows it, such as irssi or mIRC, stops showing the offer.
HexChat and WeeChat ignore it. honk listens on the first free port from
`ports`, takes only the first connection, and stops listening after it or after
5 minutes. A folder, a missing or unreadable file, or anything that is not a
regular file (a device, a pipe) is refused before any offer goes out. A symlink
is followed, as `cat` would, and the offer gives the name you typed. The offer
gives only the file's name, never its folder.

The offer holds your IP address. honk takes it from, in order:

1. `"publicAddress": "203.0.113.5"` in `dcc`: your router's address, with
   `ports` forwarded to this computer. An IP address, not a host name.
2. The address of your connection to the server. When that is a private
   address (`192.168.x.x`, `10.x.x.x` and so on), nobody outside your network
   can reach it, so honk uses passive DCC and says so. It does the same for an
   IPv6 address: many clients can't do DCC over IPv6, and most home routers
   drop a connection to it.

honk listens only on the address of your connection to the server. With
`publicAddress`, when that address is `127.0.0.1` (a bouncer or SSH tunnel on
this computer) or of the other IP version, it listens on every address.

A path with spaces needs no quotes, but may have them:
`/dcc send bob "~/my notes.txt"`.

With passive DCC, honk offers port 0, and the receiver listens instead and
answers with its address. honk connects to that address only when the answer
comes live from the nick you sent to, on the same server, with the number
(token) honk put in the offer, and only to an address honk would accept an
offer from (see above: no LAN address without `allowLan`, no port below 1024).
`"passive": "always"` uses passive DCC for every file, and `"never"` for none,
for example to send to someone on your LAN.

When honk knows the receiver's host, and the connection comes from another IP
address, the line says so (", not bob's host"). As with offers, honk does not
refuse it: NAT, a bouncer or IPv6 make that normal, and a cloak such as
`user/bob` is no address at all.

honk does not support DCC RESUME, receiving with passive DCC (an offer with
port 0), or encrypted DCC (SSEND, SCHAT).
