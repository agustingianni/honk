---
title: Channel list
description: List and search the channels on a server.
---

Alt+L, or `/list words`, lists the channels on the server you are on and
searches them as you type:

```
Channels on libera   6,556   updated 3 min ago
##rust                         Rust language | https://rust-lang.org   1,051
#debian-rust                                 Debian Rust packaging       182
```

Channel names match first, the way the omnibox matches, then channels whose
topic holds the words. Channels with more users come first when the match is
as good. Enter joins the channel, or goes to it if you are in it. Ctrl+R asks
the server for a new list. On servers that allow it, Ctrl+S adds the channels
with only 1 or 2 users, which Libera and other Solanum servers leave out.

honk asks for the list when you open it, never when it connects, and keeps it
on disk, so after a restart the last list shows at once. A list older than
5 minutes shows at once while a new one loads. A list older than a week is not
shown.
Many servers allow one list for everybody every few seconds, or none in the
first minute after you connect. honk then tries once more after 12 seconds, or
shows what the server said. On Libera and EsperNet, the `alis` service
also searches channels: `/msg alis LIST *rust*`.
