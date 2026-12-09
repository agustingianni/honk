---
title: TLS and certificates
description: How honk checks certificates, trusting a self-signed one, and passwords without TLS.
---

## A self-signed certificate

honk always checks a server's TLS certificate, and has no setting that turns
the checks off. A bouncer with its own, self-signed certificate is rejected,
and the error shows the certificate's SHA-256 fingerprint. If it matches the
fingerprint on the bouncer (`openssl x509 -in znc.pem -noout -fingerprint -sha256`
there), put it in `tlsFingerprint` for that server. honk then trusts that one
certificate, and nothing else, for that server: a different certificate stops
honk before it logs in or sends a message. (With `saslExternal`, the TLS
handshake still shows your client certificate to that server first.) When the bouncer gets a new certificate, put
the new fingerprint in the config.

```json
{ "id": "bnc", "host": "bnc.home.example", "port": 6697, "nick": "goose",
  "tlsFingerprint": "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2" }
```

To trust it without editing the config, check the fingerprint, then type
`/trust` alone in that server's `*status`: it trusts the certificate honk just
rejected. Tab after `/trust ` puts that fingerprint in the input. You can also
type `/trust` with a fingerprint, or give it to `/connect` with `-fingerprint`. honk
remembers the pin with a server you added; on a server from the config it
lasts until honk quits. `/save` writes the server to the config with its
`tlsFingerprint`:

```
/trust 6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2
/connect bnc.home.example +6697 -fingerprint 6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2
```

A command never changes a `tlsFingerprint` from the config: when that
certificate changes, someone may be between you and the server, so you check
the new value and change the config yourself.

## Passwords without TLS

honk sends `password` and `serverPassword` without TLS only to a server on
your own machine or your private network: an address such as `127.0.0.1` or
`::1`, `192.168.x.x`, `10.x.x.x`, `172.16.x.x` to `172.31.x.x` (Docker's
networks), a link-local `169.254.x.x` or `fe80::`, or an IPv6 address in
`fc00::/7`. A global address is not enough, even in the
same subnet as your machine: on a VPS that is another customer. Nor is
`100.64.x.x` to `100.127.x.x`, which ISPs share between customers and some
VPNs also use. For a bouncer reached at such an address, or at a global IPv6
address, turn TLS on or set `"allowPlaintextPassword": true` on that server. The
name does not matter, only the address honk connects to. That covers the SASL login, the server password, and the NickServ IDENTIFY. To
a public address without TLS, anyone on the network path could read them, so
honk first sends only `CAP LS`, which holds no secret. If the server offers STS
there, honk moves to TLS and logs in over it, with no flag. If not, honk does
not log in and says why. A server without CAP, such as IRCnet's ircd 2.11, does
not answer `CAP LS`; honk tries twice, then says so (about two minutes). To
send them anyway, set
`"allowPlaintextPassword": true` on that server in the config (a server given
only with `--server` has no way to set it); honk then warns in `*status` before
it logs in. A server that gave honk an STS policy on an earlier TLS connection
is reached over TLS from the start. honk keeps these policies in
`~/.local/state/honk/sts.json` (or under `$XDG_STATE_HOME`), so they outlast
a restart, for as long as the server asked and at most a year. honk never
falls back to plain text for such a server: it retries over TLS, and stops if
the server's certificate is rejected. Removing the host from that file ends
the policy. honk can't see past a local forwarder: an `ssh -L` tunnel or
a proxy on `127.0.0.1` gets the password, and sends it on as it is.

```json
{ "id": "lab", "host": "irc.example.org", "tls": false, "nick": "goose",
  "password": "hunter2", "allowPlaintextPassword": true }
```
