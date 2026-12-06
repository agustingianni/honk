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
- A prototype works. Five reviews (three by Claude Opus, one by Codex, one by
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

**Build plan A.** It uses only WebCrypto, it is small (about 500 lines in the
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
7. **Later:** identity keys (check once per person), then maybe CPace.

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

What went wrong elsewhere:

- *Practically-exploitable Cryptographic Vulnerabilities in Matrix*, Albrecht et al.
- *The Effect of Length on Key Fingerprint Verification*, Turner et al., 2023.
- libotr CVE-2016-2851; the libolm deprecation and Soatok's disclosure.
- *Giving up on long-term PGP*, Filippo Valsorda, 2016.
- FiSH/SMP notes by the mIRC developer.

The page with the interactive diagrams: https://claude.ai/artifact/YNNMpaBxQ78qojKnT5KmE2
