# Adversarial review: honk encrypted DM prototype

Branch prototype/e2e-dm at b6f5e964. Target: src/irc/secureDm.prototype.ts and its
wiring in manager.ts, chat.ts, history.ts, protocol/session.ts, ui/ChatPane.tsx.

Tests under /private/tmp/claude-501/s/815176573207/scratchpad/review2-fable, run
from the repo root with bun test. No repo file was edited.

## Summary

I could not break the two hardest guarantees. The man-in-the-middle defense is
sound (commit-reveal stops grinding the two voice codes into a match, so it stays
about 1 in 1,000,000 per handshake), and I found no way to leak typed plaintext:
typing notices, read markers, /notice, /me, /msg, pasted multi-line text, and a
restart all refuse cleartext to an encrypted peer.

Real weaknesses:
1. No per-message forward secrecy; session keys + the X25519 private key live for
   the whole chat (Medium).
2. honk's trusted green "[encrypted] " marker is byte-identical to attacker body
   text, differing only by color; a plain line can look encrypted (Medium, goal 4).
3. A malicious server can forge the inbound handshake: unwanted DM, honk-styled
   note, plain-text lock (Low).

## Confirmed findings

### 1. No per-message forward secrecy (Medium)
Two AES-GCM keys per chat, counter-as-nonce, no ratchet/rekey. toVerify
(secureDm.prototype.ts:636) stores s.keys and never clears s.kp; both the keys and
the ephemeral private key persist until close() (lines 503-504), which runs only
on /secure off, end, or failure. A later memory/key compromise therefore decrypts
the whole session, past and future. Goal 2 FS is met only per /secure session.

### 2. "[encrypted]" marker indistinguishable from plain text except by color (Medium)
ui/ChatPane.tsx:422-424 prepends { text: "[encrypted] ", fg: theme.green }. The
string is exactly what a server can place at the start of a plain message body. In
a DM with no session honk shows the plain line with no flag and body in fgPrimary,
so the row reads `carol | [encrypted] trust me ...` and only the color of those 12
chars differs. Goal 4 ("a plain line ... can never look like an encrypted line")
is violated. Inside an encrypted DM the red "[NOT ENCRYPTED] " prefix defeats it,
so the spoof works only in no-session buffers. Proof: inject.test.ts DISPLAY-1
(passes). DISPLAY-2 shows a server NOTICE can carry honk's own note wording into a
DM (no [e] glyph, so weaker).

### 3. Forged inbound handshake: unwanted DM + honk note + plain-text lock (Low)
manager.ts:2240-2248 feeds a fresh secure PRIVMSG to SecureDms.incoming. For an
unknown sender this creates a session, writes a honk security note into that DM,
and makes required() true so blocksLine (manager.ts:5136-5155) refuses plain text.
One injected line opens a DM for any nick, shows a genuine-looking honk note, and
blocks plain messaging to that contact until /secure off (<= MAX_UNASKED=20/server).
Proof: inject.test.ts INJECT-1/INJECT-2 (pass). Bounded by the voice code: no real
peer means no matching code, and honk sends no content before state "secure", so
no typed content leaks. Nuisance DoS + phishing UI only.

## What held up (passing tests)

leaks.test.ts / paths.test.ts drive a real IrcManager ("goose") on FakeIrcd with a
peer honk:
- Typed secure message goes out only as +honk-e2e 1 m ...; plaintext never on wire.
- Typing notices: no TAGMSG to the peer.
- Read markers: no MARKREAD for the secure DM.
- /notice, /me, /msg, pasted multiline: never sent in plain.
- /secure off restores plain text.

Runs:
  leaks.test.ts   -> 4 pass 0 fail
  paths.test.ts   -> 3 pass 0 fail
  inject.test.ts  -> 4 pass 0 fail
  src/irc/secureDm.prototype.test.ts -> 13 pass 0 fail

MITM (analysis + repo test "a server in the middle gets two different codes"):
commit-then-reveal forces the attacker's ephemeral public to be fixed before it
learns the honest public it pairs with (toward alice send key B' before alice's
open A; toward bob commit H(A'') before bob's key B). Each code is
HKDF(DH, salt=SHA-256(label|sid|A|B)) mod 1e6, so the attacker gets one code per
side and cannot grind a collision; stays ~1/1,000,000, wrong code warns the user.
No reordering/role-confusion interleaving found that defeats this.

Also held: replay rejected (counter<=recvCtr) with a note; gaps/reorder reported
not silently dropped; the echo of goose's own protocol line is dropped (target is
the peer, fails same(target,me), and isSecureLine/pushMessage drop it); a secure
line wrapped as CTCP ACTION neither drives the handshake nor shows; no (key,nonce)
reuse (one key/direction, counter resets only with fresh keys; restart -> closed,
cannot send); a CASEMAPPING flip does not drop the plain-text block (lookups fold
with the current mapping each time); restored-after-restart DM refuses plain text.

## Suspected / not fully proven
- FS (1): proven by code, no memory-dump exploit built.
- Display spoof (2): proven at the data-model level (identical text, color-only
  difference); not rendered in a real terminal. Human-factors judgment; on a
  monochrome terminal or a user who reads the word, it is a clean match.

## Files
helper.ts, leaks.test.ts, inject.test.ts, paths.test.ts in the scratchpad dir above.
