# Encrypted DMs between two honk users

Everything we learned, in one place: the research, the design, a prototype, and
three rounds of review. Written 2026-12-06 on branch `prototype/e2e-dm`
(worktree `honk-e2e-proto`), based on main at ffbfea4. The branch is a throwaway
prototype; only the decisions here should reach main.

## The short version

- Two honk users can start an encrypted DM over plain IRC with no dependencies.
  Bun's WebCrypto has everything needed: X25519, HKDF, AES-GCM and SHA-256.
- The encryption is the easy part. The hard part is proving that nobody sits in
  the middle. Every IRC design that skipped that proof (FiSH) is broken.
- The design: new keys for each chat, a **commitment** first, then a **6-digit
  code** that both people read to each other by voice. A server in the middle
  then gets one guess in a million per chat.
- The lock sits in honk's **Core**, so every Client of one honk (TUI, web, a
  future phone app) shares the chat.
- A prototype works. Four reviews (two by Claude Opus, one by Codex, one by
  Claude Fable) found no flaw in the crypto, but many in how it was wired into
  honk. Those are fixed, except four small items (see "What is still open").
- Most bugs were not crypto bugs. They were places where plain text could still
  slip out: a nick change, a restart, a second send path, a fake note on screen.

## Words used here

| Word | Meaning |
|---|---|
| E2EE | End-to-end encryption: only the two people can read the messages, not the server between them. |
| Key exchange | Two people agree on a secret key in public. Here: X25519. |
| Man in the middle | Someone between the two people (the server) who swaps the keys and reads everything. |
| Code | 6 digits made from the keys. If both screens show the same code, nobody is in the middle. |
| Commitment | Sending a hash of your key before the key itself, so you cannot change it later. |
| Core | The long-running honk process that owns the IRC connections (ADR 0008). |
| Client | What shows the Core: the TUI, the web UI, maybe a phone app. |
| Session | One encrypted chat with one nick, from `/secure` to `/secure off`. |
| Line | One message in a buffer, as honk stores it (GLOSSARY.md). |

## The problem

IRC has no standard for encryption. A server sees every message in plain text,
and so does a bouncer such as soju. Some facts that shape any design:

- **Only plain messages travel everywhere.** Libera relays only the `+typing`
  client tag, so a design that needs other tags breaks there. The design below
  sends ordinary PRIVMSG text.
- **Lines are short.** An IRC line is 512 bytes, and the server adds the sender's
  prefix on the way. After base64, a counter and a 16-byte tag, about 240 bytes
  of text fit in one encrypted line. Longer messages are cut into several lines.
- **The server is the attacker.** Anything the server can do, it may do: read,
  drop, delay, reorder, replay, forge a sender, send any command.

## How it works, in three lessons

### Lesson 1: two people can make a shared secret in public

This is a Diffie-Hellman key exchange. The classic picture uses paint: mixing is
easy, un-mixing is practically impossible.

```
public colour:  yellow (everyone knows it)
alice:  yellow + her secret red   -> sends orange
bob:    yellow + his secret blue  -> sends green
alice:  green  + her secret red   -> brown
bob:    orange + his secret blue  -> the same brown
server: saw orange and green, cannot make brown
```

In honk the "paint" is X25519. We tested it in Bun:
`crypto.subtle.deriveBits({ name: "X25519", ... })` gives both sides the same 32
bytes.

### Lesson 2: without a check, the server can sit in the middle

Alice cannot tell whether the green mix came from Bob or from the server. An evil
server does the exchange twice, once with each person. It decrypts every message,
reads it, and encrypts it again. Both people see a working "encrypted" chat.

That is FiSH. WeeChat's own FiSH script says its key exchange "can be considered
utterly broken in terms of security".

The fix: both people compare something made from the keys, through a channel the
server does not control (a phone call, in person, another app). With a server in
the middle, Alice and Bob hold different keys, so their codes differ:

```
alice's screen:  912 840
bob's screen:    715 866     -> different: someone is in the middle
```

We saw exactly this in the live test, with an evil proxy between two honks.

### Lesson 3: a short code needs a commitment

Long codes cause mistakes (a study of 162 people), so we want 6 digits. But with a
plain exchange the server can try many fake keys until one gives matching codes.
A laptop does about 50,000 X25519 operations a second, so a million tries take
about 20 seconds.

A commitment stops this. Alice first sends only a hash of her key, so she is locked
in before she sees Bob's key. The server must pick its fake keys before it learns
the real ones, so it gets **one guess per chat**, with odds of 1 in 1,000,000. A
wrong guess shows up as two different codes.

This is the pattern ZRTP uses for phone calls. Pasini and Vaudenay proved it secure
in 2006 ("SAS-Based Authenticated Key Agreement").

## What exists today, and what people say

| Option | Security | Privacy | Easy for honk | Maturity | Why |
|---|---|---|---|---|---|
| FiSH (DH1080 + Blowfish) | 1 | 1 | 3 | 5 | Works in irssi, WeeChat, HexChat, mIRC. Nothing checks the key exchange, so the server can sit in the middle. |
| OTR v3 | 3 | 4 | 1 | 4 | Forward secrecy and a real check (SMP). Large old spec, 1536-bit DH and SHA-1. libotr had two critical heap bugs. Clients are dropping it. |
| Olm over IRC (Kiwi plugin-olm) | 3 | 3 | 1 | 1 | Strong Matrix design, but libolm is deprecated with timing leaks, and it needs client tags Libera does not relay. |
| e2e.dll / znce2e | 2 | 1 | 2 | 1 | Its README admits no forward secrecy and no replay protection. XChaCha20 is not in WebCrypto. |
| **honk plan A: commitment + 6-digit code** | 4 | 4 | 5 | 3 | Only WebCrypto. A proven pattern. Our code is new, so it needs review and tests (done below). |
| honk plan B: CPace phrase | 5 | 4 | 1 | 3 | No code to compare. Needs ristretto255 written by hand with BigInt, which is not constant-time. |
| Later: identity keys (Noise XX or KK) | 4 | 3 | 3 | 4 | Check once, then trust. Adds "key changed" warnings and long-term keys to store and lose. |

Five is best. "Privacy" means what stays safe besides the text: old messages after
a key is stolen, and history kept in the bouncer.

**What people love:**

- Short codes read aloud. magic-wormhole's `4-purple-sausages` came from a failed
  earlier design: usability was the point.
- Codes that work in a terminal: 6 digits are "easier to read aloud over a noisy
  call" (huddle-core).
- No server changes. Every IRC design that got used rides on plain messages.
- Messages that go away, and no long-term keys to manage. Filippo Valsorda: "A
  long-term key is as secure as the minimum common denominator of your security
  practices over its lifetime."

**What people complain about:**

- Nobody checks the code. Plugins leave the check for later.
- Warning fatigue. "Safety number changed" nearly always means a new phone.
- Lost history: Matrix's "unable to decrypt" after adding a device.
- Chatty handshakes: FiSH's check takes "fifteen or more" NOTICEs.
- Silent half-failures: one side rejects the handshake, the other never knows.
- Dying plugins: Gajim dropped OTR, libolm is deprecated.

**Past failures, and the rule each one teaches:**

| When | What happened | Rule |
|---|---|---|
| Always | FiSH never checks the key exchange. | The check is the security, not an extra. |
| 2012 | libotr CVE-2012-3461: heap overflows in the base64 decoder. | The parser is what attackers hit first. |
| 2016 | libotr CVE-2016-2851: a huge message overflows an integer, then the heap. Rated 9.8. | Limit the size of joined parts. |
| 2022 | Matrix, 5 CVEs: a code check mixed up two kinds of keys. | One strict decoder and one key per message type. |
| 2024 | libolm deprecated, with a base64 timing leak. Not fixed. | Do not depend on a crypto library without a maintainer. |
| 2024 | vodozemac CVE-2024-40640: base64 timing leak again. | Keep base64 strict and simple. |

## The recommendation

**Build plan A.** It uses only WebCrypto, it is small (about 700 lines in the
prototype), and its pattern is proven.

**Plan B, later:** a PAKE such as CPace. Both people type the same short phrase,
such as `tiger-lamp-41`, before the handshake, and a server in the middle fails by
itself. It needs raw curve math that WebCrypto does not have.

**Identity keys, later:** compare a code once per person, then honk warns only when
their key changes: `ben's key changed since 2026-12-01`. This also fixes code
fatigue, and it lets honk tell "the ben from yesterday" from "someone now using the
nick ben".

## Where the lock sits: the Core and its Clients

honk is splitting into a Core and Clients (ADR 0008). The encryption has to end
somewhere.

```
Option 1 (recommended): the lock in the Core
phone --+
        +-- ann's Core [lock] ==encrypted through IRC and soju== ben's Core [lock] -- TUI
TUI ----+

Option 2: the lock in every device
phone [lock] ==+
               +== ann's Core ==== ben's Core ==== TUI [lock]
TUI [lock] ====+
```

**Option 1, in the Core (recommended):**

- One implementation, in TypeScript with WebCrypto. Every Client gets it without
  crypto code of its own.
- Many devices work: start the chat on the phone, keep reading at the desk.
- Clients stay simple: they show the code and send `/secure 045433`.
- The cost: you trust the machine that runs your Core. On your own computer, fine.
  On a VPS, the provider could read your chats. The link to the Client must be a
  Unix socket or HTTPS you control. Cloudflare Tunnel can read the traffic
  (ADR 0009).

**Option 2, in every device:** crypto in every app (WebCrypto, CryptoKit, Java
APIs or Tink). Each device needs its own session, so ben compares a code with each
of ann's devices: the Matrix problem. The Core sees only ciphertext, so no search
and no text in notifications. And the web UI gains little, because its JavaScript
comes from the Core anyway.

We use only primitives every platform has built in, so option 2 stays possible
later.

## Who we defend against

**Anything between the two users.** The network, a proxy, the bouncer, the IRC
server, linked servers, IRC operators. Each can do no more than a malicious server.

**Other users on the network.** Anyone can send you lines, take a nick after its
owner quits, use a lookalike nick, and spam you.

**Not defended:**

- Metadata: who talks to whom, when, and how much.
- The machine that runs your Core, and a hacked laptop.
- A user who does not really compare the code.

**Rules that follow from this, with examples:**

- **Compare the code outside IRC.** If ann and ben type their codes into the same
  DM, the server rewrites them:

  ```
  ann types:  my code is 045 433
  ben sees:   my code is 912 840     (the server changed it)
  ```

- **A code proves "we share keys", not "you are ben".** `bеn` (with a Cyrillic
  "е") can ask ann for `/secure` in #rust. If ann compares the code with that same
  person, it matches. Compare the code with the real ben, through a channel you
  already trust for him, such as his phone number.
- **Fake honk notes are a real attack.** A server can send text that looks like
  honk's own "Compare this code" note. See finding 15: this broke the first fix.

## The protocol

### What the user does

```
ann:  /secure                     (in the DM with ben)
      [e] Asked ben for an encrypted chat. They accept with /secure.
ben:  /secure
      [e] Read this code to ann by voice or another app, not in this chat: 167 285.
          Then type the code ann reads to you: /secure <code>.
(on the phone) ann: "one six seven, two eight five"   ben: "one six seven, two eight five"
ann:  /secure 167285
      [e] Encrypted. The codes match. Lines marked [encrypted] are from ben's honk.
ann:  door code is 7731
      ann | [encrypted] door code is 7731
ann:  /secure off                 (back to plain text)
```

Each person types the code the **other** person reads aloud, and honk compares it
with its own code. So nobody can confirm without listening, and a fake code on
screen does not help an attacker (see finding 15).

### What goes over IRC

All lines are plain PRIVMSG text. A client without the feature sees odd lines and
nothing else.

```
ann -> ben   +honk-e2e 1 commit X1V43Oj6ecNL saetcpjEsv-LAs7xsTcI3-sL9hTiTg-gC3GaKc3BTKU
ben -> ann   +honk-e2e 1 key    X1V43Oj6ecNL 1GrHQIXgZIVAgsE5T_vfNFvAhlh_fkAc7q3KiUW9OyQ
ann -> ben   +honk-e2e 1 open   X1V43Oj6ecNL U1_IxzEm9I-1Wm0QAWa2J5BTiwj9sJepx240HAiMqjE
either way   +honk-e2e 1 m      X1V43Oj6ecNL AAAAAAAAAADIZqOZ3Yw_wfbAxzvNzbWmvIWjw3fY...
```

- `X1V43Oj6ecNL` is the session id: 9 random bytes.
- `commit` is SHA-256 of ann's public key. `key` is ben's public key. `open` is
  ann's public key, which ben checks against the commit.
- `m` is an encrypted line: an 8-byte counter, then AES-GCM of one kind byte
  (message, action, or end) and the text.
- A plain `end` line can only cancel a request that has no keys yet. Once there
  are keys, "end" travels encrypted, so the server cannot forge it.

### How the keys are made

```
s      = X25519(my private key, their public key)    the same 32 bytes on both sides
t      = SHA-256("honk-e2e v1 transcript" | sid | A | B)
k_a2b  = HKDF-SHA256(s, salt t, "honk-e2e v1 a2b")   ann -> ben
k_b2a  = HKDF-SHA256(s, salt t, "honk-e2e v1 b2a")   ben -> ann
code   = HKDF-SHA256(s, salt t, "honk-e2e v1 code"), 64 bits, mod 1,000,000
nonce  = 4 zero bytes | 64-bit counter
AAD    = "honk-e2e v1 m" | sid | direction | counter
```

One key per direction, so the counter is a safe AES-GCM nonce. A counter that does
not go up is refused (replay). A counter that skips shows "1 encrypted line from
ben never arrived" (the server dropped it). Keys live in memory only.

### The rules for honk's version

1. **Commit before you reveal**, so 6 digits are enough.
2. **The user types the code the peer reads aloud.** `/secure ok` is not enough.
3. **Only honk writes notes in a protected DM.** honk's notes show `[e]` in the
   nick column. A server reply meant for that DM goes to `*status`.
4. **The encrypted state belongs to the DM and is saved.** `secure-dms.json` keeps
   server, nick and session id, never keys. It follows a nick change and survives
   a restart and a casemapping change.
5. **One gate for every line sent.** In a DM that must stay encrypted, no plain
   PRIVMSG, NOTICE, TAGMSG (typing) or MARKREAD (read marker) goes out, for every
   target in a list such as `ben,carol`.
6. **One gate for every Line shown.** A protocol line never shows. A plain line in
   a protected DM shows `[NOT ENCRYPTED]`, drawn by honk from a flag, not from text.
7. **New keys for every chat.** Nothing long-term to lose.
8. **A strict parser.** Canonical base64 only, exact lengths, at most 700
   characters, one shape per message type.
9. **Never fall back to plain text.** A blocked or failed send says why.
10. **No Log for encrypted lines, and no text in notifications** ("(encrypted
    message)").
11. **Use only X25519, HKDF, AES-GCM and SHA-256.** ChaCha20 is not in Bun.
12. **Write down what is not hidden:** metadata, the Core's machine, other devices.

## The prototype

### Where it is

| What | Where |
|---|---|
| Protocol and state machine | `src/irc/secureDm.prototype.ts` (about 700 lines) |
| Its tests (13) | `src/irc/secureDm.prototype.test.ts` |
| Send gate | `blockLine` in `src/irc/protocol/session.ts`, `blocksLine` in `manager.ts` |
| Shown-Line gate, notes, restore | `pushMessage`, `markStored`, `useSecureStore` in `manager.ts` |
| Marks | `encrypted`, `unencrypted`, `secureNote` in `src/types.ts`; drawn in `src/ui/ChatPane.tsx` |
| Evil proxy | `dev/e2e-prototype/mitm.ts` |
| Review reports and proofs | `dev/e2e-prototype/review*/` |

Every change in `src` is marked `PROTOTYPE e2e`.

### How to run it

```
cd ../honk-e2e-proto
bun test src/irc/secureDm.prototype.test.ts       # 13 tests, includes a man in the middle
bun dev/fakeircd/cli.ts --port 17667 --quiet --log wire.log
bun dev/e2e-prototype/mitm.ts 17670 17667         # honks on 17670 go through the attacker
```

Give each honk its own config, `XDG_DATA_HOME` and `XDG_STATE_HOME`, or it uses
your real servers and your real Log. `dev/e2e-prototype/t.sh NAME "text"` types
into the honk in tmux session `e2e-NAME`; `show.sh NAME` prints its screen.

### What the live tests showed

Up to six honk instances (ann, ben, cat, dan, eli) on fakeircd, plus the evil
proxy:

| Test | Result |
|---|---|
| ann and ben compare codes | both screens showed `167 285` |
| messages, Unicode, `/me`, a 600-byte line | arrived as `[encrypted]` Lines |
| evil proxy swaps every key | codes differ: `095 398` and `381 710` |
| evil proxy, plus crossed fake code notes | the fake notes landed in `*status`; the DM showed only `[e]` notes |
| server forges a plain line from ben | `[NOT ENCRYPTED] (forged) ignore the code` |
| server forges a line "from ann" | `[NOT ENCRYPTED]` on ben's side |
| server replays an old line | refused |
| ben becomes `ben2` | the chat goes on as `ben2`; nothing plain on the wire |
| cat takes the nick `ben` | cat's line shows `[NOT ENCRYPTED]` |
| `/msg ben2,cat secret` | blocked at the gate; nothing on the wire |
| ann restarts, then types first | refused: "This chat was encrypted before honk restarted"; nothing on the wire |
| the wire log | none of the secret lines |
| the Log | no encrypted lines, no protocol lines |

## The reviews

| Round | Reviewer | Code | Result |
|---|---|---|---|
| 1 | Claude Opus 5.5, protocol and state machine | first prototype | crypto held up; state-machine bugs |
| 1 | Claude Opus 5.5, wiring into honk | first prototype | 7 confirmed leaks and missing marks |
| 1 | Codex `gpt-6.2-astra`, `xhigh` | first prototype | most of the above, plus the fake-note attack |
| 2 | Claude Fable 5.2, `high` | after the fixes (b6f5e964) | no leak, no way past the code; 3 smaller findings |
| 2 | Codex | after the fixes | did not run: its safety filter refused the prompt |

Each reviewer got the code and the threat model, not the earlier findings.

### Every finding, and where it stands

| # | Severity | Finding, with an example | Status |
|---|---|---|---|
| 1 | critical | **A nick change leaked the next line.** After `:ben!b@h NICK ben2`, honk sent `PRIVMSG ben2 :second secret` in plain text, because the chat was found by the old nick. | fixed: the chat follows the rename; the old nick stays blocked |
| 2 | high | **A restart, then typing first, sent plain text.** | fixed: `secure-dms.json` |
| 3 | high | **`/msg ben,carol secret` went out plain.** | fixed: the send gate checks each target |
| 4 | high | **A multiline batch from the server had no mark.** | fixed: the shown-Line gate |
| 5 | medium | **A forged History line had no mark**, with a time the server chose. | fixed |
| 6 | medium | **A forged line "from you" looked like your own encrypted line.** | fixed: it shows `[NOT ENCRYPTED]` |
| 7 | medium | **Decrypted text went into desktop notifications.** | fixed: "(encrypted message)" |
| 8 | medium | **The server could drop a line unnoticed**: drop "do NOT sell", pass "the shares". | fixed: "1 encrypted line from ben never arrived" |
| 9 | medium | **Protocol lines showed as text** in a NOTICE, an ACTION or a batch. | fixed |
| 10 | medium | **No limit on requests.** 200,000 forged requests cost 117 MB. | fixed: 20 per server; requests expire after 10 minutes |
| 11 | low | **Typing notices went to the peer.** | fixed: the send gate |
| 12 | low | **Races in the state machine**: an old code could stay on screen, an old abort closed a newer chat. | fixed: every job checks its session is current |
| 13 | low | **A failed send looked sent.** | partly: a note now says it was not sent |
| 14 | low | **`/secure` did not work from the omnibox**, and the mark was stored in the Log. | fixed |
| 15 | critical | **The server could fake honk's code note.** A reply such as `:irc.example 799 ann :Read this code ... 912 840` showed like honk's own note. With crossed fake notes, a server in the middle wins even when users type the code. | fixed: only honk writes notes in a protected DM (`[e]`); others go to `*status` |
| 16 | medium | **Read markers and CTCP replies told the server about your activity.** | fixed: the send gate |
| 17 | medium | **"verify" before the keys existed**: a fast confirm crashed the job. | fixed: a `deriving` state |
| 18 | low | **A long message has no "part 2 of 3".** | partly: a missing part shows the gap note |
| - | suspected | **A casemapping change could lose the session.** | fixed: each lookup folds with today's casemapping (Fable checked it) |
| 19 | medium | **The `[encrypted]` mark looks like text.** In a DM with no session, a plain line that starts with `[encrypted] ` looks real except for its color. | open |
| 20 | medium | **No forward secrecy inside one chat.** The keys stay in memory for the whole chat, so stolen memory decrypts all of it. | open |
| 21 | low | **A stranger's request opens a DM** and blocks plain text to them until `/secure off`. | open, capped at 20 per server |
| 22 | low | **`/msg ben2,cat` shows the line in a `ben2,cat` buffer as if sent**, although the gate blocked it. | open |

What held up in every round: the commitment and the code (one guess in a million),
reflection and replay, the strict parser, small-order keys (Bun's BoringSSL refuses
them), and AES-GCM nonce use.

### The biggest lesson

Three of the four critical or high bugs had the same shape: the user believed the
chat was encrypted, and some path in honk did not know. The cure is the same each
time: put the rule in one place that every path must pass (a send gate, a shown-Line
gate, a state that follows the DM), instead of checking in each path.

The fourth taught something too: our first fix for fake notes (the typed code) was
not enough, and only a live test showed why. A server in the middle that shows each
side the **other** side's code wins: ann reads ben's code aloud, ben types it, and it
matches ben's own code. So fake notes had to become impossible, not just useless.

## Verifying without reading a code

Reading 6 digits aloud works, but people skip it. Can someone else vouch for a
key, so honk needs the code less often? Four ideas were checked on 2026-12-06.

The rule behind all of them: something must link "Ben" to "key B" through a path
the IRC server does not control. Each idea only changes who provides that path.

| Who vouches | What the user does | Leaks | Verdict |
|---|---|---|---|
| Nobody: the 6-digit code | reads 6 digits aloud, every chat | nothing | the base; always there |
| A secure element (Secure Enclave, TPM) | nothing | nothing | does not help: it stops key theft, not key substitution |
| GitHub, through Ben's SSH signing key | nothing, or one YubiKey touch | the GitHub username; GitHub sees the lookup | build it, as an option |
| Google or Microsoft, through OpenID Connect | a browser login per chat or per hour | the email address; the provider sees each chat start | only for organizations |

### A secure element does not replace the code

A secure element keeps a private key inside a chip, where it cannot be copied.
But the server never needs Ben's private key. It hands Alice *its own* public key
and says "this is Ben's":

```
ben's honk:  key B, made inside ben's Secure Enclave, never leaves the chip
server:      sends alice key M1 and says "this is ben's key"
alice:       has 65 bytes of public key. B or M1? Both look the same.
```

Attestation ([Android key attestation](https://developer.android.com/privacy-and-security/security-key-attestation))
proves "this key is in a genuine chip", and the server can buy a genuine phone too.
A chip is still useful later to guard a long-term identity key. But the Secure
Enclave only supports P-256
([Apple](https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave)),
and Bun cannot reach it without a native helper.

### Verify with GitHub: the recommended upgrade

GitHub publishes each user's keys, and the IRC server cannot change them. Signing
keys (for signed commits) are public at
`GET https://api.github.com/users/USER/ssh_signing_keys`
([GitHub docs](https://docs.github.com/en/rest/users/ssh-signing-keys)).
Authentication keys are at `https://github.com/USER.keys`.

```
1. commit / key / open, as today        -> both have the transcript t
2. ben -> alice, inside the encrypted chat:
       "I am github:bencodes", SIG = ssh signature over (t, both names), namespace "honk-e2e"
3. alice's honk fetches bencodes' signing keys from GitHub and checks SIG
4. [e] Encrypted. Verified: ben on IRC is GitHub user bencodes.
```

Rules for it:

- **The SSH key only signs.** The one-time X25519 keys still make the AES keys. If
  the SSH key made them, a key stolen in 2027 would decrypt chats recorded in 2026.
  RSA keys and YubiKey `sk-ssh-ed25519` keys cannot do key exchange anyway, and
  ssh-agent only signs. TLS 1.3 uses the same split
  ([RFC 8446, section 1.2](https://www.rfc-editor.org/rfc/rfc8446#section-1.2)).
- **Sign the transcript and both names**, as SIGMA (Krawczyk, 2003) does, so a
  signature cannot be moved to another chat or another person.
- **Use the namespace** of the SSH signature format (`ssh-keygen -Y sign -n
  honk-e2e`), so a honk signature can never pass as a git commit signature.
- **Prefer signing keys** to authentication keys: one key, one job.
- **Remember the key** after the first success, and warn when it changes:
  `ben's GitHub key changed since 2026-12-06`. This is what catches an attacker who
  takes over Ben's GitHub account and adds a key.
- **Keep the code as the fallback**, for people without GitHub keys and for when
  GitHub is down or changes its API.

What it costs: trust in GitHub and in Ben's GitHub account; GitHub learns who
looks up whom; a signature proves forever that Ben's key took part (no
deniability); the signing key must be where the Core runs, so a Core on a VPS
needs another way. Code: Bun's WebCrypto verifies Ed25519 (checked in Bun 1.4.5)
and RSA, and the SSH signature format is about 100 lines to parse. YubiKey
`sk-` signatures need extra parsing for their FIDO fields.

Prior art:

- [Ghostly PR #91](https://github.com/MiguelMedeiros/ghostly/pull/91): an encrypted
  chat app that verifies GitHub and GitLab accounts by their published keys. Notes
  that `.keys` blocks browser requests (CORS), and that GitHub sees the lookups.
- [Keybase](https://en.wikipedia.org/wiki/Keybase): linked keys to GitHub and
  other accounts with posted proofs; in maintenance mode since Zoom bought it in
  2020. The lesson: never depend on one company without a fallback.
- [Keyoxide](https://docs.keyoxide.org/wiki/keyoxide/): decentralized identity
  proofs that the client checks itself.
- [age](https://manpages.debian.org/trixie/age/age.1.en.html): encrypts files to
  `github.com/USER.keys`. It warns that SSH authentication keys get rotated.
- [sshkey-chat](https://github.com/brushtailmedia/sshkey-chat): chat where the
  SSH key *is* the identity, so a lost key means a new account. honk only verifies
  with the SSH key, so a lost key means a warning, not a lost identity.

### The Verify with GitHub spike

Built on 2026-12-06, on the same branch. The design was settled in a grilling
session first:

| Question | Decision |
|---|---|
| Where does honk learn the peer's GitHub name? | The peer announces it. honk shows it clearly. |
| Which keys count? | Signing keys first, then login keys (`USER.keys`). The note says which one. |
| How does honk sign? | `ssh-keygen -Y sign -n honk-e2e`, with a public key whose private half is in ssh-agent. honk never reads a private key. |
| Where does it sign? | In the Core. A Core on a VPS needs its own key: open item. |
| Is it automatic? | Yes, when both sides set it up. |
| First time a name is seen? | Ask once: "Is that the ben you know? Type /trust". |
| A remembered peer's key changes? | Accept it if the trusted key is still on GitHub. Refuse GitHub if it is gone. |
| Only one side set up? | Both use the code. |
| Who sees the name? | Only the peer: it goes encrypted, after the handshake. |
| What is signed? | The label `"honk-e2e v1 github"`, then t, the role, the signer's name and the peer's name. |
| GitHub cannot be reached? | Use the code. Never use cached keys. |
| The code while /trust waits? | The code always works, and leaves the name untrusted. |

Setup, in the config file (JSON, like the rest of honk's config):

```json
"e2e": { "github": "bencodes", "signingKey": "~/.ssh/id_ed25519.pub" }
```

On the wire it adds encrypted lines of a new kind ("gh") after the handshake:

```
each side    "name github:bencodes"   (or "none" when it has no "e2e" setup)
each side    "sig+ PART" ... "sig PART"   the sshsig, cut to fit IRC lines
```

Each side signs only after it gets the peer's name, because the peer's name is part
of what it signs. Trust is kept in `trusted-github.json` (mode 0600), next to
`secure-dms.json`:

```json
{ "names": { "github:bencodes": { "keys": ["ssh-ed25519 AAAA..."] } },
  "seen":  { "libera ben": "github:bencodes" } }
```

Code: `src/irc/githubVerify.prototype.ts` (signing, the sshsig check, the GitHub
fetch, the trust file) and the "gh" lines in `src/irc/secureDm.prototype.ts`. Tests:
`src/irc/githubVerify.prototype.test.ts`, with real `ssh-keygen` signatures and a
fake GitHub on localhost. The environment variables `HONK_E2E_GITHUB_API` and
`HONK_E2E_GITHUB_WEB` point honk at a fake GitHub.

**The five questions, answered:**

1. **Signing from honk works.** `ssh-keygen -Y sign` takes 6 to 11 ms. Without a
   terminal it cannot ask for a passphrase. If the key is not in ssh-agent, it
   fails in about 0.2 s ("incorrect passphrase"), and honk says: "Is it in ssh-agent
   (ssh-add)? Compare the code instead." It never hangs.
2. **Hardware keys: not tested.** You have no `sk-ssh-ed25519` key, and the check
   code rejects `sk-` keys for now. Open item.
3. **Every common key type verifies with WebCrypto alone**, with signatures made by
   the real `ssh-keygen`: Ed25519, RSA (rsa-sha2-512), and ECDSA P-256, P-384 and
   P-521. No library is needed. The parser is about 120 lines.
4. **Line length: RSA needs several lines.** Size of the sshsig in base64:

   | Key | Base64 characters | "sig" lines (400-byte room) |
   |---|---|---|
   | Ed25519 | 238 | 1 |
   | ECDSA P-256 | 332 | 2 |
   | ECDSA P-521 | 511 | 3 |
   | RSA 3072 | 1140 | 5 |

   Each piece holds up to 244 characters, so honk cuts the signature into "sig+"
   pieces and joins them on the other side.
5. **GitHub limits are fine.** Each side makes 2 requests per chat (the API and
   `USER.keys`). Only the API one counts toward the limit of 60 per hour per IP
   address without a token. A real fetch took 337 ms.

**What the live runs showed** (fakeircd, two honk instances, ann and ben):

- With a fake GitHub: the first chat asked `/trust` on both sides, with the right
  key kind ("signing key, ssh-ed25519" and "login key, ssh-rsa"). After `/trust`,
  the next chat was verified at once: "Encrypted. ben proved to be GitHub user
  ben-gh (login key, ssh-rsa), whom you trusted before. No code needed."
- The wire log of 58 protocol lines has no GitHub name in it.
- GitHub down (503): "GitHub did not answer (GitHub answered 503), so compare the
  code instead."
- Ben replaced his key, and the old one left GitHub: "ben-gh's key changed, and the
  key you trusted is no longer on GitHub. honk does not use GitHub for this chat.
  Compare the code by phone."
- With the real GitHub: both instances used your `id_rsa`, the only key on your
  GitHub account (a login key), from ssh-agent. Both sides verified it. Because
  ann and ben had other GitHub names before, the nick-change warning fired too:
  "Careful: ben was GitHub user ben-gh before, and now proves to be GitHub user
  agustingianni."

**New findings from the spike:**

- **G1. No way to learn a new key after a key change.** When honk refuses GitHub
  because the trusted key left GitHub, the user compares the code, but the new key
  is not remembered. Every later chat refuses GitHub again. Fix idea: after the
  code matches, offer "/trust to remember bencodes' new key".
- **G2. The code note shows first.** "Read this code to ben..." appears, and a
  moment later "Encrypted... No code needed." When both sides have GitHub set up,
  honk could wait a few seconds before it shows the code.
- **G3. Your `id_ed25519` is not on GitHub, and you have no signing keys.** Many
  people have only login keys. So login keys must count, or many people cannot use
  the feature.
- **G4. Anyone who starts a chat learns your GitHub name**, because honk sends it
  to every peer that has the feature. That is the cost of the automatic check.

### What research found about Verify with GitHub

Three research passes on 2026-12-06 covered: GitHub and SSH signatures, the protocol
and trust rules, and the UX. The signing step itself holds up. Signing t, the role
and both names is the ISO pattern, which Krawczyk shows stops identity misbinding
([SIGMA paper, section 4](https://www.cs.bu.edu/~goldbe/teaching/sigma.pdf)). The
sshsig check is correct. The weak points are the trust rules around it.

**Security, most severe first:**

- **R1. A quietly accepted new key lets a GitHub account takeover sit in the
  middle (high).** Mallory steals a session cookie, or an OAuth token with the
  `write:public_key` scope. She adds her key and leaves ben's key listed. Our
  rule accepts her key with a quiet note. Keybase required every new key to be
  signed by an old one ([Keybase docs](https://book.keybase.io/docs/server)), and
  Matrix does the same with cross-signing. Fix: if a trusted key is still listed,
  ask the peer to sign again with it. If it cannot, show a loud warning and use the
  code. The signing-keys API also returns `created_at`, so honk can say "this key
  was added 2 days ago".
- **R2. GitHub names can be reused (high).** After a rename, the old name is free
  at once. After an account is deleted, it is free 90 days later
  ([GitHub docs](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-personal-account-on-github/managing-user-account-settings/changing-your-github-username)).
  GitHub does not ask for proof of the private key when someone adds a public key,
  so Mallory can register "alice" and list Alice's old public key next to his own.
  With R1, that passes. Fix: store the numeric id from `GET /users/NAME`, as
  `github.com:12345`, and warn loudly when the same name has a new id.
- **R3. IRC nicks are not signed (medium).** Eve takes the nick "ben" and passes
  the handshake lines between Alice and Bob. Alice's window "ben" then says "GitHub
  user bob-gh", lines Alice types to "ben" reach Bob, and the "seen" list is
  poisoned. Fix: each side adds the nicks it sees (its own and the peer's) to what
  it signs. Eve's relay then gives two different views, and the check fails.
- **R4. "none" from someone who used GitHub before is a quiet downgrade
  (medium).** A man in the middle sends "none" to both sides, and both get the calm
  "compare the code" note. The code still catches him, but only if people really
  compare it, and studies show most do not
  ([Vaziripour et al. 2017](https://www.usenix.org/conference/soups2017/technical-sessions/presentation/vaziripour):
  14% found the step without help). Fix: remember that a peer used GitHub, and
  treat "none" or a GitHub failure from that peer as a loud warning.
- **R5. The signature is a lasting record of who talked to whom (medium,
  depending on the threat model).** With our message, Alice can prove to anyone
  that GitHub user ben ran a honk chat with GitHub user alice. OTR and Signal
  avoid this. The best cheap fix: use the SSH key once to sign a long-lived honk
  X25519 key ("honk key K belongs to github:ben"), then authenticate each chat with
  an extra Diffie-Hellman using K, as Signal's X3DH does
  ([X3DH section 4.4](https://signal.org/docs/specifications/x3dh/#deniability)).
  This also removes the ssh-agent call, and the YubiKey touch, from every chat.
- **R6. Login keys are risky to sign with (medium).** They often sit in agents
  forwarded with `ssh -A`, so root on that other server can sign as ben while he is
  logged in. GitHub also deletes login keys that have not been used for a year
  ([GitHub docs](https://docs.github.com/en/authentication/troubleshooting-ssh/deleted-or-missing-ssh-keys)),
  which would fire the "key changed" refusal for honest people. Fix: prefer
  signing keys, and say when a login key is used. This conflicts with G3: most
  people only have login keys.
- **R7. Rate limits on a shared IP (medium, high for a hosted honk).** 60 requests
  per hour per IP. A VPS with many users runs out, and everyone falls back to the
  code. Fix: an optional token in the config.

**Small fixes found in the code:**

- The RSA size check counts bytes, so a 2041-bit key passes. Use the real bit length.
- `Promise.all` fails the whole check when only `USER.keys` is down. Use the
  signing-keys answer alone when it is enough.
- The signing-keys request has no `per_page=100`, so a user with more than 30
  signing keys is cut off.
- When a "sig+" line is lost, honk joins the wrong pieces and says "someone may be
  in the middle". It should say "a line was lost, compare the code".
- `HONK_E2E_GITHUB_API` changes where keys come from. A real build must not read it.
- `ssh-keygen -Y sign` needs OpenSSH 8.1 or newer. Check `ssh -V` and say so.
- YubiKey `sk-` keys: the format is documented
  ([PROTOCOL.u2f](https://raw.githubusercontent.com/openssh/openssh-portable/master/PROTOCOL.u2f))
  and WebCrypto can check it. Check the "user present" bit.

**UX, the must-haves:**

- **U1. Trust marks a peer cannot type.** `[encrypted]` and `[e]` are text. Ben
  can type "[e] Encrypted. ben is verified". Put marks in the header, the status
  bar, and a gutter column, never in the message (this is finding 19).
- **U2. A state in words, in the header.** For example `E2E: verified (GitHub
  ben-gh)`, `E2E: NOT verified - /secure`, `plain text`. A lone lock icon is
  misread as "trustworthy", which is why Chrome removed its padlock
  ([Chromium blog, 2023](https://blog.chromium.org/2023/05/an-update-on-lock-icon.html)).
- **U3. Check GitHub first, and show the code only if it is needed** (fixes G2).
  WhatsApp's key transparency works the same way: automatic first, manual as the
  fallback ([Meta, 2023](https://engineering.fb.com/2023/04/13/security/whatsapp-key-transparency/)).
  But keep the code available in `/secure info`, so the other side can still
  compare it.
- **U4. Keep "type the code you hear".** Kainda et al. ranked this first, because
  users cannot skip it
  ([SOUPS 2009](https://cups.cs.cmu.edu/soups/2009/proceedings/a11-kainda.pdf)).
  Their most common error was typing a number the user already had in mind. So
  catch "you typed your own code": `768 559 is YOUR code. Type the code ben reads
  to you.`
- **U5. A matching code after a key change must update trust** (fixes G1): "Code
  matches. Type /trust to remember ben-gh's new key."
- **U6. A warning names one safe action, and the risky action takes effort.**
  "Promote" the safe choice (Felt et al., CHI 2015). For the risky one, make the
  user type the new name: `/trust m4llory`, not a bare `/trust`. Never accept
  /trust while a warning is open: require the code.

**UX, the should-haves:** rare warnings look different from routine notes (a
different mark, bold, several lines), because attention drops after the second
time the same warning is seen (Anderson et al., CHI 2015). Show the profile link
and the date you trusted a name, and point out a name close to one you trust
(`ben-g` and `ben-gh`). Add `/trust list` and `/untrust ben-gh`. After a restart,
show the state again before the user sends anything. Never use color alone.
At startup, check the setup and say exactly what to do: "Your key SHA256:ab12...
is not on GitHub user agust1n. Add it at github.com/settings/keys." Or: "No SSH
key in your agent. Run: ssh-add ~/.ssh/id_ed25519".

### The redesign: a honk key, vouched for once

Built on 2026-12-06 after a second grilling session, to fix R1 to R5 together. It
replaces the per-chat GitHub signature described above.

**Keys.** Each honk install has one long-lived X25519 key, the honk key, in
`identity.key` (mode 0600, in the state folder). `/secure github` signs it once
with your SSH key, as `"honk-e2e v1 vouch" | honk key | github.com | 102623`, using
your numeric GitHub id, not your name (fixes R2). The result goes in `vouch.json`.

**Each chat.** The plan A handshake runs as before. Then:

```
each side   "id K"           its honk key, encrypted with the first chat keys
both        chat keys = HKDF( DH(A,B) | DH(A,K_b) | DH(K_a,B) )      (as in Signal's X3DH)
each side   "confirm MAC"    HMAC over the role and both nicks (fixes R3)
if the peer's honk key is unknown:
            "vouch?"  ->  "vouch+ ..." "vouch ..."   or  "novouch"
```

Nothing in a chat is signed, so a chat leaves no proof of who talked to whom
(fixes R5). Only the vouch is signed, and it says only "this honk key belongs to
GitHub user 102623".

**Two codes.** Plan A showed the same code on both screens, so a user could type
the code from their own screen without comparing anything. Now each screen shows
its own code and the user types the other's. Typing your own gets: "435 758 is
YOUR code: read it to ben. Type the code ben reads to you."

**Trust** is kept in `trusted-keys.json`, keyed by honk key:

| Case | What honk does |
|---|---|
| A honk key you trust | "Encrypted. ben's honk key is one you trusted on 2026-12-06 (GitHub user agustingianni). No code needed." |
| Unknown key, good vouch | "ben's honk is vouched for by GitHub user X (github.com/X, login key). Is that the ben you know? Type /trust X, or compare codes." The code is shown here, and only here (fixes G2) |
| Unknown key, vouched by the GitHub id you trusted before | "ben has a new honk key (a new install?)..." A prompt, never a quiet accept (fixes R1) |
| A nick you know, with an unknown key and no vouch, or a vouch from another id | A loud "Careful:" warning. `/trust` is refused, and only the code works (fixes R4) |
| The codes match | The key is trusted from now on, so the next chat needs no code (fixes G1) |
| Only one side knows the other | The known side is verified at once and told: "ben's honk does not know you yet. If ben asks, read this code to ben: ..." |

Also new: `/trust <name>` needs the name typed out (U6), plus `/trust list` and
`/untrust <name>`. GitHub is asked only about keys that honk does not know (fixes
R7). The small fixes are in: the RSA bit length, `per_page=100`, signing keys
first and `USER.keys` only when needed, the lost-line message, no URL override
in a built honk, the OpenSSH version check, and a hint about ssh-agent.

**Tests.** 11 new tests: first contact by code and then no code, first contact by
GitHub, a new install, the two loud warnings, a vouch signed by an unlisted key,
GitHub down, Eve relaying under the nick "ben" (caught by the confirm line), one
side knowing the other, and `/trust list` and `/untrust`. All 163 tests in the
touched files pass, three runs in a row.

**Live run** (fakeircd, ann and ben, the real GitHub, your `id_rsa` through
ssh-agent):

- `/secure github` made the vouch: "Vouch saved: this honk's key belongs to GitHub
  user agustingianni (102623), signed by SHA256:... (login key). A signing key is
  better: GitHub deletes login keys that go unused for a year."
- The first chat showed the vouch prompt on both sides, with a different code on
  each. Ann used `/trust agustingianni`, and Ben typed Ann's code. Both work.
- Ben restarted honk and started a new chat: "Encrypted. ann's honk key is one you
  trusted on 2026-12-06 (GitHub user agustingianni). No code needed."
- The wire log has no GitHub name and no vouch in clear.
- A bug that the tests missed: at first start, the state folder does not exist yet,
  so saving `identity.key` failed. It is fixed: honk now creates the folder.

**New findings:**

- **H1. A restart still confuses the other side**, as people found with OTR. Ben
  restarted, and his honk said "ann sent an encrypted line from another chat". The
  sender is never told that its lines were lost. Fix idea: answer a line from an
  unknown chat with "I do not have that chat", so the sender can say "ben's honk
  lost the chat; your last 3 lines were not read". Since a new chat between trusted
  keys needs no code now, honk could also start the new chat by itself.
  **Fixed** (see "Restarts, fixed" below).
- **H2. A man in the middle who only swaps the one-time keys stops the chat before
  any code appears.** The honk-key lines cannot be decrypted, so both sides wait in
  "Checking who ben is..." and see "could not be read". That is safe, but honk
  should time out and say plainly that someone may be in the middle.
- **H3. The honk key is a file.** Anyone who can read it can pass as you to people
  who trust it. The Keychain is still an open item.

### Restarts, fixed

The problem (H1, and the friend's complaint about OTR): when one honk restarts, its
chat keys are gone, but the other honk still has the chat. Before this fix the
restarted honk dropped the other side's lines without a word.

Now a line honk cannot read gets one answer per chat:

```
ann -> ben   +honk-e2e 1 m      cKByWsLf6Vm7 <counter 2 | ciphertext>
ben -> ann   +honk-e2e 1 nochat cKByWsLf6Vm7 AAAAAAAAAAI      (counter 2)
```

It means "I cannot read chat cKByWsLf6Vm7 from line 2 on". ann's honk then starts
a new chat by itself and keeps the lines from that counter on. ben's honk accepts
the new chat without /secure, because the old chat was on its list of encrypted
DMs, and only for 2 minutes. Both honk keys are trusted, so no code is needed, and
ann's honk sends the lost lines again. What ann saw in the live run:

```
ben's honk lost the encrypted chat (did ben restart honk?). Starting a new one.
  1 line ben could not read will be sent again once it is encrypted.
Encrypted. ben's honk key is one you trusted on 2026-12-06 (GitHub user
  agustingianni). No code needed.
Sent 1 line again that ben's honk lost.
```

When the restarted side speaks first, its /secure sends "nochat" with the counter
all ones ("I am starting a new chat myself") before its commit. The other side ends
the old chat and accepts the new commit by itself.

Limits:

- "nochat" is not authenticated: nothing in a restarted honk can sign it. A
  forged one can only end a chat and start a new one, which still needs trusted
  keys or a code. The server can already stop a chat by dropping lines.
- A chat restarts itself at most once in 30 seconds, so two honks cannot loop.
- honk keeps the last 50 lines of a chat in memory to send again.
- An auto-accepted chat sends your GitHub vouch to whoever holds the nick. Only
  nicks you had an encrypted chat with get that, and only for 2 minutes.

Tests: 4 new ones in `secureDm.prototype.test.ts`. Both flows were also driven live
with two honks over fakeircd.

**Two honks on one account.** A bouncer such as soju sends each line to every
client of an account. With honk on a laptop and on a VPS, only one of them has the
chat. The first version of this fix let the other honk answer "nochat", which
ended the working chat. Now honk sends "nochat" only for a chat it had itself
before its restart (a restored chat with the same sid). The other honk shows "It
may be another honk of yours on this account" and sends nothing. A test with two
bob honks behind one relay failed before this change and passes after it.

Bouncer playback is already safe: honk passes an encrypted line to this code only
when it is fresh. A line from a `chathistory` batch counts as replayed, and a line
whose server time is more than 60 s old does not count either.

### Decisions (grill of 2026-12-06)

A grill of 26 questions settled the design for keys on devices. It is written up
as [ADR 0010](../adr/0010-encrypted-dms-keys-on-devices.md) (proposed). In short:

- The Core operator must not be able to read encrypted DMs. Keys live only on
  installed devices (the TUI, later phone apps), never in a Core, and never in the
  web UI.
- Each device has its own keys, at most 3 per person for now, listed in a signed device
  list with a version number that expires after 6 months unless a device renews
  it. Any linked device may link a new one; removing one needs another device.
- Trust is per person: one code or GitHub vouch covers the whole device list.
- The Core is only a mailbox, a cache of signed device lists, and a router for
  your own devices. Encrypted DMs work between any two honks over IRC.
- Chat keys are saved on the device with a hash ratchet, and renewed every 7 days.
  Decrypted DMs stay in the device's own Log.
- No offline start, no history on new devices, no recovery code, no master key,
  in the first version.
- After the crypto news of late 2026 (below): the handshake is hybrid, X25519
  plus ML-KEM-768, from version 1. Authentication stays classical (Ed25519 device
  lists) and moves to post-quantum later in one step. A compared code does not
  depend on the curves; `"requireCode": true` turns off every path with no code.
  Vouches refuse ECDSA P-256 keys.
- After the flood-limit research: each message is encrypted once and its key
  wrapped per device (1 or 2 lines for any number of devices), handshake parts are
  numbered and can be asked for again, lines a bouncer plays back are decrypted,
  rekeying is every 30 days, and only plain PRIVMSG lines are used.

The sections below are the research that led there. Where they differ from the
ADR, the ADR wins.

### Crypto news of late 2026 (checked 2026-12-06)

Checked against primary sources where they could be read:

- **NIST IR 8547 is final (2026-10-27).** Its Table 2 lists ECDSA, EdDSA and RSA
  signatures, and its Table 4 elliptic-curve and finite-field Diffie-Hellman and
  RSA key establishment, all as "Deprecated after 2030, Disallowed after 2035".
  The reason is quantum computers. "Deprecated" means still allowed, with risk
  the owner accepts. Hybrid schemes are allowed and expected to be temporary.
  [CSRC page](https://csrc.nist.gov/pubs/ir/8547/final),
  [news release](https://www.nist.gov/news-events/news/2026/10/nist-report-provides-guidelines-transition-post-quantum-cryptography).
- **Joint statement of ONCD, NSA and CISA, 2026-12-02**
  ([PDF](https://www.whitehouse.gov/wp-content/uploads/2026/12/Encryption-Statement.pdf)):
  frontier "Super Intelligence" models "have demonstrated the capability to solve
  some of the most complex and previously unsolved problems in the field of
  mathematics", and "American SI companies have disclosed discoveries that impact
  the security of some cryptography currently in use". It names no algorithm, and
  says the advances "do not present an immediate and widespread threat".
- **Chrome stops trusting ECDSA P-256 certificate authorities on 2027-03-15**
  ([Chrome security blog, 2026-12-03](https://blog.google/security/keeping-https-connections-safe-in-chrome/)),
  and recommends hybrid X25519MLKEM768 for websites. Distrusting P-256 this early
  suggests a worry about P-256 itself; Google's stated reason was not checked.
- **US federal deadlines**
  ([Executive Order 14412](https://www.whitehouse.gov/presidential-actions/2026/06/securing-the-nation-against-advanced-cryptographic-attacks/),
  [OMB M-26-15](https://www.whitehouse.gov/wp-content/uploads/2026/06/M-26-15-Execution-of-the-Migration-to-Post-Quantum-Cryptography.pdf)):
  the most sensitive federal systems move to post-quantum key establishment by
  2030-12-31 and to post-quantum signatures by 2031-12-31.
- **OpenSSH 10.6 (2026-10-06)** turned on the hybrid signature `ssh-mldsa44-ed25519`
  ([release notes](https://www.openssh.org/releasenotes.html)). It deprecated no
  `ssh-ed25519` or RSA keys. Its hybrid key exchange `mlkem768x25519-sha256` has
  been the default since 10.0.
- **GitHub**: nothing found about post-quantum SSH keys in the changelog entries
  read.
- **Only in blogs**: that NSA put X25519 on a "replace" list, and that "256-bit
  curves are likely broken". The statements above name no algorithm.
  [Symbolic Software](https://symbolic.software/blog/2026-12-02-post-quantum-transition/)
  says there is "no public evidence that anyone can practically break P-256,
  X25519 or Ed25519 today".
- **Bun 1.4.5** (tested): ML-KEM-768 and 1024, and ML-DSA-44, 65 and 87, all in
  WebCrypto. SLH-DSA is not there.

What changed in ADR 0010 because of it: the hybrid handshake now, `requireCode`,
no ECDSA P-256 vouch keys, and a device cap of 3. X25519 and Ed25519 stay: no
source says they are broken, and a hybrid stays safe if either half holds.

### Flood limits and GitHub SSH (checked 2026-12-06)

**Flood limits.** Read from the server code, not measured on live networks:

| | Lines at once, then | Too fast | Per receiver | Client tags | multiline |
|---|---|---|---|---|---|
| Libera (Solanum) | 5, then 2 per second | "Excess Flood" past 20 waiting lines | 10 recent messages to one nick, from anyone; then dropped, the sender gets a notice | Stripped, except `+typing`, `+reply`, `+channel-context` | No |
| OFTC (oftc-hybrid) | 5, then 2 per second | "Excess Flood" past about 2.5 KB waiting | Same idea, same server only | None | No |
| soju (bouncer) | 10, then 1 every 2 seconds | Waits, never drops | - | Passed on; `TAGMSG` not stored in history | No |
| Ergo | 5, then 2 per second | Slowed, never disconnected | - | Passed on | Yes |

Libera's FAQ says "one message to be sent every two seconds" is typical; Libera
and OFTC do not publish their real settings. About 380 bytes of PRIVMSG text per
line is safe on Libera. honk's send queue already sends 5 lines at once, then 1
per second (`src/irc/protocol/sendQueue.ts`).

What it changed in ADR 0010: a message is encrypted once with its key wrapped per
device (1 or 2 lines for any number of devices), handshake parts are numbered and
can be asked for again, played-back lines are decrypted, rekeying is every 30
days, and there is no `TAGMSG` path. Sources:
[Solanum](https://github.com/solanum-ircd/solanum) (`ircd/packet.c`,
`doc/reference.conf`, `modules/core/m_message.c`),
[oftc-hybrid](https://github.com/oftc/oftc-hybrid),
[soju](https://codeberg.org/emersion/soju) (`server.go`, `conn.go`),
[Ergo](https://github.com/ergochat/ergo) (`default.yaml`),
[Libera FAQ](https://libera.chat/guides/faq),
[message-tags](https://ircv3.net/specs/extensions/message-tags),
[multiline](https://ircv3.net/specs/extensions/multiline).

**GitHub's "Security improvements for SSH" (2026-09-22)**
([changelog](https://blog.github.com/changelog/2026-09-22-security-improvements-for-ssh/)):

- New RSA keys uploaded after 2026-10-14 must be at least 3072 bits. Older keys
  keep working. The prototype's live vouch key is 2048 bits, so honk keeps 2048
  as its minimum.
- The `ssh-rsa` (SHA-1) signature type goes away on 2027-01-13. The vouch check
  never accepted SHA-1.
- github.com added `mlkem768x25519-sha256` for Git over SSH. No post-quantum user
  key types yet.
- "All Ed25519 and ECDSA keys we support ... will continue to work for the
  indefinite future." honk refusing P-256 vouch keys is stricter than GitHub.
- The key listings honk reads did not change. The docs now show API version
  `2026-03-10`; the prototype sends `2022-11-28`, to update before shipping.

### The hybrid handshake and the short code (checked 2026-12-06)

The question: does adding ML-KEM to the handshake keep the commitment and the
6-digit code sound? Yes, with one rule. This is our own analysis plus a test of
Bun 1.4.5, not a formal proof.

**The order of the lines.** An ML-KEM ciphertext can only be made after the other
side's ML-KEM key is known, so it always comes last:

```
alice -> bob    commit  SHA-256(label | A | ek)     A = X25519 key, ek = ML-KEM key
bob   -> alice  key     B
alice -> bob    open    A, ek                        bob checks them against the commit
bob   -> alice  ct      ML-KEM ciphertext to ek      sent with bob's confirm line
```

There is no extra round trip: bob makes `ct`, derives the keys, and sends `ct`
with his confirm line.

**The rule: the code must not cover the ciphertext.** The commitment works because
every value the code covers is fixed before the other side's value is seen: `A` and
`ek` before `B`, and `B` before `A` is opened. `ct` is chosen after all of them. If
the code covered `ct`, a man in the middle could try new ciphertexts until his two
codes match:

```
alice <-> mallory: code from (A, ek, B', ct')   mallory picks ct' last
mallory <-> bob:   code from (A', ek', B, ct)
mallory makes ct' again and again until code 1 == code 2
```

Measured on this Mac: one encapsulation plus a hash takes 25.7 microseconds, so a
million tries (one 6-digit code) take about 26 seconds on one core, and about one
second on 32 cores. Each person checks the other's code on their own, so matching
only bob's code already fools alice. That is fast enough to do live.

So:

- the code comes from `sid`, `A`, `ek` and `B` only;
- the chat keys come from both secrets and everything else: `HKDF(ss_x25519 |
  ss_mlkem | honk-key DHs, info = label | t | ct)`, as X-Wing also hashes the
  ciphertext and the public keys;
- the confirm line uses a key from that same HKDF, so both sides must agree on
  `ct`.

**What a swapped ciphertext does then.** Mallory can replace `ct` with one of his
own. Alice and bob then have different keys, the confirm line fails, and the chat
does not start. That is the same as dropping lines, which he can always do. ML-KEM
does not report a bad ciphertext (it returns a different key, by design; checked in
Bun), so the confirm line is the only place this shows up. Its failure note must
say so: "The handshake failed. Someone may be changing the lines. Try again."

Only an attacker who can break X25519 live gains anything: he could then talk to
alice as bob. That is the "authentication stays classical" decision, not a new
hole.

**Bun's ML-KEM input checks.** FIPS 203 section 7.2 asks for a check of the
encapsulation key before use. Bun 1.4.5 does it: a key with a 12-bit value of 4095
(above q = 3329) and a key of the wrong length are both refused with "Invalid
keyData". Sizes: `ek` 1184 bytes, `ct` 1088 bytes, shared secret 32 bytes.

Still open: a machine-checked model (ProVerif or Tamarin) of the whole handshake
before it ships, and a read of Bun's ML-KEM code (item 4 of the research list).

### Bun's post-quantum code, export rules, builds and key storage (checked 2026-12-06)

Four background checks. Each fact below has its source in the agent notes; the
main ones are linked here.

**Bun's ML-KEM and ML-DSA.** Bun 1.4.5 wraps BoringSSL; it has no math of its own.

- The glue is in `src/jsc/bindings/webcrypto/CryptoAlgorithmMLKEM.cpp` and
  `CryptoAlgorithmMLDSA.cpp` (Bun PR #34838, merged 2026-07-24, first shipped in
  Bun 1.4.0). It calls `EVP_PKEY_encapsulate` and `EVP_PKEY_decapsulate`.
- The math is BoringSSL's own C++ (`crypto/fipsmodule/mlkem/mlkem.cc.inc`) in Bun's
  fork, pinned at `fe703e9f`. `process.versions.boringssl` prints that commit.
  The fork does not change the ML-KEM code.
- It follows constant-time rules (Barrett reduction, `CRYPTO_memcmp`, constant-time
  select for implicit rejection), and Chrome uses the same code for post-quantum TLS.
  It is not formally verified and has no public audit. The verified ones are
  libcrux, mlkem-native (used by AWS-LC) and libjade.
- No CVE, and no security bug in Bun's issues.
- Run against the installed Bun: 1,256 NIST ACVP and Wycheproof vectors, all as
  expected. That includes ML-KEM-768 decapsulation with implicit rejection
  (201/201) and refusal of bad encapsulation keys (265/265).
- A private ML-KEM key imports only as its 64-byte seed. So the FIPS 203 hash check
  on an expanded key never comes up. Store the seed if a key must be kept; ours are
  memory only.
- ML-DSA signing is randomized (hedged), with no deterministic option.
- Bun's fork merges BoringSSL every 2 to 3 months; Bun releases about monthly.

Verdict: good enough for the hybrid. A bug in ML-KEM alone would not break a chat,
because X25519 still holds. Keep Bun current.

**Export rules** (research, not legal advice).

- US: published source that uses standard algorithms is outside the EAR (15 CFR
  742.15(b)). Since 2021-03-29 the email to BIS and NSA is needed only for
  "non-standard cryptography", which 772.1 defines as not standardized and not
  published. ML-KEM is FIPS 203, the rest are IETF or NIST standards, and our
  protocol is published in this repo. The GitHub binaries, built from that public
  source, are also outside the EAR (Note to 734.3(b)(2) and (b)(3)). No
  self-classification report. No rule on encryption changed in 2025 or 2026.
- An optional one-time email with the repo URL to crypt@bis.doc.gov and
  enc@nsa.gov costs nothing.
- EU: Annex I as replaced by Regulation (EU) 2025/2003 releases public-domain
  software, Category 5 Part 2 included.
- App Store: an upload is an export from the US. An app with its own crypto (not
  only Apple's) needs a French declaration to ANSSI, filed a month ahead, for a
  listing in France. With CryptoKit alone, nothing is uploaded. Signal and Element
  answer "no" to `ITSAppUsesNonExemptEncryption`; Apple's table says otherwise.
- Google Play has no form.
- honk.cloud adds no export filing, but it adds sanctions rules (OFAC) and local
  laws, such as Russia's rule that a messaging operator must help the FSB
  decrypt. Leave China, Russia, Belarus, Israel and Morocco out of store listings
  until someone checks them.

**Reproducible builds.** They already work.

- An agent rebuilt v0.3.0 from the tag with Bun 1.4.5 in a linux/amd64 container,
  and all six `.gz` files matched the published `SHA256SUMS`:

  ```
  docker run --rm --platform linux/amd64 -v $SRC:/src -w /src \
    -e HONK_RELEASE_TAG=v0.3.0 oven/bun:1.4.5 \
    sh -c 'bun run release && cd dist && sha256sum honk-*.gz'
  ```

- On another host, one byte differs: Bun's `CROSS_COMPILED_BYTECODE` flag (bit 10
  of the trailer flags) is clear for the build host's own target. On macOS the
  ad-hoc signature covers that byte, so 32 more bytes differ. Apple's gzip also
  differs from GNU gzip. Compare unpacked binaries with that bit set and the
  signature stripped.
- Bun does not promise deterministic `--compile` output; this is observed for
  1.4.5. A Developer ID signature later would need Go's rule: the files match
  after the signature is stripped.

**Where devices keep the keys.**

| Device | Honk key (X25519) and signing key (Ed25519) |
|---|---|
| iOS | Keychain generic password, `AfterFirstUnlockThisDeviceOnly`, not synchronizable. The Secure Enclave holds P-256 and, since iOS 26, ML-KEM and ML-DSA, but not Curve25519. |
| Android | A file in `getNoBackupFilesDir()`, encrypted with a Keystore AES-GCM key (StrongBox when there is one). Android 13+ Keystore can hold X25519 and Ed25519 (`FEATURE_HARDWARE_KEYSTORE >= 200`), StrongBox cannot. Signal and Element X wrap the same way. |
| macOS TUI | The login keychain through `Bun.secrets`, which prompts after every update unless releases carry a Developer ID signature. Never shell out to `/usr/bin/security`: its access list then lets any program read the item. File fallback. |
| Linux TUI | Secret Service when a session bus and an unlocked keyring exist (desktops); the 0600 file otherwise (SSH, servers). An optional passphrase, off by default. |

CryptoKit on iOS 26 also has ML-KEM and X-Wing. Android has no public ML-KEM yet,
so the phone app brings BoringSSL; the per-chat ML-KEM keys are memory only, so
that costs little.

### Where the keys live after the split (ADR 0008)

ADR 0008 splits honk into a Core that stays connected and Clients (the TUI, the
web UI, later phone apps) that attach to it. The answer depends on who runs the
Core:

| Core | Who can read your encrypted DMs if the keys are in the Core | Where the keys belong |
|---|---|---|
| Your own (your laptop, your VPS) | Only you | The Core |
| Run by someone else (honk.cloud, many users) | The operator | Your installed Clients |

**A Core you run yourself.** The prototype already works this way: it runs in the
manager, which becomes the Core. One honk key per Core, not one per Client:

- The Core is the end of the IRC connection. A line arrives while no Client is
  attached, and only the Core can answer a handshake or a "vouch?" then.
- Your desk and your phone see the same chat. With keys in each Client, every
  Client would be one more "honk of yours", the same problem as two honks on one
  bouncer.
- Other effects: the Keychain (H3) only helps a Core on a Mac. The Core keeps
  decrypted Lines only in memory (not in the Log), so a Client that attaches later
  sees the last 500 Lines of the chat, and nothing from before a Core restart.

**A Core someone else runs.** Then keys in the Core would let the operator read
every user's encrypted DMs, which is exactly who end-to-end encryption should
protect you from. The keys move to the Clients, as in Signal: the Client does all
the crypto, and the Core only stores and forwards ciphertext and public keys (see
"The Core as a directory and a mailbox" below). Costs:

- The Core cannot search encrypted DMs or put their text in notifications.
  Search runs in the Client. A notification says "Encrypted message from ann"
  unless the phone app decrypts it itself.
- More IRC lines: one copy of each line per device of the receiver.
- The web UI cannot hold keys (see "Who could steal the keys" below).
- It moves almost all of the prototype's e2e code from the manager to the Client.

Until that exists, a shared Core should either turn encrypted DMs off, or say:
"This honk runs on a server that someone else operates. They can read encrypted
DMs."

**Does the protocol fit keys on the Client?** Mostly yes. No crypto is thrown away:

- The line format (AES-256-GCM, one key per direction, the counter nonce, `m` and
  `end`) works the same in a Client.
- The honk key math is already shaped like Signal's X3DH, which was built for
  keys on devices with a server in the middle.
- The two codes, the commitment, the confirm line and the GitHub vouch all work
  wherever both ends run. Each device runs `/secure github` once.

Three things change:

1. **Chat keys are saved on the device**, encrypted. A Client is closed and opened
   all the time; it must go on with a chat when it comes back. Keys on disk weaken
   forward secrecy, so the symmetric ratchet (`k_next = HKDF(k, "next")` after each
   line, then forget the old key) stops being optional.
2. **The wire needs a device id.** One nick can have several ends, so the sender
   runs one chat per device and sends each line once per device:

   ```
   today:   +honk-e2e 1 m <sid> <data>
   then:    +honk-e2e 2 m <device> <sid> <data>     (one line per device of bob)
   ```

   The sender also needs bob's device list, and a reason to trust it: device
   linking.
3. **The handshake waits for a Client.** Commit, key, open needs both ends online.
   A request to bob waits in bob's Core until a Client of bob's attaches. If a chat
   must start while bob is offline, the answer is prekeys: bob's Client leaves
   signed one-time keys on the Core, as in X3DH. That cannot use the short code
   with a commitment, so first contact then needs the vouch or a code compared
   later.

Also, `trusted-keys.json` lives on each device, so your devices must share it.
Otherwise your laptop trusts ann and your phone asks for a code again. The Core
can store it encrypted under a key only your devices have, as Matrix does with its
key backup.

**Device linking**, in short: how one person's several devices all count as "the
same you", so friends trust you once, not each device. Without it, a message from
your new phone looks to ann exactly like someone using your nick ("this is a honk
key you do not know"). Two known designs:

- Signal: a new device shows a QR code, the main phone scans it and sends the new
  device a copy of the identity key over an encrypted channel. Friends see no
  change.
- Matrix cross-signing: each device keeps its own key, and a master key signs
  every device key you approve. Friends trust the master key once.

For honk, a device signs the new device's key, and a friend's honk that trusts the
first device accepts the second. The GitHub vouch is already a light form of this:
two honk keys vouched for by the same GitHub account show as "new honk key, same
GitHub user", and `/trust bob` takes one step instead of a code.

### Lessons from Tailscale (checked 2026-12-06)

If one Core serves many people, the person who runs it must not be able to read
their DMs. Then the keys belong in the Clients, and the Core only passes
ciphertext and public keys along. Tailscale has the same shape: a central
coordination server that many people use, and that should not be able to read or
join their traffic. Checked against Tailscale's own pages:
[how it works](https://tailscale.com/blog/how-tailscale-works),
[Tailnet Lock](https://tailscale.com/kb/1226/tailnet-lock),
[the Tailnet Lock whitepaper](https://tailscale.com/kb/1230/tailnet-lock-whitepaper),
[key expiry](https://tailscale.com/kb/1028/key-expiry),
[DERP](https://tailscale.com/kb/1232/derp-servers),
[key management](https://tailscale.com/blog/tailscale-key-management).

| Tailscale | What it means for honk |
|---|---|
| "The private key never, ever leaves its node." The coordination server hands out public keys, addresses and policy. | The shared Core hands out bob's device keys. Only bob's Clients hold the private keys. |
| DERP relays "blindly" forward traffic that is already encrypted. One exception: DERP also relays discovery packets that are not WireGuard-encrypted. | The IRC server and the Core are relays of ciphertext. Like DERP's discovery packets, honk's handshake lines are visible: who talks to whom, and when. |
| Tailnet Lock: "Node keys that fail signature verification are not accepted." A new node is locked out until a trusted Tailnet Lock key signs its node key. Without it, a malicious Tailscale could "stealthily insert new nodes". | The most useful lesson. Every entry in bob's device list must be signed by a device of bob's that ann already trusts. The Core cannot add a device of its own. |
| Separate keys: a machine key, a node key (X25519, renewed when you log in again), and a Tailnet Lock key (Ed25519, verified with the ZIP215 rules). | The honk key is X25519 and cannot sign. Device linking needs a separate Ed25519 signing key per device that signs device lists only, never messages, so chats stay deniable. Verify with strict rules (compare finding A1). |
| The lock's state is a hash chain of signed updates (AUMs, Authority Update Messages). Each node checks it. The chain can fork, and recovery can rewrite it to remove an attacker's updates. Updates are encoded with deterministic CBOR, so the signed bytes have one spelling. | bob's device list as a chain of signed changes ("add phone", "remove old laptop"). Use one exact byte encoding for anything signed, as the transcripts already do. |
| Node keys expire: 180 days by default for new tailnets, 1 to 180 days by setting, and expiry can be turned off per device. | Device signatures and GitHub vouches could expire, for example after 6 months. Revocation must reach every friend; expiry is the backstop when it does not. |
| Revoking a Tailnet Lock key needs several signing nodes to co-sign. Nodes signed by a revoked key must be signed again. | Removing a stolen device should need a second device of yours, so a thief with one device cannot remove the others. |
| Tailnet Lock needs at least two signing nodes, allows at most 20, and asks you to rotate lock keys at most once a year. Android cannot be a signing node. | Ask for two devices before linking is on; one lost laptop must not lock you out. Limit the device list size. |
| Disablement secrets: they stop a compromised server from turning Tailnet Lock off. Store them in a password manager or print them. "If you lose your disablement secrets ... the tailnet cannot be recovered." | honk needs an explicit answer for "I lost every device". Today it is: a new install, a new GitHub vouch, and friends see "new honk key, same GitHub user" with a careful prompt. A printed recovery code is the Tailscale-style option. |
| Pre-signed auth keys (`tailscale lock sign $AUTH_KEY`) let a headless server join "so that you don't need to add the node and then sign its node key." | A one-time link code made on your laptop lets a VPS or a headless Client join without a screen: `/secure link-code` on the laptop, `honk --link <code>` on the server. |
| Login is outsourced: "we always outsource authentication to an OAuth2, OIDC (OpenID Connect), or SAML provider". Tailnet Lock exists because trusting that provider and Tailscale was not enough. | honk already has both halves: the GitHub vouch (the provider) and `trusted-keys.json` (your own record). |
| Turning Tailnet Lock on is trust on first use: the admin picks the first trusted keys, and the docs say to check `tailscale lock status` on each node. | First contact in honk is the same: the code, or the GitHub vouch, decides the first key. |

What Tailnet Lock does not do: it does not stop the server from refusing service,
and a compromised device exposes its own key. Both hold for honk too.

Corrections to what I said before checking: disablement secrets exist to stop a
compromised server from turning the lock off, not mainly for "all signing devices
lost" (losing them can make the tailnet unrecoverable). The pages read name Google
and Microsoft accounts as identity providers, not GitHub. The machine key is
described only in a 2021 post, and node keys are renewed when you log in again,
not on a timer.

What to take first: the signed device list and expiry. Together they make "keys
in the Client, a shared Core" safe against the operator, without a revocation
system that must reach every friend.

### The Core as a directory and a mailbox

With keys on the Clients, a shared Core takes on some jobs of Tailscale's
coordination server, for encrypted DMs only:

- **A directory.** It keeps each user's public keys: device keys, the signed
  device list, and prekeys if they are ever added. It hands them out on request.
- **A mailbox.** It holds encrypted lines and handshake requests while none of
  your Clients is attached.
- **A router.** It passes each encrypted line to the Client of the device it is
  for.

For everything else it stays the Core of ADR 0008: IRC connections, the Log,
channels, unread counts, read markers. Channels are plain text on IRC, so the
operator can read them anyway.

Two differences from Tailscale's coordination server:

1. **It is never a source of trust.** Tailscale's server is trusted unless Tailnet
   Lock is on. For honk the "lock" is on from day one: every key the Core hands out
   carries a signature that the receiver checks itself.

   ```
   ann's honk asks: "devices of bob?"
   the Core answers: [laptop key, phone key, each signed by a device of bob's ann already trusts]
   ann's honk checks the signatures. A key the Core added has no valid signature -> refused.
   ```

   The worst a dishonest Core can do is refuse service.
2. **The other side may not be on your Core.** ann may use another Core, a plain
   local honk, or a different network. So bob's device list travels over IRC as
   signed lines. The Core may cache them and answer for bob while bob is offline,
   but it is not the only place they live: a mailbox with a cache, not an
   authority.

### IRC or a direct link? (decided 2026-12-07)

With a Core running, encrypted lines could skip IRC and go from Core to Core. The
answer: IRC stays the way lines travel between people, with one shortcut inside a
Core, and a direct link stays an idea for later.

What a direct link would fix:

- no flood limits, so a handshake of about 12 lines with ML-KEM costs nothing;
- no dropped lines, so numbered parts and `again` would not be needed;
- the IRC network would no longer see who writes to whom, when, and how much.

What it would cost:

- **Your IP address.** IRC hides it behind the server and cloaks; a direct link
  shows your Core's address to each peer. DCC did the same thing (set up over IRC,
  then a direct TCP link) and fell out of use for this reason and for NAT. ADR 0007
  puts such a feature off by default.
- **Reachability.** A VPS or honk.cloud can take connections; a laptop behind home
  NAT cannot, and phones would need a relay such as Tailscale's DERP, which puts a
  server back in the middle.
- **A new open port.** Anyone could push to your mailbox, so it needs tokens, rate
  limits and TLS. Today the IRC server does that work.
- **Federation.** A protocol between Cores of different owners, with versions,
  retries and storage while the other side is down. That is close to Matrix, and
  much larger than encrypted DMs.
- **It proves nothing about who is on the other end.** The code, a trusted honk
  key or the vouch is still needed; a direct link only changes how bytes travel.

**The shortcut inside one Core.** When ann and ben are both users of one Core and
on one network, the Core puts ann's encrypted line straight into ben's mailbox:

```
ann's device -> e2e-send to ben on libera
Core: is "ben" on libera the nick of one of my own connections right now?
  yes -> into ben's device mailboxes, no PRIVMSG
  no  -> PRIVMSG ben over libera, as before
```

The test is the nick a connection of this Core holds at that moment, which is the
same person IRC would deliver to. No account matching is needed. The lines stay
end-to-end encrypted; the Core reads nothing it did not see before, because it
sent those PRIVMSGs anyway. What changes: the IRC network no longer sees these
DMs, and there are no flood limits or dropped lines between users of honk.cloud.
Devices are not told which way a line went.

**Later, maybe: a direct link between Cores.** The `e2e-in` and `e2e-send`
messages carry opaque lines, so a direct link can be added without changing the
encryption: both Cores offer it over IRC, connect, and fall back to IRC when the
link fails. It would be off by default, with one config key, as ADR 0007 asks.

### Joining devices

A device joins in two steps, and the Core must not be able to do the second one:

1. **Join the Core**: "this device may use my account". ADR 0009's pairing code. It
   gives a session.
2. **Join your device list**: "this device is me, for encryption". A device you
   already trust signs the new device's key. The code for this step travels
   outside the Core: a QR code that a camera reads, or digits you type. If it went
   through the Core, a dishonest Core could swap in its own key.

**The first device** makes its keys and a device list signed by itself. The GitHub
vouch works as today. honk suggests a second device right away, as Tailnet Lock
asks for two signing devices:

```
$ honk
Encryption: this is your first device. honk made its keys.
  Device: "goose-mbp" (key 7Q2F 9XKD ...)
  Tip: link a second device (/devices link), so a lost laptop never locks you out.
```

**TUI, a new laptop when your phone is already linked.** The TUI shows a QR code in
the terminal. It holds the new device's public key, its name and a one-time
secret. The phone's camera reads it, so the Core never sees it:

```
new laptop$ honk --core https://irc.example.com
Step 1: type the pairing code from a device you already use: 4821-7730
Step 2: scan this with a linked device (honk app -> Devices -> Link):

   ##########  ##  ######
   ##      ##    ####  ##      (QR: device key + name + one-time secret)
   ##########  ##  ######

   Or type on that device: /devices link K7MV-3QPA-XW9D
```

The phone asks "Link "work-laptop" to your account? It will read your encrypted
DMs from now on." On yes, it signs the laptop's key and adds it to the device
list. The laptop then gets your trust list from the Core, encrypted so only your
devices can open it.

**TUI on a server with no camera (a VPS).** A one-time link code, like Tailscale's
pre-signed auth keys:

```
laptop: /devices link-code
  honk-link-7Q2F-9XKD-M3RA (works once, for 10 minutes)

vps$ honk --core https://irc.example.com --link honk-link-7Q2F-9XKD-M3RA
Linked as "vps". Signed by "goose-mbp".
```

**iOS.**

- Join: scan the QR code on the TUI or another phone, or open a `honk://pair#...`
  link.
- Keys: Ed25519 and X25519 in the Keychain, "this device only", so they never sync
  to iCloud. The Secure Enclave only does P-256, so it cannot hold these keys; at
  most it protects a key that encrypts them.
- Notifications: Apple's push service only wakes the app, with the line still
  encrypted. A Notification Service Extension decrypts it on the phone and shows
  "ann: are you back?". Without it: "Encrypted message from ann". Signal shows
  previews the same way.

**Android.**

- Join: the same QR scan or link code.
- Keys: the Android Keystore. Newer Android versions hold Curve25519 keys there;
  on older ones, a Keystore AES key encrypts a key honk stores itself. Not checked
  which version added it.
- Notifications: an FCM data message, decrypted by the app before it shows
  anything.
- A choice: Tailscale does not let Android sign new devices. honk could allow it,
  or ask for a desktop to sign.

**What friends see.** ann's honk gets bob's new device list over IRC, signed by a
device of bob's she already trusts. It accepts the new device without a code and
shows one quiet line:

```
bob linked a new device: "bob's iPhone" (signed by bob's laptop).
```

A device no trusted device signed is refused, with a warning.

**Removing a device.** `/devices remove iphone` from another device. As in
Tailscale, removing should need a second device, so a thief with one device
cannot remove the others. If every device is lost: a new install, a new GitHub
vouch, and friends see "new honk key, same GitHub user" with a careful prompt. A
printed recovery code would be the Tailscale-style extra.

### honk.cloud: the first steps

Say honk is offered as a service at honk.cloud. ADR 0009's pairing assumes a
terminal on the Core, and a honk.cloud user never has one. So the first step is an
account login of its own.

1. **Sign up with a passkey**, no password:

   ```
   honk.cloud
     Create your honk
     Name: goose
     [ Continue with a passkey ]      (Face ID, Touch ID, a YubiKey, or Windows Hello)
     [ Continue with GitHub ]         (optional)
   ```

   A passkey cannot be phished or reused, and there is no password database to
   leak. honk.cloud has a fixed domain, which passkeys need. GitHub login is a
   convenience: it tells honk.cloud your GitHub id, so making the vouch later is
   one click. It never replaces the vouch, which is signed by your own SSH key
   and so cannot be faked by honk.cloud. honk.cloud then starts your Core.

2. **Say plainly what honk.cloud can see**, before a network is added:

   ```
   Your honk runs on our servers. We can see:
     - your channels and what is said in them (IRC channels are not encrypted)
     - who you DM and when
     - your IRC passwords (NickServ, SASL), because your honk logs in for you
   We cannot read encrypted DMs. Their keys live only on your devices.
   ```

3. **Add a network**, such as Libera with your nick and SASL password. Your Core
   connects and stays connected.

4. **Connect the first installed device.** The honk.cloud page shows "Connect a
   device" with a QR code and a pairing code: ADR 0009 pairing, started from the
   logged-in browser instead of a terminal.

   ```
   $ honk --core https://honk.cloud/goose
   Type the code from honk.cloud -> Devices -> Connect: 4821-7730
   Connected. Encryption: this is your first device. honk made its keys.
   ```

   From there, "Joining devices" above applies.

**The browser never holds encryption keys.** The web UI at honk.cloud shows
channels and plain DMs. Encrypted DMs open only in the TUI or the phone apps, and
the web UI says so.

**For us, the first building step** is an ADR for honk.cloud accounts: passkey
signup, how a Core is started per user, the "what we can see" notice, pairing from
a web session, and "the browser never holds encryption keys". Grill its business
and trust questions first (who can sign up, how IRC passwords are stored).

### Who could steal the keys

Any honk code that holds your keys could send them away; encryption cannot protect
you from the program doing the encrypting. The difference is who can change that
code, how quietly, and for whom:

| Client | How its code could be changed | Can it target only you? | Would anyone notice? |
|---|---|---|---|
| Web UI at honk.cloud | honk.cloud serves new code on every page load | Yes: a different page for one user, one time | No, nothing is left behind |
| TUI | A new release, which you choose to install | Hard: every download of a release is the same file | Yes: the release is public and can be compared with the source |
| iOS or Android app | An update through Apple's or Google's store, after review | Very hard: the store ships one binary to everyone | Probably: the update is public, but app binaries are hard to compare with source |

End-to-end encryption protects you from whoever runs the server, not from whoever
writes the client. An installed app changes the attack from "quietly change one
user's page tonight" to "ship a bad release to every user, in public". Rules that
keep that bar high:

- **honk.cloud never serves client code.** The TUI updates from signed GitHub
  releases, only when you run `honk upgrade`. A TUI that updated itself from
  honk.cloud would be as weak as the web UI.
- **Reproducible builds for the TUI**, so anyone can build a release from source
  and compare the bytes. Bun's `--compile` needs checking for this.
- **Signed releases with a public log**, such as Sigstore, so a release signed in
  secret, or for one user, is missing from the log.
- **Building from source stays possible**, for people who trust nobody.
- **iOS stays the weakest of the installed three**: nobody can check that an App
  Store binary matches the source (Signal has the same open problem), and Apple
  could in theory ship a different binary.

Even when the same people write honk and run honk.cloud, this protects users when
honk.cloud is broken into (the attacker gets the servers, not the release signing
keys), and when honk.cloud is forced to target one user (for example by a court
order).

**WhatsApp Web has the same problem**, from memory, not checked for this doc:

- Every visit to web.whatsapp.com loads code from Meta, and since WhatsApp's
  multi-device change the browser is a linked device with its own keys.
- Meta's answer (2022) is Code Verify, a browser extension. Cloudflare keeps the
  expected hashes of the code, and the extension compares what the browser got.
  It only warns, only helps people who installed it, and trusts Cloudflare not to
  work with Meta.
- Signal has no web client, on purpose: Signal Desktop is an installed app.
- Proton Mail's web client has the same problem, and is often criticized for it.

Options for honk: (1) no encryption keys in the web UI, the recommendation and
Signal's choice; (2) a Code Verify-style extension, much work for a weak warning;
(3) a web UI served by an installed honk on your own machine (ADR 0008 allows
that), which is really the TUI with a browser window.

### Are the algorithms right? (review of 2026-12-06)

Every primitive comes from Bun's own WebCrypto. Bun's WebCrypto is WebKit's code
on top of BoringSSL, which Bun ships
([source](https://github.com/oven-sh/bun/tree/main/src/jsc/bindings/webcrypto)).
X25519, Ed25519 and AES-GCM in BoringSSL are constant time. Times measured in Bun
1.4.5: X25519 deriveBits 42.5 us, AES-256-GCM on 300 bytes 9.2 us.

| Choice | Verdict | Why |
|---|---|---|
| Commit = SHA-256(label \| A), no extra nonce | Keep | A has about 252 bits of entropy, and ZRTP does the same ([RFC 6189](https://www.rfc-editor.org/rfc/rfc6189#section-4.4.1.1)). Optional: add sid, so an old commit fails at once |
| X25519, plus the honk key in X3DH style | Keep | The same terms as X3DH DH1 and DH2, or Noise "es" and "se". Bun already rejects an all-zero result. Our own check stays as a second guard |
| Transcripts t and t2 | Keep | Every field has a fixed length, so the bytes cannot be read two ways |
| HKDF with salt = transcript | **Change** | [RFC 5869 section 3.4](https://www.rfc-editor.org/rfc/rfc5869#section-3.4): an attacker must not choose the salt, and a man in the middle chooses B. Use a fixed salt and put t in `info`. Also use one version in all labels (today "v1" and "v2" are mixed) |
| AES-256-GCM, nonce = 4 zero bytes \| 64-bit counter, one key per direction | Keep | The "deterministic construction" of NIST SP 800-38D section 8.2.1, byte for byte Noise's nonce. Key commitment ("invisible salamanders") does not matter with one shared key per direction |
| ChaCha20-Poly1305 instead | No gain | Bun has it (WebCrypto only, about the same speed), but AES-GCM is already constant time in BoringSSL. XChaCha20 is not in Bun |
| HMAC-SHA256 confirm over the role and both nicks | Keep | Bun compares in constant time |
| Codes: 64 bits mod 10^6 | Keep | Bias about 5e-14. Reading 128 bits would match NIST's rule exactly |
| sshsig: Ed25519, RSA PKCS#1 v1.5 (SHA-256/512, 2048 bits or more), ECDSA | Keep, plus one fix | Matches PROTOCOL.sshsig and [RFC 8332](https://www.rfc-editor.org/rfc/rfc8332). Fix below |

**Problems found:**

- **A1. Bun bug: a forged Ed25519 signature verifies.** With the identity point as
  the public key (`01 00 ... 00`) and the signature `R = identity, S = 0`, Bun
  1.4.5 returns true for any message. We reproduced it. The Bun issue
  [#46252](https://github.com/oven-sh/bun/issues/46252) is closed, but the bug is
  still there. The harm is small, because only the account owner can list a key
  on GitHub. Fix: reject small-order Ed25519 public keys before verifying.
  **Fixed.** We found that all five small-order keys let forgeries through, not
  only the identity point: out of 64 messages, Bun accepted 64 for the identity,
  29 for the order-2 point, 11 for order 4, and 7 and 10 for the two order-8
  points. `weakEd25519` refuses those keys, and keys not spelled canonically.
- **A2. The HKDF salt** (see the table above). **Fixed.** The salt is now the
  fixed string "honk-e2e v1 hkdf salt", `info` is "label\0" followed by t (or t2),
  and every label says "v1".
- **A3. `loadHonkKey` replaces the key on any error.** A permission error, or a
  damaged file, makes honk write a new honk key without a word, so you lose
  your identity. Fix: make a new key only when the file does not exist, write it
  atomically (a temp file, then rename), and stop with an error otherwise.
  **Fixed.** Only a missing file makes a new key. honk writes it to a temp file
  and links that into place; the link fails when the file exists, so two honks
  starting at once keep one key. A file honk cannot read stops encrypted DMs with
  a notice and stays as it was.
- **A4. Random values repeat in VMs restored from one snapshot**
  ([Bun #47213](https://github.com/oven-sh/bun/issues/47213)). This matters for a
  hosted honk on a cloned VPS: one-time keys could repeat.

**Use Noise instead?** No, but describe our protocol in Noise terms. It is close to
Noise XX. In plain XX, though, the responder sends its one-time key after seeing
the initiator's, so a man in the middle could try about 2^20 keys until a 6-digit
code matches. The commitment is what makes a short code safe, and plain Noise has
none ([Noise spec](https://noiseprotocol.org/noise.html)). X3DH and PQXDH assume a
server that stores prekeys, which IRC does not need. libsodium would be a new
dependency, and it adds nothing we need.

**Post-quantum: later.** Bun's WebCrypto has ML-KEM-768 (we checked), at 7.5 us
per encapsulation. But a public key is 1184 bytes and a ciphertext 1088 bytes:
about 4 IRC lines each, so the handshake grows from 4 lines to about 12. If added:
commit to H(A | ek), derive the codes from A, B and ek only (never from the
ciphertext), and mix the ML-KEM secret into the chat keys, as X-Wing does. It only
protects against "record now, decrypt later".

**Worth considering:** a symmetric ratchet inside a chat (`k_next = HKDF(k,
"next")` after each line, then forget the old key) for forward secrecy within a
chat (finding 20), and padding lines to a few sizes so the length does not show.

### Log in with Google or Microsoft: only for organizations

"Log in with" uses OpenID Connect (OIDC). The provider signs an ID token that names
the user. A plain ID token proves nothing about a chat: a server in the middle can
forward it. The fix comes from **OpenPubkey**
([paper](https://eprint.iacr.org/2023/296), a Linux Foundation project used by Docker
and by Cloudflare's opkssh): put a hash into the token's `nonce` field, which the
provider signs without looking.

```
nonce = SHA-256(t)                  t = this chat's transcript
ID token, signed by Google:  { "email": "ben@gmail.com", "nonce": <SHA-256(t)>, "exp": +1 hour }
alice's honk checks: Google's signature, iss, aud, exp, email_verified, nonce == SHA-256(t)
```

A server in the middle has a different transcript, so the nonce check fails. It is
sound, but for honk:

- GitHub does not issue ID tokens at all
  ([GitHub docs](https://docs.github.com/en/apps/github-authentication-discovery-endpoints)),
  and its access tokens must never be shared.
- Each chat needs a browser login, or an identity key that is only good for about
  an hour.
- honk must register an app with each provider.
- The other person, and a server in the middle, learn the email address.
- The provider learns each time someone starts an encrypted chat.

Prior art: [OIDC²](https://arxiv.org/abs/2307.16607) (an academic design for
messaging and video, which needs providers to add a feature);
[Wire's end-to-end identity](https://wire.com/en/messaging-layer-security) (device
certificates after an OIDC login with the company's own login server);
[Sigstore](https://docs.sigstore.dev/signing/overview/) (OIDC login, a 10-minute
certificate, and a public log, for code signing); and
[SOAP](https://arxiv.org/abs/2402.03199) (social logins as messenger authentication).

Every working system is an organization with its own login server, or not chat at
all. So this fits only a company that runs honk with its own login server (Keycloak,
Okta, Entra ID), where "verified as ben@company.com" is what people want.

### The order to build them in

1. The 6-digit code: always there, and it trusts nobody.
2. Verify with GitHub signing keys, with the key remembered: optional, off by
   default, one config key.
3. OpenID Connect through the OpenPubkey nonce: only if an organization asks.

Every option ends with a name the user must recognize: `bencodes`, or
`ben@company.com`. No system removes that step. Each one only decides who vouches
for the name.

## What is still open

1. **Draw the marks where text never goes** (finding 19): the time column, a gutter,
   or the status bar. Also show the code in the status bar.
2. **Forward secrecy inside a chat** (finding 20): drop the private key after the
   handshake, and change the AES keys every N lines, erasing the old ones.
3. **Do not show a blocked line as sent** (finding 22), and track the delivery of
   encrypted lines like other Lines (finding 13).
4. **"part 2 of 3"** for long messages (finding 18).
5. **Config and docs**: one config key for logging encrypted chats (off by default),
   the label that says where the lock sits (`encrypted between your honk
   (vps.example.com) and ben's honk`), and a user page that says what is not hidden.
6. **A second Codex review**, if wanted: its safety filter refused the round-2
   prompt. It mentions applying for "Daybreak" access for security work.
7. **Verify with GitHub**: the spike works (see "The Verify with GitHub spike").
   The redesign (a honk key, vouched for once) fixes R1 to R5, R7, G1, G2, U3 to
   U6 and the small code fixes. H1 (restarts) and A1 to A3 are fixed. Still open: H2 (a timeout when the
   honk-key lines cannot be read), H3 (the Keychain), U1 and U2 (marks a peer
   cannot type, the state in the header), YubiKey `sk-` keys, device linking,
   revoking a stolen honk key, and a Core on a VPS.
8. **Later:** identity keys (check once per person), then maybe CPace. OpenID
   Connect only if an organization asks.
9. **A shared Core (honk.cloud).** Keys move to installed Clients, the Core
   becomes a directory and mailbox, and devices join by a signed device list (see
   "Where the keys live after the split" to "Who could steal the keys"). First
   step: grill and write an ADR for honk.cloud accounts. Not researched yet:
   Libera's and OFTC's real flood settings and a machine-checked model of the
   hybrid handshake.

The prototype hacks (`PROTOTYPE e2e`) should not go to main as they are. The real
version would make SecureDms a module of the Core with its own state file, put the
send gate in the protocol layer on purpose, and give Lines an origin field that the
Log, notifications and every Client respect.

## Read more

Start here:

- *SoK: Secure Messaging*, Unger et al., 2015. The standard survey.
- *SAS-Based Authenticated Key Agreement*, Pasini and Vaudenay, 2006. The basis for
  plan A.
- *Secure Communications over Insecure Channels Based on Short Authenticated
  Strings*, Vaudenay, 2005.
- MIT 6.5660 lecture notes on messaging, 2026.

PAKE and Noise:

- *Security Analysis of CPace*, Abdalla, Haase, Hesse, 2021; draft-irtf-cfrg-cpace;
  filippo.io/cpace.
- *Noise Explorer*, Kobeissi, Nicolas, Bhargavan, 2018; the Noise Protocol Framework.
- Pond, Adam Langley, 2013.

Vouching for keys:

- *OpenPubkey*, Heilman et al., 2023 (ePrint 2023/296).
- *OIDC²: Open Identity Certification with OpenID Connect*, Primbs and Menth, 2024.
- RFC 8446 (TLS 1.3), section 1.2: long-term keys only sign.
- Signal's X3DH specification: identity keys plus one-time keys.

What went wrong elsewhere:

- *Practically-exploitable Cryptographic Vulnerabilities in Matrix*, Albrecht et al.
- *The Effect of Length on Key Fingerprint Verification*, Turner et al., 2023.
- libotr CVE-2016-2851; the libolm deprecation and Soatok's disclosure.
- *Giving up on long-term PGP*, Filippo Valsorda, 2016.
- FiSH/SMP notes by the mIRC developer.

The page with the interactive diagrams: https://claude.ai/artifact/YNNMpaBxQ78qojKnT5KmE2
