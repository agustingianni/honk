---
title: What honk does not do yet
description: Things honk does not do today.
---

- Run on Windows without Docker: there is no Windows binary yet. See
  [Run with Docker](/honk/docs/start/docker/).
- Scripts and plugins.

Of the CTCP requests, honk answers only VERSION, CLIENTINFO, PING and TIME (see
[CTCP replies](/honk/docs/config/privacy/#ctcp-replies)). It does not answer USERINFO, FINGER and the
others, and this is on purpose: each request honk answers is one more way to make
it send many replies at once, or to tell others something about you.

Missing something you need?
[Open an issue](https://github.com/agustingianni/honk/issues).
