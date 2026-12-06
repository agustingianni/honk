# Encrypted DMs keep their keys on installed devices, never in a Core

Status: proposed (grilled 2026-12-06). Research and the prototype:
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
- A person has at most 5 devices. The sender runs one chat per device of the
  receiver and sends each line once per device.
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

There is no offline start: a chat begins only when both people have a device
attached, and a request waits in the mailbox until then.

## Chats

- The handshake stays the prototype's: commit, then reveal, two codes, the honk
  keys in X3DH style, the confirm line with both nicks. Wire version 2 adds the
  device id:

  ```
  +honk-e2e 2 m <device id> <sid> <data>
  ```

  Version 1 is dropped; it never shipped.
- Chat keys are saved on the device, encrypted, so a restart does not end a chat.
  A hash ratchet moves each direction's key forward after every line and forgets
  the old key. Devices make a new handshake by themselves every 7 days or 10000
  lines; it needs no code, because the devices are already trusted.
- A device keeps the encrypted DMs it decrypted in its own local Log, in a
  separate table, never on a Core, with the normal retention rules. A new device
  does not get older history.
- "nochat" stays as a repair tool for lost chat state. Only a device that had the
  chat answers with it.
- Lines are paced, because one message to someone with 5 devices is 5 IRC lines.
  The 5-device cap is final only after flood limits on real networks are
  researched.

## Releases

Encryption cannot protect you from the program doing the encrypting, so:

- honk.cloud never serves client code.
- The TUI updates only from signed GitHub releases, when you run `honk upgrade`.
- Releases are signed with a public log, such as Sigstore. Reproducible builds
  come once Bun's `--compile` is checked for them.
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
- **Prekeys** (X3DH) for an offline start. A second handshake type, and first
  contact could not use the short code. Possible later without changing the rest.
- **History on new devices** through an encrypted backup (Matrix). Another stored
  secret on the Core.
- **A full Double Ratchet.** Heals faster after a stolen key, but adds much state,
  and IRC lines can go missing.
- **Encryption only between users of one Core.** Simpler, but not IRC.

## Consequences

- Most of the prototype's code moves from the manager to the device side: the
  handshake, the honk key, the trust file. The Core gains the mailbox and the
  device-list cache.
- A web-only user, on honk.cloud or a self-hosted Core, has no encrypted DMs.
- The Log gains a table for decrypted encrypted DMs, local to each device.
- Open before building: flood limits on real networks (the device cap and
  pacing), export rules for shipping crypto, the honk.cloud accounts ADR
  (passkey signup, the "what we can see" notice, pairing from a web session),
  and where iOS and Android keep these keys.
