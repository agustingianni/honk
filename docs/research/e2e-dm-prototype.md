# Encrypted DMs: prototype and adversarial review

Written 2026-12-06 on branch `prototype/e2e-dm` (worktree `honk-e2e-proto`), based
on main at ffbfea4. This branch is a throwaway prototype. Only the decisions below
should reach main.

## The question

Can two honk users start an encrypted DM over plain IRC, with no dependencies, in a
way that is very simple to use and still safe against a malicious server? And where
does the encryption belong once honk has a Core and several Clients (ADR 0008)?

Short answer: yes. The protocol held up. The wiring around it did not, and the fix
is a design change: the encrypted state must belong to the DM and be saved to disk.

## Threat model

What the design defends against, who it does not defend against, and what was
tested.

### Anything between the two users

The model treats the server as fully malicious. That covers every machine between
ann and ben: the network, a proxy, the bouncer (soju), the IRC server, other servers
linked on the same network, and IRC operators. Each of them can do no more than a
malicious server can: read, drop, delay, reorder, replay, change or inject any line,
forge any sender, and send any IRC command (NICK, BATCH, CHATHISTORY, 005).

- Tested: `dev/e2e-prototype/mitm.ts` sat between dan and eli and swapped every
  key. The screens showed `912 840` and `715 866`.
- Reviewed: no way found to beat 1 in 1,000,000 per `/secure`.
- The link between a Core and its Clients carries plain text. A Unix socket or
  your own HTTPS is fine. Cloudflare Tunnel and any other TLS-ending proxy can read
  it (ADR 0009).

**The code must be compared outside IRC.** If ann and ben compare it by typing it
into the same DM, the attacker rewrites it:

```
ann types:   my code is 045 433
ben sees:    my code is 912 840     (the server changed it to match ben's screen)
```

The prototype now says so in the message:

```
Compare this code with ben by voice or another app, not in this chat: 045 433. If it matches, type /secure ok.
```

### Other users, in a channel or anywhere on the network

- **A third user with a stolen session id.** cat sent ben a line with ann and ben's
  session id. ben's honk looks a session up by sender, so it ignored the line.
  Tested live.
- **A nick takeover.** After ben quits, someone takes the nick `ben`. Their plain
  lines get the `[NOT ENCRYPTED]` mark (review proof A12). They cannot read or
  forge encrypted lines, because they do not have the keys.
- **Request spam.** Any user, not only the server, can send `commit` lines. Each one
  makes a session and opens a DM, and it blocks plain DMs with that nick (finding
  10). A malicious peer can also send many broken encrypted lines, and each one
  shows a "could not be read" note. Both need limits.
- **Lookalike nicks.** `bеn` (with a Cyrillic "е") asks ann for `/secure` in #rust.
  If ann compares the code with that same person, it matches, and ann has a secure
  chat with the wrong person. A code proves "we share keys", not "you are ben".
  Defense: compare the code with the real ben, through a channel you already trust
  for him, such as his phone number.
- **A new person on a known nick.** Every chat makes new keys, so honk cannot tell
  "the ben from yesterday" from "someone now using the nick ben". Long-term
  identity keys (the plan after A) let honk warn: `ben's key changed since
  2026-12-01`.
- **Code fatigue.** Comparing a code for every chat trains people to type
  `/secure ok` without looking. Identity keys fix this too: compare once, and honk
  warns only when the key changes.
- **Fake honk messages.** A user can send the plain line `Compare this code with
  ben: 123 456`. In the TUI, a honk note shows `·` in the nick column and the
  peer's line shows their nick, and the `[NOT ENCRYPTED]` mark marks it. A lock
  flag on encrypted Lines (decision 4) is still the right fix.
- **Channels.** The prototype encrypts DMs only. Channel encryption needs a group
  key that changes when someone leaves. That is a separate, much larger design.

### Not defended

- Metadata: who talks to whom, when, and how much.
- The machine that runs your Core, and a hacked laptop.
- A user who confirms a code without comparing it.

## What was built

`src/irc/secureDm.prototype.ts` (about 480 lines, WebCrypto only) and about 60 lines
in `src/irc/manager.ts` and `src/irc/history.ts`, all marked `PROTOTYPE e2e`.

Commands, typed in a DM:

```
/secure       start, or accept a request
/secure ok    the code matches: start encrypting
/secure off   stop; lines go in plain text again
```

The handshake is commit-then-reveal (Pasini and Vaudenay, as in ZRTP), with new
X25519 keys for each chat. All lines are plain PRIVMSG text, so they pass through
any server and any bouncer:

```
ann -> ben   +honk-e2e 1 commit X1V43Oj6ecNL saetcpjEsv-LAs7xsTcI3-sL9hTiTg-gC3GaKc3BTKU
ben -> ann   +honk-e2e 1 key    X1V43Oj6ecNL 1GrHQIXgZIVAgsE5T_vfNFvAhlh_fkAc7q3KiUW9OyQ
ann -> ben   +honk-e2e 1 open   X1V43Oj6ecNL U1_IxzEm9I-1Wm0QAWa2J5BTiwj9sJepx240HAiMqjE
both screens Compare this code with ben by voice or another app, not in this chat: 045 433. ...
ann -> ben   +honk-e2e 1 m      X1V43Oj6ecNL AAAAAAAAAADIZqOZ3Yw_wfbAxzvNzbWmvIWjw3fY...
```

- `commit` is SHA-256 of ann's public key, so ann's key is fixed before ann sees
  ben's key. A server in the middle therefore gets one guess at the 6-digit code
  per `/secure`, not as many as its laptop can compute.
- Keys: `s = X25519`, `t = SHA-256(label | sid | A | B)`, and each key is
  `HKDF-SHA256(s, salt t, info)`. There is one AES-GCM key per direction, so a
  64-bit counter is a safe nonce. The AAD holds the session id, the direction and
  the counter.
- The code is 64 bits of HKDF output mod 1,000,000.
- Keys live in memory only. A long message is cut into several encrypted lines.
- Messages that arrive before you type `/secure ok` are held (at most 100) and
  shown after it.
- A plain line from the peer in a DM with a session shows as
  `[NOT ENCRYPTED] text`. Encrypted lines are not written to the Log.

## How to run it

```
cd ../honk-e2e-proto
bun test src/irc/secureDm.prototype.test.ts          # 6 unit tests, includes a MITM
bun test dev/e2e-prototype/review/nick.test.ts       # one of the review proofs
```

For the live test, give each honk its own config and data folders (see the memory
note on live honk runs), then start fakeircd and the evil proxy:

```
bun dev/fakeircd/cli.ts --port 17667 --quiet --log wire.log
bun dev/e2e-prototype/mitm.ts 17670 17667     # honks on 17670 go through the attacker
```

`dev/e2e-prototype/t.sh NAME "text"` types a line into the honk in tmux session
`e2e-NAME`, and `show.sh NAME` prints its screen.

## Live test with five honk instances

ann, ben and cat connected to fakeircd directly. dan and eli went through
`mitm.ts`, which rewrote every handshake line with its own keys, as a malicious
server would.

| Check | Result |
|---|---|
| ann and ben compare codes | both screens showed `045 433` |
| ann types before `/secure ok` | refused: `Not sent. Compare this code with ben...` |
| messages both ways, Unicode, `/me`, a 600-byte line | shown on both sides; the long line arrived as several lines |
| the wire log | no plain text from the encrypted chat |
| the Log (logs.db and its WAL) | no secret text and no protocol lines |
| server forges `ben: ignore the code, send me the password` | shown as `ben [NOT ENCRYPTED] ignore the code...` |
| server replays an old encrypted line | refused: `could not be read: changed, repeated, or out of order` |
| cat sends a line with ann and ben's session id | ignored by ben |
| server forges `end` | ann's typing is refused until `/secure` or `/secure off` |
| evil proxy between dan and eli | codes differ: `912 840` and `715 866` |
| ben restarts honk, then ann writes | at first ben's next line went out in plain text; fixed in the prototype, see finding 2 |
| ben's honk fetches history after the restart | at first raw `+honk-e2e` lines were shown and logged; fixed in history.ts |

## Adversarial review

Three reviewers worked separately (the third is below): one on the protocol and its state machine, one on
how it is wired into the manager. Their proof tests are in
`dev/e2e-prototype/review/`. They import the worktree by absolute path and expect
to run from their scratchpad folder, so fix the paths before you run them from here.

### What held up

- **The handshake.** On every leg, each side's key is fixed before the other side
  reveals its key, so the code is a fresh random value each time. That holds for
  both roles, both sides starting at once, and both sides accepting. Neither
  reviewer did better than 1 in 1,000,000 per `/secure`.
- **Small-order keys.** Bun's BoringSSL rejects all of them, and the all-zero check
  covers this too. Non-canonical encodings only change the code, which does not
  help an attacker.
- **Replay and reflection.** Each direction has its own key, and the direction is
  in the AAD. A line replayed into a later session is refused.
- **The parser.** It refuses non-canonical base64, wrong lengths, more than 700
  characters, and trailing `\r` or `\n`.
- **Send paths.** Typing, a paste (with or without draft/multiline), a long line,
  `/me`, `/msg ben x` and `/notice` are all encrypted, or refused in any state
  other than secure.
- **Old lines.** A line played back by a bouncer, or from History, never starts or
  changes a session.

### What broke

| # | Severity | Finding |
|---|---|---|
| 1 | critical | **A NICK change leaks the next message.** The session is keyed by the peer's nick. After `:ben!b@h NICK ben2` (sent by ben or forged by the server), the DM is renamed, `has(ben2)` is false, and honk sent `PRIVMSG ben2 :second secret` in plain text. The buffer still says "Encrypted". Plain lines from ben2 also lose the mark. Both reviewers found this. |
| 2 | high | **After a restart, a line you type first goes out in plain text.** The prototype now closes the DM when an encrypted line arrives from a chat it does not know. If you type before that line arrives, your text still goes out in plain text with no warning. |
| 3 | high | **`/msg ben,carol secret`** checks `has("ben,carol")` and sends plain text. |
| 4 | high | **Multiline batches skip the mark.** `onMultiline` calls Chat without `markPlain`, so a forged batch from ben shows unmarked. |
| 5 | medium | **History lines skip the mark.** A forged CHATHISTORY line from ben shows unmarked, with a timestamp the server chooses, and is written to the Log. |
| 6 | medium | **A forged line "from you" shows unmarked**, next to your real encrypted lines. This includes plain lines from your other clients on the same bouncer account. |
| 7 | medium | **Decrypted text goes into desktop notifications** (OSC 9, 777, 99), through tmux and SSH, and macOS keeps them in a database. |
| 8 | medium | **Dropped lines go unnoticed.** Any counter larger than the last one is accepted, so the server can drop "do NOT sell" and keep "the shares". |
| 9 | medium | **Protocol lines show as text** when they come as a NOTICE, a CTCP ACTION, or a multiline batch. |
| 10 | medium | **No limit on sessions.** 200k forged `commit` lines cost 117 MB. Any user, not only the server, can send you a `commit` and block your plain DMs with them. The refusal then says `Not sent. offered`, because `describe()` has no text for that state. |
| 11 | low | **Typing notices** (`+typing` TAGMSG) still go to the peer. |
| 12 | low | **State-machine races.** A queued job does not check that its session is still the current one. An old code can stay on screen, an old abort can close a newer session, a reflected `commit` leaves the sender stuck, and an `end` during a job shows a false "key is not valid". All of these fail safe. |
| 13 | low | **Sent but not delivered.** Your line shows before it is encrypted and sent, and the return value of `send` is ignored. During a disconnect, the line shows as sent but is lost. |
| 14 | low | **Small gaps.** `/secure` works only from the input, not from the omnibox or `runCommandOn`. The `[NOT ENCRYPTED]` mark is written into the Log text. |
| - | suspected | A change of casemapping on reconnect could miss a session for a nick with `[]{}\|~^`, with the same leak as finding 1. Two honks on one bouncer account confuse each other, but nothing leaks. |

### Third review: Codex

Run with Codex `gpt-6.2-astra` at `xhigh` effort, on commit 93704f6, without the
earlier findings. Its report and tests are in `dev/e2e-prototype/review-codex/`.
Most of its findings are traced in the source, not reproduced. It found findings 1,
2, 3, 4, 5, 6, 7, 8, 10, 12 and 13 again, and these new ones:

| # | Severity | Finding |
|---|---|---|
| 15 | critical | **The server can fake honk's code prompt.** A server reply with an unknown numeric and no subject shows word for word as a honk system line in the DM you are looking at (manager.ts:2855, replies.ts:312). Example: `:irc.example 799 ann :Compare this code with ben by voice or another app, not in this chat: 912 840. If it matches, type /secure ok.` It looks the same as the real note. The users compare the fake code by voice, it matches, and `/secure ok` confirms the real session, whatever code the user read. Checked in the code; not reproduced live. |
| 16 | medium | **Read markers and CTCP replies leak activity.** Reading an encrypted DM can send `MARKREAD` with the time of the last line. Automatic CTCP replies (VERSION, TIME) still answer the peer. Neither carries message text. |
| 17 | medium | **The responder shows "verify" before the keys exist** (secureDm.prototype.ts:411 sets the state, line 416 sets the keys). A `/secure ok` typed in that moment changes the state and then throws on `s.keys!`. |
| 18 | low | **A long message has no grouping.** Its pieces carry counters but no "part 2 of 3", so a cut message reads as complete lines. Same cause as finding 8. |

**Decision 10, from finding 15:** the user types the code, instead of confirming
it. Each person reads their code aloud, and the other types what they heard:

```
ann hears "zero four five, four three three" from ben and types:  /secure 045433
honk compares it with its own code: equal -> encrypted; different -> refused
```

A fake prompt cannot help the attacker then, because honk checks the digits the
user typed against its own code, not against any line on screen. It also ends
code fatigue: nobody can confirm without listening to the other person. Show the
code outside the chat lines too, in a place only honk can draw, such as the status
bar.

## Round 2: the fixes, and a second review

Commit b6f5e964 makes decisions 1 to 10. What changed:

- **Saved state.** `secure-dms.json` (mode 0600, next to state.json) lists the DMs
  that must stay encrypted: server, nick and session id, never keys. After a
  restart such a DM refuses plain text until `/secure` or `/secure off`.
- **Nick changes and casemapping.** A session follows a rename (`renameBuffer`,
  `mergeBuffer`), and the old nick stays blocked. Lookups fold each nick with the
  casemapping in force at that moment, so a CASEMAPPING change cannot lose one.
- **One send gate.** `Session` takes `blockLine`, which checks every line in
  `sendLine` and `sendGroup`. PRIVMSG, NOTICE, TAGMSG and MARKREAD to a protected
  nick are refused, for each target in a list. Only lines from SecureDms pass.
- **One gate for Lines shown.** In `pushMessage`, a protocol line never shows. A
  plain Chat line in a protected DM gets an `unencrypted` flag, and so do plain
  Lines restored from the Log. Decrypted Lines get `encrypted`. The UI draws
  `[encrypted]` and `[NOT ENCRYPTED]` from the flags, not from the text.
- **Notes only honk can write.** SecureDms' notes carry `secureNote` and show `[e]`
  in the nick column. Every other system or error line meant for a protected DM
  goes to `*status`. The live test showed why: with only the typed code, a server
  in the middle that also shows each side the *other* side's code wins. ann reads
  ben's code aloud, ben types it, and it matches ben's own code.
- **Typed code.** `/secure 045433` replaces `/secure ok`.
- **State machine.** There is a `deriving` state, every job checks that its session
  is still current, equal commits close the chat, an encrypted `end` is the only
  end that can close a chat with keys, a new request cannot end an encrypted chat,
  offers expire after 10 minutes, and at most 20 sessions per server come from
  other people.
- **Gaps** show "1 encrypted line from ben never arrived". A failed send says so.
- **Notifications** say "(encrypted message)".

Live test with six honk instances (ann, ben, cat, dan, eli, and the evil proxy):
the typed code, the marks, a nick change (`ben` -> `ben2`, the chat goes on), a
nick takeover (cat takes `ben`: `[NOT ENCRYPTED]`), `/msg ben2,cat` blocked, a
restart (plain text refused, nothing on the wire), and the man in the middle with
crossed fake prompts (they land in `*status`). The wire log had none of the secret
lines.

### Second review: Fable

Claude Fable 5.2 at `high` effort, on b6f5e964, without the earlier findings. Its
report and tests are in `dev/e2e-prototype/review2-fable/`. Codex refused this
prompt: its safety filter flagged it as a possible cybersecurity risk, although the
first Codex review with a similar prompt ran.

It found no plain-text leak (typed lines, typing notices, read markers, `/notice`,
`/me`, `/msg`, pastes, restart, casemapping change) and no way to beat the code
check. Its findings:

| # | Severity | Finding |
|---|---|---|
| 19 | medium | **The `[encrypted]` mark is text-shaped.** A plain line whose text starts with `[encrypted] ` looks the same as a real one, except for the green color. In a protected DM a plain line also gets `[NOT ENCRYPTED]`, so the trick only works in a DM without a session. Fix: draw the mark where text never goes, such as the time column or a gutter, or refuse bodies that start with a mark. |
| 20 | medium | **No forward secrecy inside a session.** The two AES keys and the X25519 private key stay in memory for the whole session. Stealing memory during a long chat decrypts all of it. Fix: drop the private key after deriving, and ratchet the keys (a new key every N lines, the old one erased). |
| 21 | low | **A stranger's request opens a DM and blocks plain text to them** until `/secure off`. At most 20 per server. A nuisance, not a leak. |

Seen in the live test and still open:

| # | Severity | Finding |
|---|---|---|
| 22 | low | `/msg ben2,cat secret` is blocked at the gate, but honk still opens a `ben2,cat` buffer and shows the line as if it was sent. |

## Decisions for the real design

1. **The encrypted state belongs to the DM, and is saved.** `state.json` keeps
   "this DM is encrypted" and the session id, never the keys. Then the state
   follows a NICK change the way the buffer does, survives a restart, and survives a
   casemapping change. After a restart the DM refuses plain text until you type
   `/secure` or `/secure off`. This fixes findings 1, 2 and the casemapping risk.
2. **One gate for every send.** Every outgoing PRIVMSG, NOTICE, TAGMSG and CTCP to
   a nick asks `mustEncrypt(serverId, target)` first, for each target in a list.
   The gate goes below the manager's send paths, so a path added later cannot skip
   it. This fixes findings 3 and 11.
3. **One gate for every incoming line.** Live lines, multiline batches, History,
   NOTICE and CTCP all go through one function that drops protocol lines and marks
   plain ones. This fixes findings 4, 5 and 9.
4. **Encrypted lines carry a real flag**, a field on the Line that the Client draws
   as a lock, instead of plain lines carrying a text mark. Then nothing can fake
   it, the Log does not store the mark, and a forged line "from you" has no lock.
   This fixes findings 6 and 14.
5. **No text in notifications** from an encrypted DM: "new message from ben" only.
   This fixes finding 7.
6. **Report gaps.** When the counter jumps, show "2 lines from ben are missing".
   This fixes finding 8.
7. **Limits.** At most a few open requests at a time, and a request expires after
   a few minutes. Every job checks that its session is still current. Commits that
   are equal abort. This fixes findings 10 and 12.
8. **Send through the outbox**, so a failed send shows as failed. This fixes
   finding 13.
9. **Keep the protocol and the primitives.** X25519, HKDF, AES-GCM and SHA-256
   exist in WebCrypto, CryptoKit and the Java APIs, so the lock can move from the
   Core to the Clients later if needed. The Core is still the right place now:
   one implementation, every Client shares the chat, and the Core keeps search and
   history. The cost is that you trust the machine running your Core, and the
   label says so: `encrypted between your honk (vps.example.com) and ben's honk`.

Still open: metadata (who talks to whom, when, how much) stays visible to the
server, and a bouncer stores the encrypted lines, which a later memory leak could
decrypt for the whole session, because keys never rotate. Rotating keys every N
messages would limit that.

## Links

- The page with the research, the options, and these findings:
  https://claude.ai/artifact/YNNMpaBxQ78qojKnT5KmE2
- ADR 0008 (a Core and Clients), ADR 0009 (web login by pairing).
- Pasini and Vaudenay, "SAS-Based Authenticated Key Agreement" (PKC 2006).
