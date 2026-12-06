# Encrypted DMs keep their keys on installed devices, never in a Core

Status: proposed (grilled 2026-12-06, updated the same day for the post-quantum news
and the flood-limit research). Research and the prototype:
`docs/research/encrypted-dms.md`, branch `prototype/e2e-dm`.

honk encrypts DMs between honk users end to end. A Core may be run by someone
else, such as honk.cloud serving many users, so the goal is: **the person or
company that runs a Core cannot read encrypted DMs, even if they try.** It
protects against whoever runs the server, not against whoever writes the client
(see "Releases" below).

In this ADR a **device** is an installed honk that holds encryption keys: the
TUI, or a future iOS or Android app. ADR 0009's Device, a browser that logged in,
is not one: the web UI never holds encryption keys.

## Where the keys live

- Keys live only on devices. A Core never holds a private key, a chat key, or a
  decrypted encrypted DM. This is one design for every setup: today's
  one-process honk is simply one device with no Core.
- The web UI never holds encryption keys, on any Core, because its code comes
  from the Core, which could change it for one user without a trace (the
  WhatsApp Web problem). It shows channels and plain DMs, and says that encrypted
  DMs open in the honk app or the TUI.
- Encrypted DMs work between any two honks over IRC: honk.cloud, a self-hosted
  Core, or a one-process honk. A Core is only a cache and a mailbox, never an
  authority on keys.

## Devices and the device list

- Each device has its own keys: an X25519 honk key for chats, and an Ed25519
  signing key used only to sign device lists, never messages, so chats stay
  deniable. Signatures are checked strictly: small-order keys are refused, and a
  signature has one valid byte form.
- A person has at most 3 devices for now (desk, laptop, phone). The sender runs
  one chat per device of the receiver, but encrypts each message only once (see
  "Chats"). The cap may rise later; lowering a cap would remove someone's device,
  so it starts low.
- The **device list** is one signed list with a version number and an end date:

  ```
  devices of bob, version 7, valid until 2027-06-06:
    <device id>  sign:Ed25519...  dh:X25519...
    <device id>  sign:Ed25519...  dh:X25519...
  signed by: <device id of the laptop>
  ```

  It must be signed by a device on the previous version that the reader trusts.
  A reader keeps the highest version it has seen and refuses lower ones. On the
  wire it holds keys only; device names ("bob's iPhone") travel inside encrypted
  chats. A device id is the first 8 bytes of a hash of the signing key.
- The list expires 6 months after signing. Any device in use renews it
  automatically each month. A friend whose copy expired sees "bob's device list
  expired" and checks again with a code or the vouch. Expiry is the backstop for
  a removal that never reached someone.
- Any linked device may link a new one, phones included. The link travels
  outside the Core: a QR code a camera reads, or a code typed by hand, so a
  dishonest Core cannot swap in its own key. A device with no camera takes a
  one-time link code made on a linked device.
- Two devices are recommended, not required. honk suggests a second one once, at
  first start. Removing a device must be signed by another device on the list.
- The GitHub vouch signs a desktop device's signing key (with an SSH key from
  ssh-agent, as `/secure github` does today). Phones are trusted because a
  vouched device signed them into the list. There is no person-level master key.
- Losing every device means starting over: a new install makes a new list.
  Friends see a careful prompt when the new desktop carries a vouch from the same
  GitHub user, and today's loud warning without one. No recovery code in this
  version.

## Trust

- Trust is per person. A code compared on first contact, or a GitHub vouch you
  accept, covers a hash of the person's device list. Every device on it, and every
  later version signed by a device on it, needs no code.
- Each device-to-device chat still has its own keys, so no device can read
  another device's chat.
- Your trust list is shared among your own devices, encrypted per device, through
  your Core's mailbox.

## The Core's jobs for encrypted DMs

- **A mailbox.** It keeps encrypted lines and handshake requests for a device
  until that device fetches them. A handshake request lasts 24 hours, a stored
  line 7 days, at most 1000 lines per device. A line is deleted once its device
  has it. Senders get no delivery receipt.
- **A directory.** It caches your signed device list and answers "devices?" for
  you while no device of yours is attached. It cannot change the list, only hold
  back newer versions.
- **A router.** Copies of the lines you send, for your other devices, and changes
  to your trust list go from your device to your Core and out of its mailbox,
  encrypted per device, never over IRC.
- **A shortcut inside one Core.** When the receiver's nick on that network is
  held right now by a connection of the same Core, the Core puts the encrypted
  line straight into the receiver's device mailboxes instead of sending a
  PRIVMSG. The line stays end-to-end encrypted, and devices are not told which
  way it went. Users of one honk.cloud then have no flood limits or dropped lines
  between them, and the IRC network does not see those DMs.

Between people on different Cores, lines travel over IRC.

There is no offline start: a chat begins only when both people have a device
attached, and a request waits in the mailbox until then.

## Chats

- The handshake stays the prototype's (commit, then reveal, two codes, the honk
  keys in X3DH style, the confirm line with both nicks), but its secrecy is hybrid
  from version 1: X25519 plus ML-KEM-768. The side that starts sends a one-time
  ML-KEM key with its one-time X25519 key, and the commitment covers both. The
  other side answers with an ML-KEM ciphertext, sent with its confirm line, after
  the open. The chat keys come from both secrets together, as X-Wing combines
  them, so a chat stays secret if either half holds. The code covers only `sid`,
  both X25519 keys and the ML-KEM key, never the ciphertext: the ciphertext is
  chosen last, so a man in the middle could make new ones until the codes match
  (a million tries take about 26 seconds on one core). The ciphertext goes into
  the chat keys and the confirm line instead, so a swapped one makes the
  handshake fail. This costs about 8 more IRC lines per handshake. Wire version 2 adds the
  device id:

  ```
  +honk-e2e 2 m <device id> <sid> <data>
  ```

  Version 1 is dropped; it never shipped.
- A handshake is about 12 lines, sent as numbered parts ("part 3 of 8"). The
  receiver collects them for up to 60 seconds and asks for a missing part with
  `again <sid> <part>`, at most 3 times, then fails with a clear note. Libera
  drops lines to a busy nick without telling the receiver, so this is needed. The
  request needs no protection: the parts are public keys, and the commitment and
  the code still catch tampering. Handshakes to several devices go one after
  another.
- A message is encrypted once, with a fresh 32-byte message key. That key is
  wrapped (encrypted) under each receiving device's own chat key, about 60 bytes
  per device. A short message and its wraps fit in one line; otherwise it takes
  two. So a message costs 1 or 2 lines whatever the number of devices:

  ```
  +honk-e2e 2 m <sids> <ciphertext> | <dev1: wrapped key> <dev2: wrapped key> <dev3: wrapped key>
  ```

  Each device keeps its own chat keys and ratchet, so no device can read another
  device's chat. Copies for your own devices reuse the same ciphertext with wraps
  for them.
- Chat keys are saved on the device, encrypted, so a restart does not end a chat.
  A hash ratchet moves each direction's key forward after every line and forgets
  the old key. It keeps the keys of skipped lines, up to 200 per chat for 7 days,
  because a bouncer plays back lines after newer live ones. Devices make a new
  handshake by themselves every 30 days or 10000 lines; it needs no code, because
  the devices are already trusted.
- Lines a bouncer plays back are decrypted when their chat still exists; the
  counter refuses a line seen before, and a line too old for the ratchet is
  ignored without a note. Played-back handshake lines never count, as today.
- A device keeps the encrypted DMs it decrypted in its own local Log, in a
  separate table, never on a Core, with the normal retention rules. A new device
  does not get older history.
- "nochat" stays as a repair tool for lost chat state. Only a device that had the
  chat answers with it.
- Encrypted lines go through honk's existing send queue (5 lines at once, then 1
  per second, off when the server advertises SAFERATE), with no pacing of their
  own. That fits Solanum's code defaults (Libera: 5 at once, then 2 per second,
  "Excess Flood" past 20 waiting lines; at most 10 recent messages to one nick,
  then drops) and oftc-hybrid's (disconnect past about 2.5 KB waiting). Through
  soju, soju adds 1 line every 2 seconds, so a handshake takes about 4 seconds.
- Plain PRIVMSG lines only. Libera strips client-only tags, OFTC has none, and
  soju does not store `TAGMSG` in its history, so a `TAGMSG` path would help only
  Ergo and InspIRCd.

## Post-quantum, and what depends on the curves

Secrecy and authentication are treated differently, as in Signal's PQXDH and
Apple's PQ3:

- **Secrecy is hybrid now** (above), against "record now, decrypt later".
- **Authentication stays classical for now**: device lists are signed with
  Ed25519 only, and the honk key proves itself with X25519. An attack on
  authentication must happen live, a checked signature cannot be forged later,
  and a hybrid Ed25519 plus ML-DSA-44 signature would make a 3-device list about
  6 KB (about 18 IRC lines per friend per change) while the honk key proof would
  still be classical. Authentication moves to post-quantum later in one step: the
  device list, the honk key proof and the vouch together.
- **A compared code does not depend on the curves.** With the commitment, a man in
  the middle gets two different transcripts and two different codes, whatever
  math he can do, as long as the code covers only values fixed by the commit
  order (above). Only the paths with no code depend on curve hardness: a trusted
  honk key, the GitHub vouch, and the device list.
- **`"e2e": { "requireCode": true }`** turns every path with no code off, so each
  new chat needs a code. Anyone can set it at once; a signed release flips the
  default if the curves turn out to be weak. There is no remote switch: whoever
  ran it could turn trust off for everyone, or quietly leave it on.
- **Vouch keys:** `ssh-ed25519`, RSA (2048 bits or more), and ECDSA P-384 and
  P-521 are accepted. GitHub refuses new RSA uploads under 3072 bits since
  2026-10-14, but older 2048-bit keys keep working there, so they keep working
  here. ECDSA P-256 is refused (Chrome stops trusting P-256
  certificate authorities on 2027-03-15). OpenSSH's hybrid `ssh-mldsa44-ed25519`
  is added once GitHub lists such keys; Bun 1.4.5 already has ML-DSA-44.

Why now: NIST IR 8547 (final, 2026-10-27) deprecates ECDSA, EdDSA, RSA and
elliptic-curve Diffie-Hellman after 2030 and disallows them after 2035, and a
joint ONCD, NSA and CISA statement of 2026-12-02 says AI companies "have disclosed
discoveries that impact the security of some cryptography currently in use",
without naming it. No primary source says X25519 or Ed25519 is broken. Details
and sources: `docs/research/encrypted-dms.md`, "Crypto news of late 2026".

## Releases

Encryption cannot protect you from the program doing the encrypting, so:

- honk.cloud never serves client code.
- The TUI updates only from signed GitHub releases, when you run `honk upgrade`.
- Releases are signed with a public log, such as Sigstore. They are also
  reproducible: v0.3.0 rebuilt from its tag with Bun 1.4.5 on linux/amd64 matches
  `SHA256SUMS` byte for byte. The release notes say how to check it.
- The protocol is written down in the repo. That keeps it "published" under the
  US export rules, so no filing is needed (15 CFR 742.15(b)). An App Store
  listing in France needs an ANSSI declaration unless the app uses CryptoKit only.
- Building from source stays possible.

## Considered options

- **Keys in the Core.** Fine for a Core you run yourself, but the operator of a
  shared Core could read every encrypted DM. Shipping it first would mean two
  designs and a migration that friends would see as "new key" warnings.
- **Keys in the web UI, with a Code Verify-style extension.** Much work for a
  warning few people would install. Signal has no web client for this reason.
- **One identity key copied to every device** (old Signal). One stolen device
  could not be removed without a new key on all of them.
- **A hash chain of list changes** (Tailscale's AUMs). Needed for large lists;
  with 5 devices a whole signed list is simpler and cannot fork.
- **A person-level master key** (Matrix cross-signing). One more secret, kept on
  a server you do not trust.
- **Post-quantum signatures now** (Ed25519 plus ML-DSA-44 on device lists). Large
  lists over IRC, and little gain while the rest of authentication is classical.
- **ML-KEM-1024.** About 2 more IRC lines per handshake, for a margin Chrome,
  OpenSSH and Signal do not use.
- **A remote "codes only" switch.** It would give its operator control over
  everyone's trust.
- **Each message sent once per device.** 3 lines per message for 3 devices, 6
  seconds through soju.
- **A `TAGMSG` path with big client tags, or `draft/multiline`.** Neither works on
  Libera, OFTC or soju.
- **A new handshake every 7 days.** About 12 lines per device each time, for
  little gain over the per-line ratchet.
- **Prekeys** (X3DH) for an offline start. A second handshake type, and first
  contact could not use the short code. Possible later without changing the rest.
- **History on new devices** through an encrypted backup (Matrix). Another stored
  secret on the Core.
- **A full Double Ratchet.** Heals faster after a stolen key, but adds much state,
  and IRC lines can go missing.
- **Encryption only between users of one Core.** Simpler, but not IRC.
- **A direct link between Cores, set up over IRC (as DCC was).** No flood limits
  or dropped lines, and the network sees less. But it shows each peer your IP
  address, fails behind home NAT and on phones without a relay, opens a port
  anyone can push to, and needs a protocol between Cores of different owners.
  Left for later: the lines it would carry are the same opaque lines, so it can
  be added without changing the encryption, off by default with its own config
  key (ADR 0007), falling back to IRC.

## Consequences

- Most of the prototype's code moves from the manager to the device side: the
  handshake, the honk key, the trust file. The Core gains the mailbox and the
  device-list cache.
- A web-only user, on honk.cloud or a self-hosted Core, has no encrypted DMs.
- The Log gains a table for decrypted encrypted DMs, local to each device.
- Each device keeps its honk key and signing key in the platform's store: the
  iOS Keychain (`AfterFirstUnlockThisDeviceOnly`), a file wrapped by an Android
  Keystore key, the macOS login keychain, or Secret Service on Linux, with the
  0600 file as the fallback. None of them can sit in a Secure Enclave or
  StrongBox, which do not support Curve25519.
- Open before building: Libera's and OFTC's real flood settings (not published;
  the numbers above are code defaults), the honk.cloud accounts ADR (passkey
  signup, the "what we can see" notice, pairing from a web session), and a
  machine-checked model (ProVerif or Tamarin) of the hybrid handshake.
