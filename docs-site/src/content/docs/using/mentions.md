---
title: Mentions
description: List the lines that named you, on every server, and jump to them.
---

Alt+M, Ctrl+X M, or `/mentions` lists your mentions on every server: the lines
that name your nick or one of your
[highlight words](/honk/docs/config/chat/#highlight-words), and your DMs with unread
lines.

```
Mentions (3 unread)
❯ 14:02  #rust  alice: goose, did the borrow fix land?
  13:40  #honk  bob: goose ping
  09:15  dave  (4) are you around?
  ──── read ────
  Dec 7 18:22  #rust  carol: thanks goose
```

The unread ones come first, newest first. A DM shows as one row, with its
newest unread line and how many lines wait in it. A DM line counts as a
mention only when it names you, so a quiet conversation does not fill the
list. Under "read" are the mentions you already read in the last 7 days. The
list shows at most 200 rows. With more than one server, each row shows its
server's name.

Type to filter the rows, the way the omnibox matches: `rust ali` keeps
alice's mentions in #rust. Enter on a mention shows it in its channel, marked,
as Enter on a search hit does (see [Search](/honk/docs/using/log/#search)). When
the channel is not open, or the line is too old for it, the line shows in the
log instead. Esc goes back to the list, with the same row selected. Enter on a
DM opens the DM, where its unread lines wait under the "new" divider.

A mention stops being unread when you read its channel or DM, as its badge in
the sidebar does. On a bouncer such as soju, that also tells your other
clients. honk has no key to mark every mention read: it would mark whole
channels read on your other clients too.

The list is read when it opens. A mention that comes while it is open shows
the next time you open it. A kick of you is a mention, and so is a line from a
bot that names you. Lines of people you [ignore](/honk/docs/config/chat/#ignore-list)
are left out.

Mentions older than the ones on screen come from the [log](/honk/docs/using/log/).
With `logs.enabled` set to false, the list shows only the mentions honk still
holds in memory, and says "older mentions need the Log".
