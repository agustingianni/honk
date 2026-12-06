# Security review of honk encrypted DMs

**I would block release.** Two critical findings undermine the user-facing guarantees. The IRC server can supply text that looks like honk’s own verification prompt. A DM can also follow a nick change and send the next ordinary message in cleartext. Either defeats the intended protection without breaking AES-GCM or guessing six digits.

Reviewed `prototype/e2e-dm` at `93704f69` against `ffbfea4`, using Bun 1.4.5. All paths and line numbers below refer to that revision. I used the four goals in the request as the specification. The earlier reviews were excluded. All new files are in the requested scratch directory.

## Spec findings confirmed by source

These are reachable behaviors established by tracing the source. The test references below distinguish ordinary component behavior from an end-to-end result. The runtime tests used an honest relay. There was no measured impersonation success rate or adversarial end-to-end reproduction.

### 1. Critical — The six-digit prompt has no trusted place on screen

The real code is shown as an ordinary system line in the DM. The generic IRC reply handler also places server-controlled wording in the active DM as a system line. Both get the same glyph, color and body renderer. Users can compare matching words and digits over a genuinely independent voice call while reading prompts supplied by the relay. `/secure ok` confirms whichever session is currently awaiting confirmation. It never checks which code the user read. The success note subsequently prints the actual code, after the session is already enabled.

The one-in-a-million estimate applies to a comparison of two genuine, independently derived codes. It does not bound impersonation through this interface. I found no need to assume a weakness in the six-digit derivation to reach this conclusion. Show verification in a dedicated client-controlled panel bound to the peer and current handshake. Invalidate the panel and its approval together when the handshake changes.

**Evidence.** `src/irc/secureDm.prototype.ts:293` and `:313`, `src/irc/manager.ts:713`, `:2855` and `:3175`, `src/irc/replies.ts:312`, `src/ui/ChatPane.tsx:459` and `:473`. I ran `sed -n '2855p' src/irc/manager.ts`. Its output includes `makeMessage("system", described)`. Run G below passed the generic reply wording test, including the case where the server’s supplied text is displayed verbatim.

### 2. Critical — The conversation follows a new nick while its send protection stays behind

A nick change moves the open DM and its focus to the new name. The secure session stays under the folded old name. When the new name has no session, ordinary input in the same visible conversation goes to the plaintext outbox. The IRC server receives the body. With logging enabled, an ordinary confirmed send can also write it to SQLite. No user command turns off encryption. A server change to the IRC case-mapping rules can cause the same lookup failure for names whose folded spelling changes.

Keep the “encryption required” decision on the conversation through rename, merge and case-mapping changes. Block sends while identity is ambiguous. A server-reported rename alone is insufficient authority to transfer verified identity to a new person.

**Evidence.** `src/irc/membership.ts:145`, `src/irc/manager.ts:3395`, `:3007`, `:1115`, `:4990` and `:5050`, `src/irc/secureDm.prototype.ts:258`, `src/irc/logRecorder.ts:390`. I ran `sed -n '3395p' src/irc/manager.ts` and got `this.moveActive(serverId, from, to ?? STATUS_BUFFER);`. Runs D and F exercise ordinary nick folding and DM renaming. Run A confirms that the ordinary send path writes the Log when enabled.

### 3. High — Restarting honk forgets the requirement to encrypt

Startup restores open DMs by name. A newly constructed manager starts with an empty secure-session map. As soon as IRC is connected, a user can resume typing into a restored DM and the ordinary plaintext path is available. There is a partial safeguard when a fresh encrypted data frame from the peer arrives first. A quiet conversation or a relay withholding that frame leaves the safeguard inactive.

Persist the encryption requirement independently of the secret keys. Restore a protected DM in a blocked state until the user verifies a fresh session or explicitly types `/secure off`.

**Evidence.** `src/state.ts:49`, `src/index.tsx:201` and `:237`, `src/irc/manager.ts:1464` and `:4990`, `src/irc/secureDm.prototype.ts:251` and `:382`. I ran `sed -n '237p' src/index.tsx` and got `manager.addServer(server, state.openDms[server.id], state.channelRenames[server.id], added, link);`. This finding concerns a process restart. A network reconnect that keeps the same manager is a different case.

### 4. High — Plain messages can look like authenticated messages

Decrypted chat and ordinary IRC chat share the same message and action types. Only some live plaintext paths add the warning. Live multiline delivery bypasses that check. History checks for the protocol prefix, then constructs and logs ordinary plaintext history directly. A private message attributed to the local nick also skips the warning and can show as a line the user sent. Even old plaintext already in scrollback has no durable indication of its origin. An ordinary incoming multiline message is enough to make the distinction disappear on a live chat row.

Give each line an origin that only the local decrypt-and-verify path can set. Draw the verified indicator outside the message text. Preserve origin through history, multiline, echoes, scrollback and snapshots. The existing DCC origin check is a precedent in this codebase.

**Evidence.** `src/irc/manager.ts:709`, `:3059`, `:4887` and `:3797`, `src/irc/chat.ts:149` and `:154`, `src/irc/history.ts:437`, `:454` and `:472`, `src/types.ts:320` and `:351`. I ran `sed -n '3059p' src/irc/manager.ts` and got `if (v.type === "privmsg") this.chat.privmsg(serverId, v, tags);`. Runs D and E verify the ordinary multiline and history paths. The SQLite check in A covers genuine decrypted chat only.

### 5. High — Notification previews contain decrypted text

An incoming decrypted message becomes a Mention with the plaintext body. When notifications are enabled, the buffer is unseen and the cooldown permits it, the formatter sends that body to the terminal’s notification facility, up to 200 characters. What appears on a lock screen depends on the terminal and OS. The disclosure to the notification facility is clear from the implementation.

Mark protected events at creation. Give notification consumers a generic preview at that boundary so a second subscriber or future Client cannot inadvertently display the body.

**Evidence.** `src/irc/manager.ts:709`, `:3882` and `:3886`, `src/index.tsx:327`, `src/notify.ts:39`, `:59` and `:89`. I ran `sed -n '3882p' src/irc/manager.ts` and got `text: message.text,`. Run E passed the formatter assertion with an ordinary DM body and the out-of-view notification test. No desktop banner was captured.

### 6. High — Several outgoing actions bypass the protected-send decision

The ordinary single-recipient message, action and notice paths consult the secure session. The general slash-command dispatcher can also send directly on the IRC session. Raw IRC and outgoing CTCP can therefore carry user-supplied text while the DM is protected. There is a separate failure for multi-recipient messages and notices. The manager looks up the entire recipient string once, while IRC treats it as a list. A protected recipient can consequently be included in a plaintext send. An ordinary outbox send may also be logged.

Resolve recipients and apply the originating buffer’s send policy before dispatch or focus changes. Where an operation cannot satisfy that policy, refuse it until the user explicitly turns protection off.

**Evidence.** `src/irc/manager.ts:4875` and `:5049`, `src/irc/slashCommands.ts:637`, `:647`, `:667`, `:678`, `:985` and `:1027`. The reference server treats recipients separately at `dev/fakeircd/server.ts:1828`. I ran `sed -n '5049,5050p' src/irc/manager.ts`. The first line tests `this.secure.has(serverId, target)` and the next calls `this.outbox.send(serverId, session, target, kind, text, parts)`. Run A verified refusal of an ordinary single-recipient protected notice.

### 7. High — Verification and closure can race unfinished cryptography

The responder publishes the state `verify` before validating the commitment or deriving the keys. The confirmation and status paths dereference the keys as soon as they see that state. A confirmation during that interval can change state and then throw. Separately, receive jobs check the state before awaiting decryption. On return, they hold the plaintext if the state is still `verify` and otherwise display it. A concurrent close can therefore allow a previously unconfirmed line to be displayed and passed to notification listeners. Replacing a session also leaves queued jobs holding the old session object.

Use a distinct deriving state. Publish verification only after the keys exist. After each asynchronous operation, check that the same session is current and that the specific action is still authorized. Only an explicitly confirmed session should publish decrypted text.

**Evidence.** `src/irc/secureDm.prototype.ts:294`, `:296`, `:313`, `:378`, `:411`, `:416`, `:425`, `:432`, `:437` and `:441`. I ran `sed -n '411p' src/irc/secureDm.prototype.ts` and got `s.state = "verify";`. The subsequent key assignment is at line 416. This is a source finding. The timing window was not exercised.

### 8. Medium — Typing, reading and automatic replies disclose activity

With `sendTyping` enabled and the requisite IRC capabilities available, editing a secure DM still sends typing state and the target to IRC. The draft body itself is absent from the typing notice. With read markers enabled, reading a DM can send the target and the latest incoming message timestamp. Decrypted lines qualify because the timestamp selector accepts ordinary incoming messages. Automatic CTCP replies also run before the secure check. They are enabled by default and can disclose the client version or configured local time. Those replies do not contain decrypted chat text.

Apply the protected-DM policy to background sends and cancel any pending typing timer when protection starts. Keep local unread handling independent of whether a marker is sent to IRC.

**Evidence.** `src/irc/manager.ts:894`, `:2393`, `:945`, `:3954`, `:2228` and `:1170`, `src/irc/readMarker.ts:107` and `:381`, `src/irc/typing.ts:120`, `src/settings.ts:318` and `:373`. I ran `sed -n '2393p' src/irc/manager.ts` and got `this.typing.typed(serverId, buffer, text);`. Runs D and H cover ordinary typing and read-marker transmission.

### 9. Medium — Unauthenticated control traffic can interrupt a verified session

A new offer can replace an established session. A matching end notification clears the keys and held messages based on the public session identifier. Neither transition authenticates the peer. The incoming check also accepts a fresh non-channel target without verifying that the target is the local nick. The result can be a visible teardown, replacement prompt or lost pending messages. The ordinary send remains blocked after a remote close, as run A verified.

Authenticate control operations for established sessions, validate the destination, and present a new offer independently of an existing verified conversation.

**Evidence.** `src/irc/manager.ts:2238`, `src/irc/secureDm.prototype.ts:60`, `:373`, `:378`, `:440` and `:457`. I ran `sed -n '441,444p' src/irc/secureDm.prototype.ts`. It sets `s.state = "closed"`, clears `s.keys` and `s.kp`, and empties `s.held`.

### 10. Medium — Strangers can leave persistent session state in memory

Pending offers and unknown-session data can each allocate an entry keyed by sender. The associated note can open a DM buffer. There is a limit of 100 held messages for one unconfirmed session, but no corresponding bound or expiry for the number of sender entries or pending jobs. Closing a buffer does not remove its session entry. This adds persistent work and memory cost to unsolicited traffic. I did not measure an exhaustion threshold.

Bound outstanding invitations and work per peer and per server. Expire unaccepted offers and separate the small persistent send block from large or queued session state.

**Evidence.** `src/irc/secureDm.prototype.ts:239`, `:251`, `:267`, `:378`, `:387` and `:433`, `src/irc/manager.ts:713`, `:3793` and `:3254`. I ran `sed -n '239p' src/irc/secureDm.prototype.ts` and got `const MAX_HELD = 100;`. The map at line 251 has no capacity limit.

### 11. Low — A failed send can appear successful

The manager shows each local line immediately. Encryption and the network write happen later. The boolean result of the network write is discarded, and a queued exception is stored only in `lastError`. A lost connection or rejected write can leave a private line looking sent. The user cannot distinguish it from a successful local submission.

Track pending and failed sends on the displayed line, including asynchronous encryption and transport errors.

**Evidence.** `src/irc/secureDm.prototype.ts:267`, `:471`, `:474` and `:477`, `src/irc/manager.ts:704`. I ran `sed -n '471,475p' src/irc/secureDm.prototype.ts`. The output shows `showChat` before `seal` and a standalone `this.host.sendRaw(...)` with no result check.

## Conditional findings and unverified claims

- **High if the TLS terminator is outside the trusted endpoint — Core–Client exposure.** The current startup builds a local manager. Its snapshots include decrypted buffer lines and its system notes include the comparison code. ADR 0008 proposes sending inputs, full snapshots and updates to attached Clients, including recent lines when a Client attaches later. ADR 0009 explicitly places web TLS termination at a proxy and says a tunnel provider can read DMs. Under that design the Core, authorized Clients and TLS terminator can access plaintext. Pairing and HTTPS protect different boundaries. If only the honk endpoints are trusted, protect the remote link through to those endpoints or keep protected DMs off that transport. I found no running Core–Client implementation in this revision to test for interception. `src/index.tsx:201`, `src/irc/manager.ts:709`, `:1249` and `:1256`, `docs/adr/0008-a-core-and-clients.md:139`, `:150` and `:163`, `docs/adr/0009-web-login-by-pairing.md:25` and `:52`. I ran `sed -n '1256,1257p' src/irc/manager.ts`. The snapshot includes `servers`.
- **Medium if forward secrecy is required per message.** A fresh ephemeral key pair is generated for each handshake. The session retains its DH private key and both directional traffic keys, and reuses each traffic key for the whole session. Later disclosure of a live session key would expose its earlier recorded traffic. A later unrelated session key alone should give no such access once old keys have been discarded. The threat model trusts the process. Key extraction, memory erasure and whole-process compromise were not tested. Release the DH private key after derivation and specify the required protection interval. `src/irc/secureDm.prototype.ts:100`, `:214`, `:325`, `:335`, `:442` and `:467`. I ran `sed -n '467,470p' src/irc/secureDm.prototype.ts`. It captures `s.keys` and increments `s.sendCtr` per piece. For the distinction between session-level forward secrecy and protection after a traffic-key update, see [RFC 8446, Appendix E.1.1](https://www.rfc-editor.org/rfc/rfc8446.html#appendix-E.1.1) and [Appendix E.2](https://www.rfc-editor.org/rfc/rfc8446.html#appendix-E.2).
- **Medium if “message integrity” covers a whole user submission.** A long input or paste becomes independently authenticated pieces. They carry counters, but no authenticated grouping, total length or count. Receivers accept counter gaps. An incomplete submission can read as valid individual lines without an indication that something is missing. The server can always prevent delivery. The additional question is whether an incomplete submission is presented as complete. Run C verified intact long-message delivery. Run B checked integrity of individual frames. `src/irc/secureDm.prototype.ts:145`, `:428`, `:466` and `:471`.
- **The cryptographic one-in-a-million bound is unproven here.** The code commits to the initiator’s public key, derives the code from the shared secret and ordered transcript, and reduces a 64-bit value to six digits. The representation has negligible modulo bias. Neither a successful honest exchange nor a single pair of unequal codes establishes an active-adversary bound. I did not establish a cryptographic shortcut against genuine code comparison. Finding 1 independently defeats the product-level assurance. Possession of a nick alone also supplies no traffic key. `src/irc/secureDm.prototype.ts:105`, `:119` and `:130`, `src/irc/secureDm.prototype.test.ts:97` and `:120`.

## What held up in runtime checks

The commands below ran from `/Users/goose/workspace/honk-e2e-proto`. Set `D=/private/tmp/claude-501/s/815176573207/scratchpad/review-codex` for the first two. Counts are Bun’s output with timings omitted.

**Run A**

```sh
bun test "$D/ordinary-dm.test.ts"
```

`1 pass, 0 fail, 16 expect() calls`. Two real managers, one honest fakeircd, and two writable SQLite Logs.

**Run B**

```sh
bun test "$D/crypto-properties.test.ts"
```

`1 pass, 0 fail, 9 expect() calls`. The valid frame opened. A different key, direction or session and one-bit changes in the stored counter, ciphertext or tag were rejected. Private and traffic keys had the non-extractable flag.

**Run C**

```sh
bun test src/irc/secureDm.prototype.test.ts -t 'both sides get the same code|a long message is cut|a replayed message is refused|an open that does not match|the parser is strict'
```

`5 pass, 1 filtered out, 0 fail`. Matching honest codes, holding a message until confirmation, intact split delivery, duplicate rejection, mismatched commitment rejection and the parser examples.

**Run D**

```sh
bun test src/irc/typing.manager.test.ts src/irc/manager.test.ts src/irc/casemapping.test.ts -t 'typing sends an active notice|draft/multiline message shows as one Line|on an rfc1459 server, Alice|on an rfc1459-strict server, Alice'
```

`4 pass, 39 filtered out, 0 fail`. Normal typing, multiline rendering and two nick-folding rules.

**Run E**

```sh
bun test src/notify.test.ts src/irc/history.test.ts -t 'a DM names only the sender|notifies for a buffer that is not on screen|a batch shows its chat Lines'
```

`3 pass, 44 filtered out, 0 fail`. Ordinary notification bodies and history display.

**Run F**

```sh
bun test src/irc/pins.test.ts src/irc/buffers.test.ts -t 'a pinned DM keeps its pin and place across a nick change|renames a DM, and keeps its order'
```

`2 pass, 37 filtered out, 0 fail`. An ordinary DM retains its place across a rename.

**Run G**

```sh
bun test src/irc/replies.test.ts -t 'an error with no wording of its own shows the server'
```

`1 pass, 63 filtered out, 0 fail`. Generic reply text can pass through verbatim.

**Run H**

```sh
bun test src/irc/readMarkerTracker.test.ts -t 'a burst of lines sends one MARKREAD per delay'
```

`1 pass, 22 filtered out, 0 fail`. Normal read activity can generate a timed marker.

Run A printed:

```text
Matching codes; two data frames; no private body on IRC; ordinary control present and private bodies absent in both SQLite Logs; notice and post-close send refused.
```

The plaintext control, sent before the protected exchange, was present in both databases when the test flushed and queried them. The protected message and action reached their recipients, their data frames reached the relay, and neither private body appeared in the relay’s received lines or the Logs’ message rows.

## Standards and test coverage

The codebase already distinguishes locally trusted DCC chat lines from ordinary server messages and enforces that distinction at display time. The prototype represents security by modifying some message bodies. A structured origin on each line would let the renderer, Log, notification formatter and future Clients enforce the same rule at their boundaries. The supplied protocol tests use a mocked host, which explains why the handshake tests can pass alongside the manager findings. `src/types.ts:348`, `src/irc/manager.ts:3797`, `src/irc/secureDm.prototype.ts:480`, `src/irc/secureDm.prototype.test.ts:14`.

The first fixes I would verify are a trusted code display bound to its handshake and an encryption-required policy that survives rename, merge and restart. Both prevent complete loss of the promise the user sees on screen.

