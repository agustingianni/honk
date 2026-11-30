# Trusting a self-signed certificate for one server

Research notes, 2026-11-30, for issue #180. Every fact has a link or a honk
`path:line` (as of `b06dab9`). Text marked **Recommendation** is advice, not
fact. The Bun tests ran on Bun 1.4.5 on macOS. The scripts and their full
output are in the session scratchpad, `tls-research/` (`probe.ts`, `pin.ts`,
`errcert.ts`, and `*.out` next to them). The output quoted below is copied
from those runs.

## Summary

1. Bun's `node:tls` does everything a pin needs, and it acts like Node. A
   passed `ca` replaces the default roots. `checkServerIdentity` is never
   called for a self-signed certificate, so a pin can't live there. With
   `rejectUnauthorized: false`, the handshake ends, `secureConnect` fires,
   and `getPeerCertificate().fingerprint256` gives the SHA-256 of the
   certificate before honk sends a single byte.
2. No IRC client we read offers trust-on-first-use. Three pin the whole
   certificate: WeeChat (`tls_fingerprint`), soju (`-certfp`) and irssi
   (`tls_pinned_cert`, plus `tls_pinned_pubkey` for the public key). Only
   irssi and Halloy have a per-server CA file. HexChat, senpai and Halloy also
   have a switch that turns checks off, which issue #180 rules out.
3. The STS spec allows "a user-specified trust root". A pinned certificate is
   one, so a pinned link may store an STS policy. A pin mismatch is then as
   fatal as any other certificate error.
4. **Recommendation:** add one per-server key, `tlsFingerprint`: the SHA-256
   of the server's certificate, in the form `openssl` and Bun print
   (`AB:CD:...`) or as plain hex. When it is set, honk connects with
   `rejectUnauthorized: false`, compares the leaf certificate's
   `fingerprint256` with the pin, and closes the socket on a mismatch before
   it writes anything. A match replaces the CA, hostname and expiry checks,
   as in WeeChat and soju. With no pin, nothing changes.
5. **Recommendation:** make the error do the work. When a certificate is
   self-signed or from an unknown authority, honk opens one more short TLS
   connection that writes nothing, reads the fingerprint, and prints a line
   the user can paste into the config, with a warning to check it first.
6. **Recommendation:** leave `tlsCa` for later. The plumbing exists
   (`Target.ca`, `SessionOptions.ca`), and it fits a home CA that signs
   several servers. But it needs a file and keeps the hostname check, which
   is what most often fails for a bouncer reached by IP address.

## Contents

- [What honk does today](#what-honk-does-today)
- [Bun's TLS client](#buns-tls-client)
- [Other clients and bouncers](#other-clients-and-bouncers)
- [Security trade-offs](#security-trade-offs)
- [STS](#sts)
- [Convenience: getting the fingerprint](#convenience-getting-the-fingerprint)
- [Recommended design](#recommended-design)
- [Open questions](#open-questions)

## What honk does today

- The transport calls `tls.connect` with host, port, SNI, and an optional
  `ca`, `cert` and `key` (`src/irc/protocol/transport.ts:76-86`). It waits
  for `secureConnect` before it hands out the link
  (`src/irc/protocol/transport.ts:95`), so nothing is written before the
  handshake ends.
- `Target.ca` exists and is commented "for a server or bouncer with its own
  certificate (#180)" (`src/irc/protocol/transport.ts:17-18`).
  `SessionOptions.ca` passes it on (`src/irc/protocol/session.ts:201-202`,
  `src/irc/protocol/session.ts:656-667`). But the manager never sets it
  (`src/irc/manager.ts:890-906`), and `ServerConfig` has no key for it
  (`src/types.ts:7-26`). So today only `NODE_EXTRA_CA_CERTS` works. We
  checked that Bun honors it:

  ```
  $ NODE_EXTRA_CA_CERTS=certs/leaf.pem bun -e '...connect to a server with leaf.pem...'
  NODE_EXTRA_CA_CERTS: secureConnect authorized=true
  ```

- A certificate error is fatal: honk stops reconnecting
  (`src/irc/protocol/session.ts:700-703`). It is fatal only if its `code` is
  a key of `CERT_REASONS` (`src/irc/protocol/transport.ts:67-70`,
  `src/irc/replies.ts:285-295`). Any new pin error needs a code in that list,
  or honk would retry it forever.
- The text comes from `describeCertError` (`src/irc/replies.ts:297-307`):

  ```
  The TLS certificate of 127.0.0.1:16697 was rejected: it is self-signed. honk stopped reconnecting. Check the host and port, then type /connect.
  ```

  It does not name a setting, and it does not show the fingerprint.

## Bun's TLS client

All results below are from `probe.ts` (`probe.out`), unless noted. The test
servers are Bun `tls.createServer` instances on 127.0.0.1 with certificates
made by `openssl req -x509`, plus the lab's Ergo on 127.0.0.1:16697
(`dev/lab`, CN=localhost). Both a `CA:TRUE` certificate (the lab's) and a
`CA:FALSE` leaf (`leaf.pem`, as many bouncers make) were tried.

### Default checks

```
leaf, no ca: error code=DEPTH_ZERO_SELF_SIGNED_CERT message="self signed certificate" checkServerIdentity calls=0
byca, no ca: error code=UNABLE_TO_VERIFY_LEAF_SIGNATURE message="unable to verify the first certificate" checkServerIdentity calls=0
expired, no ca: error code=CERT_HAS_EXPIRED message="certificate has expired" checkServerIdentity calls=0
lab ergo 16697, no ca: error code=DEPTH_ZERO_SELF_SIGNED_CERT message="self signed certificate" checkServerIdentity calls=0
```

### `ca`

- A self-signed certificate passed as `ca` is trusted, both `CA:TRUE` and
  `CA:FALSE`. A private CA works too, as one string with several PEM blocks
  or as an array:

  ```
  leaf, ca=leaf.pem (CA:FALSE): secureConnect authorized=true
  lab ergo, ca=ergo-live.pem (CA:TRUE): secureConnect authorized=true
  byca, ca=ca.pem (private CA): secureConnect authorized=true
  byca, ca=leaf.pem+ca.pem (one string, two PEMs): secureConnect authorized=true
  ```

- The hostname and expiry checks still run with `ca`:

  ```
  expired, ca=leaf-expired.pem: error code=CERT_HAS_EXPIRED
  wronghost, ca=leaf-wronghost.pem: error code=ERR_TLS_CERT_ALTNAME_INVALID message="Hostname/IP does not match certificate's altnames: Host: localhost. is not in the cert's altnames: DNS:other.example"
  ```

- A passed `ca` **replaces** the default roots; it does not add to them.
  With `ca` set, a public server fails:

  ```
  irc.libera.chat:6697, no ca: secureConnect authorized=true
  irc.libera.chat:6697, ca=leaf.pem: error code=UNABLE_TO_GET_ISSUER_CERT_LOCALLY
  irc.libera.chat:6697, ca=[...tls.rootCertificates, leaf.pem]: secureConnect authorized=true
  ```

  Node documents the same: "If specified, the default list would be
  completely replaced (instead of being concatenated) by the certificates in
  the `ca` option"
  ([Node v24.11.1 tls.md#L1943-L1949](https://github.com/nodejs/node/blob/v24.11.1/doc/api/tls.md?plain=1#L1943-L1949)).
  For a per-server setting that is what we want: that server trusts only the
  user's file.
- A renewed certificate with the same key is a new certificate. With the old
  one as `ca`, it fails:

  ```
  renewed (same key), ca=leaf.pem: error code=DEPTH_ZERO_SELF_SIGNED_CERT
  ```

### `checkServerIdentity`

- Bun calls it only when the chain already verified. In the code, the call
  sits behind `if (!verifyError && typeof checkServerIdentity === "function")`
  ([bun-v1.4.5 src/js/node/net.ts#L703-L715](https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/js/node/net.ts#L703-L715)).
  The runs agree. For a self-signed certificate it is never called, with
  `rejectUnauthorized` true or false:

  ```
  leaf, no ca, rejectUnauthorized default, csi returns undefined: error code=DEPTH_ZERO_SELF_SIGNED_CERT ... checkServerIdentity calls=0
  leaf, rejectUnauthorized:false, csi returns Error: secureConnect authorized=false authorizationError=DEPTH_ZERO_SELF_SIGNED_CERT checkServerIdentity calls=0
  ```

  So the pinning example in Node's docs, which pins inside
  `checkServerIdentity`
  ([Node v24.11.1 https.md#L585-L596](https://github.com/nodejs/node/blob/v24.11.1/doc/api/https.md?plain=1#L585-L596)),
  works only as an extra check on a certificate that is already trusted. It
  can't accept a self-signed one.
- A custom `checkServerIdentity` replaces the hostname check. One that
  returns `undefined` lets a wrong name through:

  ```
  wronghost, ca=leaf-wronghost.pem, csi returns undefined (skips host check?): secureConnect authorized=true checkServerIdentity calls=1
  ```

- An `Error` returned from it reaches honk with no `code`:

  ```
  leaf, ca=leaf.pem, csi returns Error: error code=undefined message="pin mismatch (from checkServerIdentity)" checkServerIdentity calls=1
  ```

  `isCertError` would not see that as a certificate error, so honk would
  retry it.
- With the built-in check, Bun checks the name inside the handshake. The
  comment says "a refusal there keeps the client certificate off the wire"
  ([net.ts#L642-L655](https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/js/node/net.ts#L642-L655)).

### `rejectUnauthorized: false`, `authorizationError`, `getPeerCertificate()`

- With `rejectUnauthorized: false`, the handshake ends and `secureConnect`
  fires. `authorized` is false and `authorizationError` holds the code. This
  also works for a hostname error on a trusted chain (`errcert.ts`):

  ```
  2a. wronghost, ca=leaf-wronghost.pem, rejectUnauthorized:false: secureConnect authorized=false authorizationError=ERR_TLS_CERT_ALTNAME_INVALID
  ```

- `authorizationError` holds one code, not all problems. An expired
  self-signed certificate gives `CERT_HAS_EXPIRED`. A self-signed
  certificate for the wrong host gives only `DEPTH_ZERO_SELF_SIGNED_CERT`,
  because the name is checked only after the chain verifies.
- `getPeerCertificate()` gives `fingerprint256` (colons, uppercase),
  `fingerprint512`, `raw` (the DER) and `pubkey`. The fingerprint is the
  SHA-256 of `raw`, as Node documents
  ([tls.md#L1268](https://github.com/nodejs/node/blob/v24.11.1/doc/api/tls.md?plain=1#L1268)):

  ```
  leaf, rejectUnauthorized:false: secureConnect authorized=false authorizationError=DEPTH_ZERO_SELF_SIGNED_CERT
     fingerprint256=28:A9:6E:E1:B5:7B:7B:F1:BD:C4:62:D5:F4:1C:21:96:72:27:CB:A9:A6:CA:00:AF:23:FE:F0:14:CA:CA:27:8F
     fingerprint512 present=true pubkey is Buffer=true raw is Buffer=true
     sha256(raw)=28a96ee1b57b7bf1bdc462d5f41c21967227cba9a6ca00af23fef014caca278f
     spki sha256=488428033a8e5c5ce52dc045d141fb22a6478b53d1753c708ec74a814544b171
  ```

- After a certificate error with the default `rejectUnauthorized`, the
  certificate is gone. `getPeerCertificate()` in the `error` handler returns
  `null` (`errcert.ts`):

  ```
  1. error DEPTH_ZERO_SELF_SIGNED_CERT; getPeerCertificate() in the error handler -> null
  ```

  So to print the fingerprint in the error, honk needs a second connection
  with `rejectUnauthorized: false`.
- Nothing reaches the server unless the client writes. The test server
  recorded what the client sent: `leaf server got ""`.
- `NODE_TLS_REJECT_UNAUTHORIZED=0` turns checks off for the whole process
  ([tls.ts#L236-L240](https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/js/node/tls.ts#L236-L240)).
  This is the switch the issue does not want honk to need.

### A pin works: prototype against fakeircd and the lab

`pin.ts` connects with `rejectUnauthorized: false`, compares the
fingerprint in `secureConnect`, and destroys the socket on a mismatch. Only
after a match does it send `NICK` and `USER`:

```
fakeircd, right pin: OK, authorizationError=DEPTH_ZERO_SELF_SIGNED_CERT, server said: :fake.irc 001 pin :Welcome to FakeNet, pin
fakeircd, pin in lowercase hex without colons: OK, authorizationError=DEPTH_ZERO_SELF_SIGNED_CERT, server said: :fake.irc 001 pin :Welcome to FakeNet, pin
fakeircd, wrong pin: REJECTED code=ERR_TLS_CERT_PIN_MISMATCH certificate does not match the pin: got 6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2
fakeircd, ca=certPath (the tlsCa way): OK, authorizationError=null, server said: :fake.irc 001 pin :Welcome to FakeNet, pin
lab ergo 16697, right pin: OK, authorizationError=DEPTH_ZERO_SELF_SIGNED_CERT, server said: :ergo.lab 001 pin :Welcome to the HonkLab IRC Network pin
```

fakeircd makes a new certificate at each start, valid for 2 days
(`dev/fakeircd/server.ts:127-160`). A test must read the pin from
`irc.certPath` with `new X509Certificate(pem).fingerprint256`, as `pin.ts`
does.

## Other clients and bouncers

Versions read: irssi 1.4.5, WeeChat v4.10.5, HexChat v2.16.2 (the repo is
archived), senpai v0.5.0, Halloy 2026.10, soju v0.11.1, gamja
v1.0.0-beta.11.

| Client | Setting | Pins what | Hash and format | Pin replaces normal checks? | CA file per server | Turns checks off | Shows fingerprint on failure |
|---|---|---|---|---|---|---|---|
| irssi | `tls_pinned_cert`, `tls_pinned_pubkey` | certificate, and public key (SPKI) | SHA-256, hex with colons, one value | no: also needs `-notls_verify` or a CA file | `tls_cafile`, `tls_capath` | `-notls_verify` per server | yes, in the connect output |
| WeeChat | `irc.server.NAME.tls_fingerprint` | certificate (leaf) | SHA-1, SHA-256 or SHA-512 by length; plain hex, no colons; list split by commas | yes: CA, hostname and expiry skipped | no (only global `weechat.network.gnutls_ca_user`) | `tls_verify off` per server | not verified |
| HexChat | "Accept invalid SSL certificates", `/server -ssl-noverify` | no pin | none | none | no | that checkbox | no |
| senpai | `ircs+insecure://` address | no pin | none | none | no (env `SSL_CERT_FILE`) | `ircs+insecure` | no |
| Halloy | `root_cert_path`, `dangerously_accept_invalid_certs` | no pin | none | none | `root_cert_path` (added to the roots) | `dangerously_accept_invalid_certs` | no |
| soju (to upstream) | `network update -certfp` | certificate, but any certificate in the chain | SHA-256 or SHA-512 by length; colons dropped | yes: all checks skipped | no | no | yes, SHA-512 of the leaf |
| gamja | none (the browser's TLS) | none | none | none | no | no | no, only "Connection error" |

None of them offers trust-on-first-use.

Details and sources:

- **irssi.** Flags in
  [fe-server.c#L501-L509](https://github.com/irssi/irssi/blob/1.4.5/src/fe-common/core/fe-server.c#L501-L509).
  Both pins are SHA-256: the certificate, and the DER `X509_PUBKEY`
  ([network-openssl.c#L884-L894](https://github.com/irssi/irssi/blob/1.4.5/src/core/network-openssl.c#L884-L894)).
  The compare is a string compare that ignores case
  ([#L911-L927](https://github.com/irssi/irssi/blob/1.4.5/src/core/network-openssl.c#L911-L927)),
  and the normal verify still runs afterwards when `tls_verify` is on
  ([#L929-L936](https://github.com/irssi/irssi/blob/1.4.5/src/core/network-openssl.c#L929-L936)).
  With `tls_verbose_connect` (on by default), irssi prints
  `Public Key Fingerprint:` and `Certificate Fingerprint:` before the
  checks, so the user can copy them
  ([fe-tls.c#L80-L86](https://github.com/irssi/irssi/blob/1.4.5/src/fe-common/core/fe-tls.c#L80-L86)).
  Mismatch texts: `Pinned certificate mismatch` and
  `Pinned public key mismatch`.
- **WeeChat.** The option description is in
  [irc-config.c#L2045-L2058](https://github.com/weechat/weechat/blob/v4.10.5/src/plugins/irc/irc-config.c#L2045-L2058).
  The hash is picked by length
  ([irc-server.c#L153-L158](https://github.com/weechat/weechat/blob/v4.10.5/src/plugins/irc/irc-server.c#L153-L158)),
  and only the first certificate is compared
  ([#L5186-L5194](https://github.com/weechat/weechat/blob/v4.10.5/src/plugins/irc/irc-server.c#L5186-L5194)).
  Dates are checked "only if fingerprint is not set"
  ([#L5215-L5222](https://github.com/weechat/weechat/blob/v4.10.5/src/plugins/irc/irc-server.c#L5215-L5222)).
  The mismatch text names the option:
  `gnutls: certificate fingerprint does NOT match (check value of option irc.server.%s.tls_fingerprint)`
  ([#L5244-L5328](https://github.com/weechat/weechat/blob/v4.10.5/src/plugins/irc/irc-server.c#L5244-L5328)).
  With `tls_verify off`, every failure is ignored, a pin mismatch too
  ([#L5437-L5442](https://github.com/weechat/weechat/blob/v4.10.5/src/plugins/irc/irc-server.c#L5437-L5442)).
- **HexChat.** The checkbox sets `FLAG_ALLOW_INVALID`
  ([servlistgui.c#L1886](https://github.com/hexchat/hexchat/blob/v2.16.2/src/fe-gtk/servlistgui.c#L1886)).
  It skips the self-signed, unknown issuer, expired and hostname errors
  ([server.c#L614-L660](https://github.com/hexchat/hexchat/blob/v2.16.2/src/common/server.c#L614-L660)).
- **senpai.** `ircs+insecure` sets `TLSSkipVerify`
  ([config.go#L193-L195](https://git.sr.ht/~delthas/senpai/tree/v0.5.0/item/config.go#L193-L195)),
  which becomes Go's `InsecureSkipVerify`
  ([app.go#L548-L560](https://git.sr.ht/~delthas/senpai/tree/v0.5.0/item/app.go#L548-L560)).
  The man page says it "protects against passive MITM attacks but not against
  active MITM attacks"
  ([senpai.5.scd#L16-L29](https://git.sr.ht/~delthas/senpai/tree/v0.5.0/item/doc/senpai.5.scd#L16-L29)).
- **Halloy.** Both keys in
  [server.rs#L136-L141](https://github.com/squidowl/halloy/blob/2026.10/data/src/config/server.rs#L136-L141)
  and the
  [server docs](https://github.com/squidowl/halloy/blob/2026.10/docs/configuration/servers.md?plain=1#L71-L98).
  `root_cert_path` is added to the platform roots
  ([tls.rs#L28-L47](https://github.com/squidowl/halloy/blob/2026.10/irc/src/connection/tls.rs#L28-L47)).
  `dangerously_accept_invalid_certs` accepts every certificate and even every
  handshake signature
  ([tls.rs#L76-L106](https://github.com/squidowl/halloy/blob/2026.10/irc/src/connection/tls.rs#L76-L106)),
  and Halloy's ZNC guide sends self-signed users to it
  ([connect-with-znc.md#L30-L31](https://github.com/squidowl/halloy/blob/2026.10/docs/guides/connect-with-znc.md?plain=1#L30-L31)).
- **soju.** `-certfp` in
  [service.go#L229-L238](https://codeberg.org/emersion/soju/src/tag/v0.11.1/service.go#L229-L238),
  parsed in
  [#L589-L602](https://codeberg.org/emersion/soju/src/tag/v0.11.1/service.go#L589-L602).
  The check sets `InsecureSkipVerify` and then compares hashes
  ([upstream.go#L290-L321](https://codeberg.org/emersion/soju/src/tag/v0.11.1/upstream.go#L290-L321)):

  ```go
  for _, rawCert := range rawCerts {
      ...
      if remoteCertFP == localCertFP {
          return nil // fingerprints match
      }
  }
  ...
  return fmt.Errorf("the configured TLS certificate fingerprint doesn't match the server's - %s", remoteCertFP)
  ```

  The loop accepts a match on **any** certificate the server sends, not only
  the first. The TLS handshake proves the key of the first certificate only.
  So, from reading the code (we did not test it), an attacker could send
  their own certificate first and the real one, which is public, after it.
  honk must compare only the leaf. The man page shows the openssl command
  with `-sha512`
  ([soju.1.scd#L354-L366](https://codeberg.org/emersion/soju/src/tag/v0.11.1/doc/soju.1.scd#L354-L366)).
- **gamja.** It opens a browser `WebSocket`
  ([client.js#L168-L177](https://codeberg.org/emersion/gamja/src/tag/v1.0.0-beta.11/lib/client.js#L168-L177))
  and shows only `Connection error` on failure
  ([#L189-L194](https://codeberg.org/emersion/gamja/src/tag/v1.0.0-beta.11/lib/client.js#L189-L194)).

## Security trade-offs

Example: a ZNC bouncer at home, reached as `bnc.home.example` or as
`192.168.1.20`, with a certificate it made itself.

| | CA file (`tlsCa`) | Certificate pin (`tlsFingerprint`) | Public key pin (SPKI) | Trust on first use |
|---|---|---|---|---|
| What the user gives | a PEM file | one line of hex | one line of hex | nothing |
| Hostname check | kept | not needed: the pin names one certificate | not needed | not needed |
| Expiry check | kept: an expired self-signed certificate fails | skipped (WeeChat, soju) | skipped | skipped |
| Renewal, same key | breaks (shown above) | breaks | survives | breaks or warns |
| Renewal, new key | breaks | breaks | breaks | breaks or warns |
| Private CA signing several servers | works, renewal too | one pin per server | one pin per server | n/a |
| First connection | the user must get the file safely | the user must check the value | the user must check the value | open to a man-in-the-middle |

Notes:

- **Hostname.** A certificate pin compares the exact bytes of one
  certificate. A different name in it does not change who holds the key. With
  a CA file, the name must match, so `192.168.1.20` fails when the
  certificate says only `bnc.home.example`
  (`ERR_TLS_CERT_ALTNAME_INVALID` above).
- **Expiry.** Many bouncer certificates outlive their dates, and the user
  has already said "this exact certificate". WeeChat skips dates when a
  fingerprint is set; soju skips all checks. A check on dates with a pin
  would block the user and add little: an attacker with a stolen key can
  use it before the expiry too.
- **Renewal.** Let's Encrypt certificates are publicly trusted, so they need
  no pin. A pin or a CA file is for certificates nobody else trusts. Those
  are usually made by hand or by the bouncer (for example `znc --makepem`).
  An SPKI pin survives a renewal only if the key is kept. We did not find a
  bouncer that keeps its key on renewal by default, so an SPKI pin would
  mostly add a second kind of value for users to tell apart.
- **Mismatch.** A changed certificate looks the same as an attacker. honk
  must stop, not ask "trust anyway?" while connecting. The user changes the
  config on purpose. This is what WeeChat and soju do.
- **Trust on first use.** It adds state (a known-hosts file), and the first
  connection can be the attacked one. No client we read offers it. A
  fingerprint in the error message is almost as convenient, and the user
  makes the decision.
- **Client certificate.** With `rejectUnauthorized: false`, the TLS
  handshake finishes before honk checks the pin, so a client certificate
  (SASL EXTERNAL) is sent to a server not yet checked. The certificate is
  public and an attacker can't use it without the key, but it names the
  user. With the default checks, Bun refuses earlier
  ([net.ts#L642-L655](https://github.com/oven-sh/bun/blob/bun-v1.4.5/src/js/node/net.ts#L642-L655)).

## STS

- The spec: "Clients MUST use sufficient certificate verification to ensure
  the connection is secure without any errors. This might involve validation
  against a system root certificate bundle or a user-specified trust root."
  ([sts.md#L27](https://github.com/ircv3/ircv3-specifications/blob/df2f2f244d8fab3d9e0a5843662d48cb48cef90f/extensions/sts.md#L27),
  [ircv3.net](https://ircv3.net/specs/extensions/sts)). A pin or a CA file
  the user set is a "user-specified trust root", so such a link is secure
  for STS.
- The spec: "Once an STS persistence policy has been verified, clients MUST
  refuse to connect if a secure connection cannot be established to the
  server for any reason"
  ([sts.md#L53](https://github.com/ircv3/ircv3-specifications/blob/df2f2f244d8fab3d9e0a5843662d48cb48cef90f/extensions/sts.md#L53)).
  A pin mismatch is such a case. honk already treats every certificate error
  as fatal, and it never falls back to plain text
  (`src/irc/protocol/session.ts:700-703`, `src/irc/replies.ts:297-307`).
- honk stores a policy only from a TLS link (`stsOut` in
  `src/irc/protocol/registration.ts:104-116`). The same `base` (with `ca`)
  goes to a TLS link from the config and to one from an STS upgrade
  (`src/irc/protocol/session.ts:656-667`). **Recommendation:** pass the pin
  in `base` too, so the pin also guards a link that STS moved to TLS.
- Policies are kept by host name (`src/irc/protocol/sts.ts:31-37`), and pins
  by server entry. Two config entries for one host with different pins would
  share one policy. That is fine: the policy says only "use TLS".

## Convenience: getting the fingerprint

Commands, run against the lab (`openssl` 4.1.0 from Homebrew and the macOS
LibreSSL 3.3.6 both work):

```
$ echo | openssl s_client -connect 127.0.0.1:16697 -servername localhost 2>/dev/null | openssl x509 -noout -fingerprint -sha256
sha256 Fingerprint=72:BA:2F:A9:F0:50:A1:0B:E1:E6:F6:4E:3A:9A:67:35:89:04:2E:8A:A8:51:92:EB:C4:06:E0:BE:B7:F6:D3:27
```

This is the same value Bun's `fingerprint256` printed for the lab above. It
is safer to read the value on the bouncer's own machine, from the file, since
then no network is involved:

```
$ openssl x509 -in /path/to/znc.pem -noout -fingerprint -sha256
```

One trap we hit: OpenSSL 4.1.0 printed a different, wrong fingerprint on
each run when `-ext basicConstraints` was added to the same `x509` command.
The DER hash (`openssl x509 -outform DER | shasum -a 256`) matched the value
without `-ext`. We did not look for the cause. Docs should show the short
command only.

**Recommendation:** honk prints the value itself, so most users never need
openssl. A sample of the error text:

```
The TLS certificate of bnc.home.example:6697 was rejected: it is self-signed. honk stopped reconnecting. Its SHA-256 fingerprint is 72:BA:2F:...:D3:27. If this is your own server and the value matches the one on that server, add "tlsFingerprint": "72:BA:2F:...:D3:27" to it in ~/.config/honk/config.json, then type /connect.
```

(The full 95-character value goes in the real message; it is shortened here
only to fit.) And on a mismatch:

```
The TLS certificate of bnc.home.example:6697 was rejected: it does not match "tlsFingerprint" in your config (the server sent 6C:BA:6D:...). honk stopped reconnecting. If the server got a new certificate, put its fingerprint in the config, then type /connect.
```

## Recommended design

**Recommendation**, as code steps:

1. Config. Add `tlsFingerprint?: string` to `ServerConfig`
   (`src/types.ts:7-26`) and copy it in `src/config.ts:188-204`. Check it
   in the loop at `src/config.ts:174`: after removing `:` and spaces, it must
   be 64 hex digits. Otherwise throw a `ConfigError` in the style of the
   others, for example
   `"tlsFingerprint" must be a SHA-256 fingerprint, such as "72:BA:2F:...", not "abc"`.
   Example config:

   ```json
   {
     "servers": [
       {
         "name": "home",
         "host": "bnc.home.example",
         "port": 6697,
         "nick": "goose",
         "tlsFingerprint": "72:BA:2F:A9:F0:50:A1:0B:E1:E6:F6:4E:3A:9A:67:35:89:04:2E:8A:A8:51:92:EB:C4:06:E0:BE:B7:F6:D3:27"
       }
     ]
   }
   ```

2. Session. Add `fingerprint` to `SessionOptions` and to `base` in
   `target()` (`src/irc/protocol/session.ts:656-667`), and pass it from
   `openConnection` (`src/irc/manager.ts:890-906`).
3. Transport. In `tcpTransport.open` (`src/irc/protocol/transport.ts:76-86`):
   when `t.fingerprint` is set, pass `rejectUnauthorized: false` and no `ca`.
   In the `secureConnect` handler, before `resolve`, compare
   `sock.getPeerCertificate().fingerprint256` (normalized) with the pin. On a
   mismatch, destroy the socket and reject with an error whose `code` is a
   new honk code, such as `ERR_TLS_CERT_PIN_MISMATCH`, and which carries the
   fingerprint the server sent. Compare only the leaf; never a chain entry
   (the soju bug). Never use `checkServerIdentity` for this.
4. Error. Add the new code to `CERT_REASONS` (`src/irc/replies.ts:285-295`),
   so it is fatal like the others. In `describeCertError`, for
   `DEPTH_ZERO_SELF_SIGNED_CERT`, `SELF_SIGNED_CERT_IN_CHAIN` and the
   "unknown authority" codes, add the fingerprint and the config line. Do not
   offer the pin for `ERR_TLS_CERT_ALTNAME_INVALID`, `CERT_HAS_EXPIRED` or
   `CERT_REVOKED` on a publicly trusted certificate: those mean something is
   wrong, and a pin would hide it.
5. Fingerprint for the error. After a fatal certificate error, open one
   more TLS connection with `rejectUnauthorized: false`, without the client
   certificate, read `fingerprint256` in `secureConnect`, and destroy the
   socket without writing. Give it a short timeout, and leave the
   fingerprint out of the message if it fails. Doing it in the first
   connection instead would mean `rejectUnauthorized: false` on every link,
   so a bug in honk's own check would turn checks off.
6. Test. In fakeircd's TLS mode: the right pin registers (001), a wrong pin
   ends with the new fatal code and sends no bytes, and no pin gives the
   self-signed error with the fingerprint in its text.
7. Docs. Update `dev/fakeircd/cli.ts:176`, which today tells developers to
   use `NODE_EXTRA_CA_CERTS`, to print the `tlsFingerprint` line instead.

Not in this design: no switch that turns checks off, no SPKI pin, no
trust-on-first-use, and no prompt while connecting.

## Open questions

1. Should `tlsFingerprint` also take a list, so a user can add the new value
   before the bouncer changes its certificate? WeeChat allows a list split by
   commas. A JSON array would be easy to add later without breaking a string.
2. Should honk show a note in *status when a pinned certificate has expired,
   even though it still connects?
3. Is `tlsCa` still wanted for a home CA? The transport already has `ca`.
   If it is added, it should replace the default roots for that server, as
   Bun does now, and keep the hostname and expiry checks.
4. Should the pin also be settable from `/connect` (for example
   `/connect bnc.home.example +6697 --fingerprint ...`), or only in the
   config file?
5. With SASL EXTERNAL and a pin, the client certificate goes to the server
   before the pin check. Is that acceptable, or should honk refuse that
   combination until Bun lets a check run inside the handshake?
6. Not verified: whether WeeChat's GnuTLS one-line certificate print, shown
   on failure, includes a fingerprint; and the exact Go and rustls error
   texts that senpai and Halloy show.
