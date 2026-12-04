---
title: Over SSH
description: Use IRC on a machine you reach over SSH.
---

There are three ways to use IRC from a machine you reach over SSH.

The simplest is to run honk on that machine, inside tmux or screen, so it stays
connected when you log out:

```sh
ssh -t myhost tmux new -A -s irc honk
```

honk copies to your own computer's clipboard through the terminal (see
[Mouse](/honk/docs/using/mouse/)), and sends notifications through it too (see
[Notifications](/honk/docs/config/notifications/#desktop-notifications)).

To run honk on your own computer, use the SSH host as a SOCKS5 proxy with
`ssh -D 1080 myhost` (see [Through ssh -D](/honk/docs/guides/proxy-and-tor/#through-ssh--d)). Keep the server's
real name in `host`: honk asks the proxy for it, so all of the certificate
checks still work.

```json
{ "proxy": "socks5h://127.0.0.1:1080",
  "servers": [{ "id": "libera", "host": "irc.libera.chat", "port": 6697, "nick": "goose" }] }
```

A bouncer that listens without TLS on the SSH host's own loopback works the
same way. Through the proxy, `localhost` is the SSH host, not your computer:

```json
{ "proxy": "socks5h://127.0.0.1:1080",
  "servers": [{ "id": "soju", "host": "localhost", "port": 6667, "tls": false,
                "nick": "goose", "password": "hunter2", "allowPlaintextPassword": true }] }
```

The password goes inside the SSH tunnel, and from there only to the bouncer on
that machine, so it never crosses the network in plain text. honk can't see
past the proxy, though: a proxy that forwards to another one in plain text
would show the password. So honk still needs `allowPlaintextPassword`, and
without it, the error says so:

```text
Not logging in to localhost:6667: without TLS, your password would go out in plain text.
Through a proxy on this machine, such as ssh -D, localhost is the far machine's own loopback, so the password stays inside the tunnel unless the proxy sends it on in plain text.
Turn TLS on, or, if it does not, add this to the server in your config, then start honk again:
  "allowPlaintextPassword": true
```

If you can't use `ssh -D`, forward one port with `ssh -L`:

```sh
ssh -N -L 6697:irc.libera.chat:6697 myhost
```

honk then connects to `127.0.0.1`, but the server's certificate is for
`irc.libera.chat`. Put that name in `tlsServerName`. honk sends it to the
server (SNI) and checks the certificate against it, with all of the other
checks too:

```json
{ "id": "libera", "host": "127.0.0.1", "port": 6697, "tls": true, "nick": "goose",
  "tlsServerName": "irc.libera.chat" }
```

`tlsServerName` must be a host name, not an IP address, and needs TLS. Without
it, on a host such as `127.0.0.1`, `::1` or `localhost`, and without a proxy,
the certificate error suggests `ssh -D` first, and then this line, with the
name from the certificate:

```text
The TLS certificate of 127.0.0.1:6697 was rejected: it is for irc.libera.chat, not 127.0.0.1.
...
Or keep the tunnel, and add this to the server in your config, then start honk again:
  "tlsServerName": "irc.libera.chat"
```

Check that name first: it must be the server at the other end of the tunnel.
When the certificate is not for `tlsServerName`, honk stops and names both:

```text
The TLS certificate of 127.0.0.1:6697 was rejected: it is for evil.example, not irc.libera.chat (tlsServerName).
```

Use `127.0.0.1` in the config, not `localhost`: without `tlsServerName`, honk
sends the name `localhost` to the server, which may then answer with another
certificate.

When no authority your computer trusts signed the server's certificate, such
as a bouncer's own one, `tlsServerName` is not enough: pin it with
`tlsFingerprint` (see [A self-signed certificate](/honk/docs/config/tls/#a-self-signed-certificate)). honk still sends `tlsServerName` to
the server, but the pin alone decides which certificate it trusts.
