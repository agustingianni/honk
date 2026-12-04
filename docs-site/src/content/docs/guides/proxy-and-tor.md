---
title: Proxy and Tor
description: Connect through Tor, a SOCKS5 or HTTP proxy, or ssh -D.
---

honk can connect through a SOCKS5 proxy, such as Tor, or an HTTP proxy. It is
tested with Tor, `ssh -D`, Dante, microsocks, shadowsocks (`ss-local`), Xray,
gost and 3proxy, and with gost as an HTTP proxy.
Set `proxy` at the top level for every server, or on one server; a server's own
`proxy` wins:

```json
{
  "proxy": "socks5h://127.0.0.1:9050",
  "servers": [
    { "id": "hidden", "host": "your-server-address.onion", "port": 6697, "nick": "goose" },
    { "id": "lab", "host": "10.0.0.5", "nick": "goose", "proxy": "socks5://10.0.0.1:1080" }
  ]
}
```

- `socks5h://` sends the server's host name to the proxy, which looks it up.
  Use it for Tor: a `.onion` host works only this way, and your own DNS server
  never sees the name.
- `socks5://` makes honk look up the host itself and send the proxy the
  address. With a `.onion` host, it is a config error, since only Tor can look
  up an onion.
- `socks5h://alice:s3cret@proxy.example:1080` logs in to the proxy with that
  user name and password (RFC 1929). Write a `@` or `:` in them as `%40` or `%3A`.
  Without a port, honk uses 1080. Tor listens on 9050.
- `http://proxy.example:3128` asks an HTTP proxy to connect, with `CONNECT`.
  The proxy gets the host name, as with `socks5h://`. A user name and password,
  as in `http://alice:s3cret@proxy.example:3128`, go to the proxy as a `Basic`
  login; a `:` can go in the password, not in the user name. Without a port,
  honk uses 80. Squid allows `CONNECT` only to port 443 unless its config says more,
  so honk says "the proxy's rules do not allow this connection (HTTP 403)" for
  port 6697. Over `http://`, the login and the `CONNECT` line go in plain text.
- `https://proxy.example` does the same over TLS to the proxy, so nobody between
  you and the proxy reads the login or the server's name. Without a port, honk
  uses 443. The proxy's certificate must come from a well-known CA, from a CA in
  your system's store (the Keychain on macOS, `/etc/ssl` on Linux), where a
  company puts the CA of its proxy, or from the file in `NODE_EXTRA_CA_CERTS`.
  On macOS, the Keychain counts only for the proxy, not for IRC servers.
  `/trust` and `tlsFingerprint` are for IRC servers, never for the proxy. Squid
  sends only the certificates in its `tls-cert` file, so put the intermediate
  certificate in that file after the proxy's own. If the proxy's certificate is
  rejected, honk stops reconnecting:

  ```
  Connection problem with irc.example.org:6697: the certificate of the proxy proxy.example:443 was rejected: DEPTH_ZERO_SELF_SIGNED_CERT. honk trusts only proxy certificates your system trusts: add the proxy's CA to the system, or set NODE_EXTRA_CA_CERTS.
  honk stopped reconnecting.
  After you add the CA, start honk again.
  If the network was in the way for a while, such as a hotel's login page, type:
    /connect
  ```

  For a certificate that is for another name, honk says which name to write in
  `proxy`. For an expired one, the proxy needs a new certificate.
- honk logs in to an HTTP proxy only with `Basic`. Many company proxies want an
  NTLM or Negotiate (Kerberos) login instead, and honk then says "the proxy
  wants an NTLM or Negotiate login, which honk can't do". Run a local helper,
  such as [cntlm](https://cntlm.sourceforge.net) or
  [px](https://github.com/genotrance/px), which logs in to the company proxy for
  you, and point `proxy` at it:

  ```json
  { "proxy": "http://127.0.0.1:3128" }
  ```

  cntlm and px listen on port 3128 by default.

Without a user name in a `socks5://` or `socks5h://` URL, honk sends one of its
own for each server, such as `honk-libera` for the server with the `id` "libera". Tor puts connections
with different user names on different circuits, so the Tor exit, or someone
who watches it, can't link your nick on one network to your nick on another.
It costs Tor about one second, once per server. Other proxies, such as Dante,
microsocks and `ssh -D`, pick "no login" and never see the name. If a proxy
takes the name and then refuses it, honk says so and the next attempt asks for
no login. Write a user name in the URL, such as
`socks5h://shared:x@127.0.0.1:9050`, to keep every server on one circuit: honk
uses it as written. A reconnect sends the same name as before, so it needs no
new circuit.

TLS goes through the proxy to the IRC server, also inside an `https://` proxy's
own TLS, so the certificate checks,
`tlsFingerprint` and `tlsCert` work as without a proxy. With a proxy set, honk
never connects straight to the server, also when the proxy fails. It says what
went wrong and tries again later:

```
Connection problem with irc.example.org:6697: the proxy refused the connection: nothing listens on that port, or the server refused it.
```

For an onion, Tor can say why it failed, such as an onion that is offline or an
address with a typo, when its `SocksPort` has `ExtendedErrors` (Tor Browser's
has it). Without it, Tor gives no reason. In your `torrc`:

```
SocksPort 9050 ExtendedErrors
```

Through a proxy, honk can't see the server's address, so it counts as public:
honk sends a password without TLS only with `"allowPlaintextPassword": true`,
also to a `.onion` host. A `/reload` with a new `proxy` connects again through
it. An image preview goes through the proxy of the server whose buffer is on
screen, see [Image previews](/honk/docs/using/image-previews/). A DCC connection still goes
straight from your machine, and shows your IP address. honk makes none until
you ask for it (see [What honk tells other people](/honk/docs/config/privacy/#what-honk-tells-other-people)).
A clicked link opens in your normal browser, outside the proxy.
`linkCommand` (see [Clicked links](/honk/docs/using/mouse/#clicked-links)) opens links with another
program. Click a test link once to check that it opens there.
A DCC offer through a proxy is passive and names no address, but the peer
still sees your address when honk connects to it. With a proxy set, at the top
level or on any server, honk does not ask GitHub for a new version, so it
can't tell you about one: run `honk upgrade` yourself. Through a proxy, honk
waits 60 seconds for a connection instead of 15, since Tor can take that long
to reach an onion.

### A network's onion, such as Libera.Chat's

Many networks serve the certificate of their normal name on their onion, so
honk refuses the onion name with `ERR_TLS_CERT_ALTNAME_INVALID`. Don't turn
the check off: let Tor map the normal name to the onion, as the network's own
guide says. For Libera.Chat ([guide](https://libera.chat/guides/connect)), add
this line to your `torrc` and restart Tor:

```
MapAddress palladium.libera.chat libera75jm6of4wxpxt4aynol3xjmbtxgfyjpu34ss4d7r7q2v5zrpyd.onion
```

Then connect to that name. With `socks5h://`, Tor sees the name and goes to the
onion, and the certificate matches it. Libera's onion takes only a login with a
client certificate, which you add to your account first, without Tor
([CertFP](https://libera.chat/guides/certfp)):

```json
{
  "proxy": "socks5h://127.0.0.1:9050",
  "servers": [
    { "id": "libera", "host": "palladium.libera.chat", "port": 6697, "nick": "goose",
      "authMethod": "saslExternal", "tlsCert": "~/.config/honk/libera.pem", "tlsKey": "~/.config/honk/libera.key" }
  ]
}
```

An onion with a self-signed certificate works with `tlsFingerprint`.

### Through ssh -D

`ssh -D` turns an SSH host into a SOCKS5 proxy:

```sh
ssh -N -D 1080 myhost
```

```json
{ "proxy": "socks5h://127.0.0.1:1080" }
```

Use `socks5h://`, so the SSH host looks up the server's name. TLS still goes
end to end to the IRC server, and the certificate check sees its real name,
as it does for an `ssh -L` tunnel only with `tlsServerName`. With `socks5://`, honk looks
the name up itself, outside the tunnel.
