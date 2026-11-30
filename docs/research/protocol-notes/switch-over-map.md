# Switch-over map: from irc-client-ts to honk's own protocol layer

Date: 2026-11-28. Read from main at 509e33f. Nothing in the repo was changed.

Line numbers are for that commit. "Layer" means the prototype in
`vendor/experiments/protocol/` (Session, ProtocolEvent, view(), request(),
fetchHistory, say(), join(), Caps, Isupport), which is being ported to
`src/irc/protocol/`. Where this map says "event X", it means a
`ProtocolEvent` from `session.subscribe(fn)`:

```ts
{ kind: "message", ctx, line, view, history, replayed }
{ kind: "batch-end", ctx, batch }
{ kind: "state", ctx, state }        // idle | connecting | registering | registered | waiting | stopped
{ kind: "registered", ctx, nick, caps }
{ kind: "ready", ctx, isupport }     // after 376 or 422
```

Risk: Low = a direct rename. Med = new code in honk, or a small behavior
change. High = the layer is missing something today, or a test will break,
or a user-visible text can change by accident.

## Contents

0. The shape of the work
1. Event handlers (`client.on`)
2. Method calls and `client.state` reads
3. Library types, the runtime adapter, the patch
4. Tests
5. Behaviors honk builds around the library
6. Recent commits that must survive
7. User-visible texts that come from library events
8. Gaps in the layer to close before the switch
9. Proposed order
10. Issues the switch fixes by itself

## 0. The shape of the work

Almost all of it is in one file: `src/irc/manager.ts` (3485 lines). It has
one `new Client`, 37 event registrations in `bindClientEvents`
(1183-1940), one emit hook and one send hook, and about 20 method calls.
Around it, honk has its own pieces that were built to work around the
library: `runtime.ts` (socket adapter and line splitter), `onRawLine` and
`NUMERICS_MISSING_FROM_LIBRARY` (numerics the library drops), `tagsOf` and
the `chatTags` WeakMap (tags the library leaves out), `priorChannels` (state
read before the nicklist plugin changes it), and the patch (MARKREAD and CAP
LS order).

The library also does 5 things that honk never wrote, and that the layer
does not do. honk must write them before the switch:

1. The user list (nicklist plugin: 353/366, JOIN, PART, KICK, QUIT, NICK,
   MODE prefixes, sorted).
2. WHOIS collected into one object (311, 312, 313, 317, 319, 301 until 318).
3. MOTD collected into one list (375, 372, 376 or 422).
4. A numeric name table (honk's texts are keyed by `err_nicknameinuse` and
   so on, not by `433`).
5. NickServ identify (`authMethod: "NickServ"`).

## 1. Event handlers

All in `src/irc/manager.ts`. "Fields" is what the handler reads from the
library payload. Every handler starts with `isStale()` or `live()`, which
goes away (see section 5).

| Line | Event | What the handler does | Fields read | Replacement | Risk |
|---|---|---|---|---|---|
| 1225 | `hookCall(client, "emit")` | Wraps every emit in try/catch (reportBug), and runs `notePayload` first: saves raw tags for privmsg/notice/join, and saves `priorChannels` for quit/nick before the nicklist plugin removes the nick | event name, `payload.tags`, `payload.source.name` | Delete. Stream catches per listener. Wrap honk's own `subscribe` callback in try/catch to keep the "A bug in honk" text. Tags are on `line.msg.tags`. Read channels before honk's own user list changes. | Med: the bug report text names library events today ("the privmsg:channel event"). |
| 1035-1038 + 2157 | runtime `onLine` -> `onRawLine` | Every raw line before the library: REDACT to the Log; numerics in `NUMERICS_MISSING_FROM_LIBRARY` (437, 438, 470, 477, 484, 486, 489, 716, 717) to `onNumeric` | raw string; `commandOf`, `parseLine` | `message` event. REDACT: `line.msg.command === "REDACT"`, also inside batches (today it sees batched lines too). Numerics: `view.type === "numeric"`, looked up in one honk table (section 8). | High: ordering quirk. onRawLine runs for a whole socket read before the library handles any line of it. That is the cause of #100. In the layer, order is wire order, so this quirk goes away. Do not keep a "pre-pass". |
| 1238 | `error` | Shows describeCertError or describeConnectionError. Cert code or `isFatalErrorMessage` text -> fatal (status "error", no retry). `err.type === "connect"` or "Ping timeout" -> scheduleReconnect | `err.message`, `err.code`, `err.type` | `state` event: `waiting` (why) and `stopped` (why, fatal). | High: Session keeps only a string `why`. `err.code` (ECONNREFUSED, ENOTFOUND, CERT_HAS_EXPIRED...) is lost, so these texts can't be made. Gap G1. |
| 1271 | `raw` | `lastHeardAt = now`. For the Log's Sync marker: newest server time, unless `tooFarAhead` (#135) | `tags.time` | Every `message` event: `lastHeardAt`. Sync time from `line.time` when `line.timeFromServer`, only when `line.batch === undefined`. | High: today `raw` does not fire for lines inside any batch (the batch plugin holds them). The layer delivers them. If History lines count, the Sync marker jumps forward and the Log skips a gap. Keep "no batch" or at least "not history". |
| 1288 | `pong` | `delivery.pong(serverId, key ?? daemon)` | `params.key`, `params.daemon` | `message`, command PONG, token `params.at(-1)` | High: the layer's own liveness PING is `PING :honk-<Date.now()>`. delivery.ts reads any `honk-<integer>` as its own seq, so that PONG marks every waiting line as delivered. Gap G2. The window marker `honk-w7` is safe (not an integer). |
| 1293 | `connected` | "Logging in..." (was "Connected. Registering...") | none | `state` `registering` | Low |
| 1302 | `register` | Clears connect timer; `registered`; resets casemapping, targetsAsked, markReadFailShown, nick tries; LogRecorder.registered; readMarkerTracker.onConnected; stable timer for backoff; status connected; "Connected to host:port (TLS) as X." (was "Registered as X."); "Reconnected." in each DM on a reconnect | `params.nick` | `registered` event (`nick`, `caps`). Timers go to the layer. | Med: ZNC's second 001 gives a second `registered` today and in the layer; keep "Reconnected." behavior the same. |
| 1350 | `batch_end` (TARGETS) | `loadMissedDms` with the batch lines | `params.type`, `params.messages` | `batch-end`, `batch.type` in TARGETS_BATCH_TYPES, lines from `linesOf(batch)` | Med: lines now have `command: "CHATHISTORY"` (uppercase), never undefined. `dmTargets` already accepts that. |
| 1355 | `isupport:network` | Server name and Log network name | `params.value` | `message` 005: `session.isupport.get("NETWORK")` or `ctx.network` | Low. Fixes #188 (unescaped). |
| 1367 | `isupport:bouncer_netid` | Log network key (ADR 0002) | `params.value` | `message` 005: `isupport.get("BOUNCER_NETID")` | Med: keys are stored. Must be the same string as today (trimmed). |
| 1376 | `isupport:casemapping` | `server.casemapping`, Log, `settleCasemapping` | `params.value` | `message` 005: `parseCasemapping(isupport.get("CASEMAPPING"))` | Med: never use the layer's `fold` for keys (section 5). |
| 1386-1391 | `raw:rpl_endofmotd`, `raw:err_nomotd` | `settleCasemapping`, `askMissedDms` (TARGETS) | none | `ready` event (once per registration) | Low. Today a later /motd also fires this; `targetsAsked` makes it once. |
| 1394 | `disconnected` | noteConnectionLost, forget requests, fail pending lines; if not manual: "Connection lost.", noteOffline "Connection lost. Reconnecting...", scheduleReconnect | none | `state` `waiting` (not after a `stop()`) | Med: must not print "Connection lost." after `/disconnect` (Session goes to `stopped`). |
| 1426 | `motd_reply` | One system line per non-empty MOTD line | `params.motd` | honk collects 372 between 375 and 376 | Med: new code (gap list item 3). |
| 1435 | `error_reply` | `onNumeric(name, args.slice(1), text)` for every numeric in the library's ERRORS table | `command` (a name such as `err_nosuchnick`), `params.args`, `params.text` | `view.type === "numeric"` and code in honk's error table | High: needs the code -> name table, and the same set of numerics (400-599 list plus 902-908). If honk shows every 4xx/5xx, new lines appear. During login, the layer handles 433/436/437, 432, 464, 465, 902-908 itself. |
| 1441 | `join` | Opens the channel buffer; Log event; own join: focus rule, "You joined #c" with msgid/time (#196), CHATHISTORY LATEST; else "x joined #c" | `params.channel`, `source.name`, tags via `chatTags` | `view.type === "join"`, `line.msg.tags`, `line.time`. Skip when `history`. Treat `replayed` like a rejoin. | Med: library's join plugin had no tags; #196 needed the WeakMap. The layer has them. |
| 1482 | `part` | Log event; own part removes buffer; else "x left #c (why)" | `params.channel`, `params.comment`, `source.name` | `view.type === "part"` (`reason`) | Low. Library `comment` is undefined when missing; view gives "". `partText` treats both the same. |
| 1499 | `quit` | "x quit (why)" in each channel the nick was in, and Log | `params.comment`, `source.name`, `priorChannels` | `view.type === "quit"`; read channels from honk's own user list before removing | Med: perf. `channelsWithNick` scans every user of every channel (17 s netsplit). Replace with a nick -> channels index. |
| 1509 | `kick` | Log; own kick removes buffer and says why in *status; else "x was kicked by y" | `params.channel`, `params.nick`, `params.comment`, `source.name` | `view.type === "kick"` (`by`, `nick`, `reason`) | Low |
| 1533 | `nick` | Own: `server.nick`, "You are now known as X". Else line in each channel, rename or merge DM | `source.name`, `params.nick`, `priorChannels` | `view.type === "nick"` (`from`, `to`) | High: `ctx.nick` for our own NICK line is already the new nick (Session updates `me` in `afterWelcome` before the stream delivers). Compare `from` with honk's `server.nick`, not with `ctx.nick`. |
| 1566 | `topic_reply` | 332/331: set topic; "Topic: X" when changed | `params.channel`, `params.topic` | numeric 332 (`args[0]` channel, `args[1]` topic) and 331 | Low |
| 1584 | `topic` | TOPIC: set topic, Log, "x changed the topic to: y" | `params.channel`, `params.topic`, `source.name` | `message` command TOPIC (no view kind) | Low. Library trims the last param; the layer does not (#183). |
| 1601 | `nicklist` | `buf.users = params.nicklist` | `params.channel`, `params.nicklist` | honk's own user list (gap list item 1) | High: biggest new code. Sort order must match: prefix rank from PREFIX, then nick. The library compares with `a < b` (#187). |
| 1610 | `batch_end` (chathistory) | Finds the /history or fill request by label (on the BATCH line or the parent batch via `client.state.batches`); each privmsg/notice to screen and Log; other lines to Log as events; "The server has no older messages in #c."; `logHistory.end(count)` | `params.type`, `params.params[0]`, `params.tags.label`, `params.tags.batch`, `params.messages[].command` (lowercase), `.params`, `.source.name`, `.tags` | `batch-end` with `batch.type` in `HISTORY_TYPES`; label from `batch.tags` or `batch.parent?.tags`; lines from `linesOf(batch)` or `historyMessages(batch)` | High: (a) commands are uppercase in the layer; this handler and `logRecorder.historyEvent` compare with lowercase "privmsg", "join"... and would silently drop everything. (b) `znc.in/playback` is now a history type: handle it here too, or its lines vanish (they are `history: true`, so the live handlers skip them). (c) Inner `draft/multiline` batches: the library lost their lines; the layer nests them. |
| 1690 | `isHistoryBatch` helper | Is a chat line inside a chathistory batch | `tags.batch`, `client.state.batches` | `ev.history` | Low. Today it is almost never true (the batch plugin holds those lines). In the layer it is true for every History line, so the skip now matters. |
| 1754 | `privmsg` | `onChat("message")`: route, DM rename, away reset, mention, echo merge, push, Log | `source.name`, `params.target`, `params.text`, tags | `view.type === "privmsg"` with no `ctcp` | Med: library drops any CTCP (text wrapped in `\x01`). Keep dropping non-ACTION CTCP. |
| 1755 | `ctcp_action` | `onChat("action")` | same | `view.ctcp?.command === "ACTION"`, text `view.ctcp.text` | Low. Fixes #172 (no closing `\x01`). Library drops an ACTION with empty text; keep or decide. |
| 1760 | `echo:privmsg` | `onChat("message")` for our own lines | same | same as privmsg; isSelf by casemapping (already) | Low. The library chose echo by exact-case nick; honk already compares with casemapping. |
| 1797-1798 | `notice`, `echo:notice` | `onNotice`: channel or *status, Log | `source.name`, `params.target`, `params.text`, tags | `view.type === "notice"` with no `ctcp` | Low. Library drops CTCP replies in NOTICE; keep. |
| 1800 | `whois_reply` | `whoisLines` to the reply target | `params` (WhoisInfo) | honk collects 311/312/313/317/319/301 per nick until 318 | Med: new code (gap list item 2). Library keys the buffer by exact-case nick. |
| 1810 | `raw:rpl_whoisuser` | Add nick to `pendingWhois` | `params[1]` | numeric 311, `args[0]` | Low |
| 1815 | `raw:rpl_endofwhois` | Remove nick from `pendingWhois` | `params[1]` | numeric 318 | Low |
| 1823 | `raw:rpl_away` | "x is away: y" once per text per buffer | `params[1]`, `params[2]` | numeric 301 | Low |
| 1845 | `raw:rpl_loggedin` | "Logged in to the account X." | `params[2]` | numeric 900, `args[1]` | Low. The layer reads 900 too, but only for itself; the line still reaches honk. |
| 1856 | `invite` | "x invited you to #c. Type /join #c to accept." | `source.name`, `params.channel` | `message` INVITE | Low. Today the library ignores `params.nick`, so with invite-notify honk says "invited you" for someone else's invite. Check `params[0]` is you. |
| 1876 | `raw:fail` | FAIL: MARKREAD once per connection to *status; CHATHISTORY picks the request by label or target, TARGETS fail, Log stops waiting | `params`, `tags.label` | `view.type === "standard-reply"`, level FAIL | Med: today a labeled FAIL inside a labeled-response batch is held and lost (#44). Now it arrives. |
| 1923 | `raw:markread` | `onReadMarker(target, time)` | `params` | `message` command MARKREAD | Med: exists only through the patch. Today skipped inside batches; now it arrives inside a labeled batch too (fine). |
| 1930-1939 | `warn`, `note` | describeStandardReply to the reply target | `params.command`, `params.description` | `view.type === "standard-reply"`, level WARN/NOTE | Low |

Not handled today and dropped by the library without a word: every reply not
in its ERRORS table and not listed above (#170), lines with an unknown
command (`raw:undefined`), all CTCP except ACTION, `account`, `away`,
`chghost`, `setname`, `mode` (except through the nicklist).

## 2. Method calls and state reads

### Construction and hooks

| Line | Today | Replacement | Risk |
|---|---|---|---|
| 1001-1016 | `new Client({ nick, username, realname, password, serverPassword, authMethod, ctcpReplies: all off, channels })` | `new Session({ host, port, tls, nick, username, realname, password: cfg.serverPassword, sasl: plain(username, cfg.password) or external, caps, autoRejoin, onBug, timeouts })` | High: the names cross over. Library `password` is the SASL or NickServ password and `serverPassword` is PASS. Session `password` is PASS. |
| 1013-1015 | `channels: channelsToJoin` (join_on_register joins at 001, all in one JOIN line) | `session.join(cfg.channels)` on the first `registered`; later reconnects use `autoRejoin` | Med: see section 5, rejoin. |
| 1020-1021, 314 | `connectAborts` WeakMap, AbortController per client | Delete. Session has one AbortController per attempt. | Low |
| 1034-1056 | `client.runtime = createNodeRuntime(signal, onLine, onLineError, onTooLong)` | Delete. Transport and framer are in the layer. Too-long notice needs gap G3. | Med |
| 1059-1073 | `client.state.caps.requested.push("draft/chathistory", "draft/event-playback", READ_MARKER_CAP)`, `logRecorder.requestCaps(...)` pushes `draft/message-redaction` | `caps` option. See the caps list in section 5. | High: the layer's `DEFAULT_CAPS` has no `draft/read-marker` and no `draft/message-redaction`, and adds 3 that honk never asked for. |
| 1077-1081, 491-519 | `beforeSend` via `hooks.hookCall("send")`: records each PRIVMSG part for echo matching | `const parts = session.say(target, text, { action })` | Low. Parts from `splitAction` carry `\x01ACTION ...\x01`; `sentPart` already reads that. |
| 1225 | `hooks.hookCall("emit")` | Delete (see section 1) | Low |
| 1099-1103 | `await client.connect(host, { port, tls })`, null -> scheduleReconnect | `session.connect()` | Med: Session retries by itself. Manager's own retry must go at the same time. |
| 317-324 | `safeDisconnect`: abort + `client.disconnect()` (used at 971, 1095, 1155, 2075) | `session.stop(why)` for user action; for "connection looks dead" a way to end the attempt and retry (gap G4) | Med |
| 1151 | `client.quit(reason)` | `session.stop(reason)` sends `QUIT :reason` when registered | Low |

### Sends

| Line | Today | Replacement | Risk |
|---|---|---|---|
| 305-311 | `requestMarkRead`: `client.send("MARKREAD", target[, timestamp=...])` | `session.send("MARKREAD", [target, ts], { lane: "background" })` | Low |
| 326-340 | `requestHistory`: `client.send([{label}], "CHATHISTORY", sub, target, anchor, limit)` | `session.send("CHATHISTORY", [...], { tags: label ? { label } : undefined, lane: "background" })` first; later `fetchHistory` | Med: see section 6 (#195) before moving to `request()`. Clamp with `clampLimit(limit, session.chathistoryLimit)` (#147). |
| 2652-2659 | `askMissedDms`: `CHATHISTORY TARGETS from to 50` | `session.send(...)` | Low |
| 697 | `delivery.probe(..., token => client.send("PING", token))` | `session.send("PING", [token])` | Med: G2 token clash |
| 1960-1961 | `client.action(target, text)` / `client.privmsg(target, text)` | `session.say(target, text, { action })` | Med: different split points (grapheme, keeps the space at the end of a part). `/me` is now split (#162). |
| 1975 | `delivery.track(..., token => client.send("PING", token))` | `session.send("PING", [token])` | High: G2 token clash, and G5: the 15 s delivery timer starts before the line leaves the paced queue. |
| 2197 | `client.nick(fallback)` (433/437 at login) | Delete. Registration sends the next NICK itself. | High: if both send, the server sees two NICKs. |
| 3318 | `client.join(...descriptions)` (one JOIN line, keys joined) | `session.join(channels.map(...))` (packed, TARGMAX, keys kept) | Low. Fixes #164 for /join too. |
| 3336 | `client.part(target, reason)` | `session.send("PART", reason ? [target, reason] : [target])` | Low |
| 3373 | `client.nick(args[0])` | `session.send("NICK", [nick])` | Med: Session.send returns false before 001. Today /nick works while connecting. |
| 3382, 3384 | `client.topic(ch, rest)`, `client.topic(ch)` | `session.send("TOPIC", ...)` | Low |
| 3392 | `client.whois(nick)` | `session.send("WHOIS", [nick])` | Low |
| 3400 | `client.send(rawCmd, ...rawParams)` (/raw, split on " ") | A raw write: `session.sendRaw(rest)` | High: `formatMessage` throws on a middle param that is empty, has a space or starts with ":". `/raw PRIVMSG #a :hi there` throws today's way of splitting. Gap G6. |

### `client.state` and the client map

| Line | Today | Replacement | Risk |
|---|---|---|---|
| 367 | `caps.enabled.has("labeled-response")` (historyLabel) | `session.caps.has(...)`. Note the layer labels only when `labeled-response` and `batch` are both on. | Low |
| 1471, 2641, 3406 | `caps.enabled.has("draft/chathistory")` | `session.caps.has(...)` | Low |
| 1973 | `caps.enabled.has("echo-message")` | `session.caps.has(...)` | Low |
| 2628, 2687 | `caps.enabled.has(READ_MARKER_CAP)` | `session.caps.has(...)` | Low |
| 2434 | LogHost `hasCap` | `sessions.get(id)?.caps.has(cap)` | Low |
| 1619 | `client.state.batches.get(parentRef)?.tags?.label` | `batch.parent?.tags.get("label")` | Low |
| 1693 | `client.state.batches.get(ref)?.type === "chathistory"` | `ev.history` | Low |
| 580 | `clients = new Map<string, Client>()` | `sessions = new Map<string, Session>()`, kept for the server's life | Med |
| 630, 696, 2062, 2178, 2436, 2624, 3162, 3213 | `this.clients.get(id)` as "connected or not" | `sessions.get(id)` and `session.state.kind === "registered"` | Med: today a client exists while connecting, so /join, /nick, /raw go out early (and fail on the server). |
| 1027, 1038, 1045, 1088, 1100, 1188-1190, 1327 | `clients.get(id) === client` stale checks, `isStale`, `live` | Delete. One `unsubscribe` when a Session is replaced or removed. | Low |

## 3. Library types, the runtime adapter, the patch

### Imports and mentions

| Where | What | Action |
|---|---|---|
| `src/irc/manager.ts:1` | `import { Client } from "irc-client-ts"` | Replace with `src/irc/protocol/` |
| `src/irc/runtime.ts:4` | `import type { Conn } from "irc-client-ts"` | Delete with `NodeSocketConn` |
| `src/irc/replies.test.ts:3` | imports `node_modules/irc-client-ts/dist/core/protocol.js` (PROTOCOL) | Delete that test (section 4) |
| `package.json:29, 38` | dependency and `patchedDependencies` | Remove |
| `bun.lock:10, 21, 64` | lock entries | `bun install` after removal |
| `patches/irc-client-ts@0.23.1.patch` | the patch | Delete |
| Comments: manager.ts 507, 1041, 1075, 1192, 1201, 1221, 1374, 1757, 1921, 2154, 2172, 3188; echo.ts:6, 19; ircLine.ts:3, 172; missed.ts:73; logRecorder.ts:75; runtime.ts 8, 38, 71, 87, 115, 235; replies.ts:11 | describe library behavior | Rewrite or delete with the code |

No library use in `dev/` or `scripts/`. `dev/fakeircd/server.ts` imports
`LineSplitter`, `parseLine`, `parseTimestampParam`, `timestampParam` from
`src/irc/ircLine.ts`, so `ircLine.ts` must stay (or fakeircd moves too).

### runtime.ts

| Part | What it does | After the switch |
|---|---|---|
| `NodeSocketConn` (98-188), `whenConnected`, `createNodeRuntime` (236-273), `sharedRuntime` | node:net/tls socket for the library; splits lines with `LineSplitter`; drops lines over 64 KiB; copies into the library's 4096-byte buffer (cause of #148); TLS `servername` always set (cause of #160) | Delete. The layer's transport and framer replace it. |
| `guardLines` (73-83) | Catch per line | Delete (Stream catches per listener) |
| `neverThrow` (90-98) | Callback that can't throw | Keep if reportBug still uses it |
| `describeLineError`, `describeEventError`, `describeError` (19-66) | "A bug in honk ..." texts | Keep `describeLineError` (build the line text with `formatMessage(msg)`); delete `describeEventError` |

### The patch: what depends on it

1. `MARKREAD` added to the library's command table, so `raw:markread` fires.
   Used only at manager.ts:1923. Without the patch the line would be
   `raw:undefined` and read markers from the server would never arrive.
   Replacement: the layer passes every command through; match
   `line.msg.command === "MARKREAD"`. Tests: `readMarker.test.ts`,
   `registration.test.ts:59`.
2. `CAP LS 302` sent before `NICK`/`USER` when there is no password.
   Checked by `registration.test.ts:43-57` (`CAP, PASS, NICK, USER` and
   `CAP, NICK, USER`). Replacement: `Registration.start()` sends
   `CAP LS 302`, then `PASS`, `NICK`, `USER` in every mode, SASL included.
   Note: with SASL the library sent NICK/USER only after 903; the layer
   sends them at once. ergo, soju and Solanum wait for CAP END, so this is
   fine.

## 4. Tests

The manager tests are end-to-end: real `IrcManager`, real TCP, `FakeIrcd`
from `dev/fakeircd/`. Most of them survive the switch unchanged. Three
global risks:

- **Pacing.** The layer's token bucket (burst 5, then 1 line per second)
  and window (10 lines) would make many tests time out (`until` waits 3 s).
  Example: `echo.test.ts:146` sends 8 lines plus 8 delivery PINGs. IrcManager
  needs an option that passes `rate: false` to each Session, for tests only.
- **Timeouts.** Liveness 60 s/30 s, register 60 s, stable 60 s: no test
  should wait for these, but any test that relied on the 15 s connect timer
  or the library's 30 s ping needs a fake clock (`Session` takes `clock`).
- **FakeIrcd must stay a fair server.** It answers PING, CAP LS 302, REQ,
  SASL PLAIN, CHATHISTORY, MARKREAD. The layer also sends `PING :honk-wN`
  window markers; FakeIrcd answers PING, so that works.

| Test file | Relies on | Needs a change? |
|---|---|---|
| `src/irc/runtime.test.ts:63, 89, 110` | `createNodeRuntime` feeding the library (`Conn.read`) | Delete (or move the too-long case to the framer tests) |
| `src/irc/runtime.test.ts:33, 51, 141-176` | `guardLines`, `describeLineError`, `describeEventError` | Keep the `describeLineError` tests; delete the rest with the code |
| `src/irc/replies.test.ts:16-23` | the library's PROTOCOL table does not know `NUMERICS_MISSING_FROM_LIBRARY` | Delete; replace with a test of honk's own numeric table |
| `src/irc/replies.test.ts:100-135` | `describeConnectionError` with library error messages ("ERROR: Ping timeout", "ERROR: SASL auth failed") | Change the input to the Session end reasons, keep the expected texts |
| `src/irc/serverReplies.test.ts:456` | monkeypatches `onRawLine` | Rewrite: patch honk's message listener |
| `src/irc/serverReplies.test.ts:480` | expects "...the privmsg:channel event..." | Rewrite: the text will name the line, as describeLineError does |
| `src/irc/serverReplies.test.ts:500` | adds a listener with `clients.get("alpha").on("raw:privmsg")` | Delete or rewrite for `session.subscribe` |
| `src/irc/serverReplies.test.ts:516` | monkeypatches `onRawLine` (5 reports at most) | Rewrite like 456 |
| `src/irc/serverReplies.test.ts:162` | one error line for a rejected SASL login, status "error" | Keep; map Session `fatal: sasl-failed` to the same text |
| `src/irc/serverReplies.test.ts:432, 440` | nick retry with "_" at login (433, 437) | Keep; needs the nick-retry event (gap G7) for the "Nick X is not available, trying Y..." line |
| `src/irc/serverReplies.test.ts:232-330` | History labels (`history-N`), FAIL matching | Keep while honk labels its own requests. If moved to `request()`, labels become `hN` and the matching code changes. |
| `src/irc/echo.test.ts:178` | "a line the library splits": parts joined with " " equal the input | Will break: `splitText` keeps the space at the end of the first part. Change the expectation. |
| `src/irc/echo.test.ts:203` | " ok" is sent without ":" so the echo is "ok" | Will break: the layer sends `: ok` (#183). Expect " ok". |
| `src/irc/echo.test.ts:129` | "brb " trimmed | Keeps passing: `handleInput` trims the end itself |
| `src/irc/echo.test.ts:12-74` | EchoTracker unit tests | No change |
| `src/irc/missed.test.ts:85` | `command` undefined, the library's shape for CHATHISTORY lines | Harmless; update the comment or add an uppercase case |
| `src/irc/registration.test.ts:43-57` | CAP first (patch) | Should pass as is |
| `src/irc/registration.test.ts:71` | a server that answers 421 to CAP still registers | Should pass: Registration handles 421 CAP without SASL |
| `src/irc/casemapping.test.ts` | CASEMAPPING from 005, reset per connection | Should pass if the 005 handler reads the Session's Isupport |
| `src/irc/multiserver.test.ts` | /join on another server, failed join text, /disconnect and /connect by name | Should pass |
| `src/irc/readMarker.test.ts`, `readMarkerTracker.test.ts` | MARKREAD in and out | Should pass once MARKREAD is matched by command |
| `src/irc/replay.test.ts` | History batches, msgid, replays | Should pass; check the uppercase commands in the batch handler |
| `src/log/logging.test.ts` | Log over FakeIrcd: events in history, fills, Sync marker | High: the lowercase command names in `logRecorder.historyEvent` must change, and the Sync marker must ignore History lines. These tests will catch both. |
| `src/irc/demo.test.ts`, `src/irc/demo.ts` | no client at all (demo servers answer locally) | No change |
| `src/App.test.tsx` | `new IrcManager()` without connecting | No change |
| `dev/fakeircd/fakeircd.test.ts` | the fake server alone | No change |
| `src/irc/delivery.test.ts`, `netwatch.test.ts`, `names.test.ts`, `ircLine.test.ts` | units | No change, unless delivery's token prefix changes (G2) |

## 5. Behaviors honk builds around the library

| Behavior | Today (where) | Verdict | Notes |
|---|---|---|---|
| Nick retry at login | `onNumeric` 2180-2199, `NICK_RETRY_ERRORS` 122, `nickCollisionTries`; sends `NICK goose_` | Move to layer (Registration.onNickTaken) | The layer adds 436, stops after the 3rd retry (#166). Manager keeps only the status line, from an event (G7). |
| Reconnect and backoff | `computeBackoffMs` 233, `scheduleReconnect` 1106, `attempts`, `reconnectTimer` | Move to layer (Session.end, backoff) | Same formula: 2 s x 2^(n-1), max 60 s, +-25%. Attempt numbers differ (see section 7). |
| Stable reset | `stableTimer` 1324-1330 (10 s) | Move to layer (60 s) | Behavior change: backoff resets later. |
| Connect timer | `connectTimer` 1087-1097: 15 s for connect and register together | Move to layer (15 s connect, 60 s register) | Text change, see section 7. |
| Liveness PING | library `ping_timeout` plugin: PING after 30 s silence, dead after 30 s more, error "ERROR: Ping timeout" | Move to layer (`tick`: 60 s, then 30 s) | Dead link found after 90 s instead of 60 s. Token clash G2. |
| Wake from sleep | `startWakeWatcher` 641, `handleSystemWake` 655 | Keep in manager | Calls `session.connect()`. |
| Network change | `netwatch.ts`, `handleNetworkChange` 682 | Keep in manager | Waiting server: `session.connect()`. Connected server: today `delivery.probe`; could become a Session "ping now" (optional). |
| Delivery PING after each line | `delivery.ts`, `pushSent` 1975, `pong` 1288, `showNumericReply` 2126 (`reject`) | Keep for now | The plan says the window's marker PONG replaces it, but the prototype has no API to confirm one line (G5). Needed anyway behind ZNC. Fix G2 first. |
| Echo matching | `echo.ts`, `onChat` 1721-1728, `applyEcho` | Keep | Parts now come from `say()`. Labels later, not in the switch. |
| Name keys and casemapping | `names.ts` (`nameKey`, `sameNick`, `parseCasemapping`) | Keep in honk | Do not use the layer's `Isupport.fold` or `ctx.fold` for keys: it folds rfc1459 `~` to `^` (honk folds `^` to `~`, and keys are stored, ADR 0002), and rfc8265 only lowercases. Use `ctx.casemapping` to pick honk's mapping. |
| User list | library `names` + `nicklist` plugins | Write in honk (manager or a new module) | Map keyed by nameKey, nick -> channels index for QUIT/NICK (the 17 s netsplit). Use `parseModes` from the layer for MODE. Strip `!user@host` (userhost-in-names). |
| WHOIS collection | library `whois` plugin | Write in honk | Small: 311/312/313/317/319/301 per nick until 318 -> `WhoisInfo`. |
| MOTD collection | library `motd` plugin | Write in honk | 375 resets, 372 adds `params[1]`, 376 shows; 422 shows nothing. |
| Numeric names | library PROTOCOL table + `NUMERICS_MISSING_FROM_LIBRARY` | Write in honk (`replies.ts`) | One table code -> name, and the set of numerics that `error_reply` covered. |
| CAP handling | library `cap` plugin + `caps.requested.push` at 1059-1073 and `logRecorder.requestCaps` | Move to layer | Pass `caps` = today's list (below). |
| SASL | library `registration` plugin (PLAIN with `btoa`, EXTERNAL, 15 s timeout) | Move to layer | Fixes #159, #151. EXTERNAL needs a cert (#157), as today. |
| NickServ | library `tryNickServ` sends identify before 001 (#152) | Keep in manager, new code | Send `PRIVMSG NickServ :identify user pass` after `registered`; the plan says wait for 900 (10 s at most) before autojoin. The layer has no NickServ mode. |
| Server password | library `pass` | Move to layer (`password` option) | Name swap, see section 2. |
| Rejoin | `channelsToJoin` and `skipJoin` 976-987 (open channels plus config, not on a bouncer after the first connect) | Move to layer (`autoRejoin`, `Channels`, `isBouncer`) | Manager joins `cfg.channels` once, on the first `registered` of the Session. Do not also rejoin open buffers, or each channel gets two JOINs. Small change: a config channel that failed once is not retried on each reconnect. Fixes #165, #164. |
| `clients.get(id) === client` | about 10 places (section 2) | Delete | One Session per server; unsubscribe on replace. |
| Emit guard | `hookCall("emit")` 1225 | Delete | Stream catches per listener. Keep a try/catch inside honk's listener for the report text. |
| Line splitter and 64 KiB limit | `runtime.ts`, `ircLine.LineSplitter` | Move to layer (framer, also 64 KiB) | Needs its own event for the notice text (G3). Keep `LineSplitter` for fakeircd. |
| CTCP auto replies | turned off in `new Client` (1012) | Layer never answers CTCP | Nothing to do. Keep dropping CTCP other than ACTION in the chat handler. |
| Fatal error words | `isFatalErrorMessage` 209, `tlsCertErrorCode` 201 | Move to layer (`Fatal`, `BAN_TEXT`, `isCertError`) | Map `Fatal.code` to honk texts. |
| Tags of library payloads | `tagsOf` (ircLine.ts:172), `chatTags` WeakMap | Delete | Tags are a `ReadonlyMap`. LogRecorder takes `Record` tags today (`ChatInput.tags`, `event(..., msg)` via `tagsOf`): add one helper `tagsRecord(msg.tags)` or change LogRecorder to the Map. |

Caps list. Today honk asks for (library plugins plus honk):
`cap-notify batch extended-join setname chghost invite-notify
labeled-response message-tags account-notify echo-message userhost-in-names
draft/bot-mode bot-mode account-tag multi-prefix away-notify server-time
draft/chathistory draft/event-playback draft/read-marker
draft/message-redaction`, plus `sasl` with SASL.

The layer's `DEFAULT_CAPS` differs: it lacks `draft/read-marker`,
`draft/message-redaction`, `draft/bot-mode`, `bot-mode`, and adds
`standard-replies`, `draft/multiline`, `soju.im/bouncer-networks`. For the
switch, pass today's list plus `standard-replies`. Leave out
`draft/multiline` until honk shows a multiline message as one line (#110),
and `soju.im/bouncer-networks` until honk uses it (it changes what soju
sends).

## 6. Recent commits that must survive

| Commit | What it changed | What it relies on from the library | What the switch must keep |
|---|---|---|---|
| #195 aa6e8ba (/history skips lines of the second where the screen begins) | `/history` asks `BEFORE timestamp=<oldest + PAGE_OVERLAP_MS>` with `asked = limit + replays`; history lines go before `beforeLineId`; "no older messages" only when no new line and `lines < asked` | `batch_end` payload: flat `messages`, lowercase `command`, label on the BATCH tags or the parent batch (`client.state.batches`) | The same anchor and counts. Count only PRIVMSG/NOTICE. Note: #195 does not use `msgid=` references; nothing in `src/` sends `msgid=`. The plan's line "Use msgid= references... (#182, fixed in honk by #195; the new layer must keep it)" is wrong: #182 was fixed with a timestamp plus 1 ms overlap. If `fetchHistory`/`clampLimit` lowers the limit, `asked` must be the clamped number, or a full short page of Replays says "no older messages" by mistake. |
| #196 49c03d9 (own join once at the top of a channel) | Own JOIN line has `isSelf`, msgid and server time; text `selfJoinText` | Tags of the JOIN via the `raw:join` -> `join` WeakMap link | Read `line.msg.tags` and `line.time`; keep `selfJoinText` and `isSelf: true`. Treat a `replayed` JOIN (bouncer) carefully: it must still match the Log's line. |
| #197 0cb4688 (memory in a busy channel) | `--production` build flag | Nothing | Nothing in the switch. |
| #168 5e34340 (reconnect log gap) | logSync pages overlap by 1 ms; `page.lines` and `page.times` | `logHistory.end(batch.params.messages.length)`: count of all lines in the batch; times from tags | `end(count)` with every line of the batch (use `linesOf`). Times: `line.time` only when `timeFromServer`. |
| #136 feac38f (log after a crash, pid reuse) | Log file lock | Nothing | Nothing. |
| #135 2cfa7b2 (server clock far ahead) | `raw` handler ignores a time `tooFarAhead` | `raw` does not fire for batched lines | Keep `tooFarAhead`, and keep History lines out of `newestServerTime`. |
| #132 9f8f27b (log lines kept in memory while locked or full) | Log buffering | Nothing | Nothing. |

## 7. User-visible texts that come from library events

All go to *status unless noted. Keep each text identical unless the fix says
otherwise.

| manager.ts line | Text | Source today | Source after | Same? |
|---|---|---|---|---|
| 997 | `Connecting to <host>:<port> (TLS\|no TLS) as <nick>...` | connectServer | `state connecting` (has host, port, tls) | Yes. Note: after an STS upgrade the port and TLS change. |
| 1298 | `Logging in...` | `connected` | `state registering` | Yes |
| 1338 | `Connected to <host>:<port> (<TLS>) as <nick>.` | `register` | `registered` | Yes |
| 1344 | `Reconnected.` (each DM) | `register` on a reconnect | `registered` with `hasEverConnected` | Yes |
| 1420 / 1422 | `Connection lost.` / `Connection lost. Reconnecting...` (each buffer) | `disconnected` | `state waiting` after `registered` | Yes |
| 1127 | `Reconnecting in <s>s (attempt <n>)...` | scheduleReconnect | `state waiting` (`retryAt`, `attempt`) | No: the layer counts the first try as attempt 1, so the first retry says "attempt 2". Show `attempt - 1`. |
| 1092 | `Connection timed out after 15s.` (error) | connectTimer | `state waiting`, why "connect timed out after 15 s" | Yes for connect. A register timeout (60 s) needs a new text. |
| 1251 | describeConnectionError: `<host:port> refused the connection. Check the host and port.`, `Could not find the host <host>. Check the name and your network.`, `<host:port> did not answer.`, `Can't reach <host:port>. Check your network.`, `<host:port> closed the connection.`, `Connection problem with <host:port>: <reason>.` | `error` with `err.code` | `state waiting` | Only with G1 (the error code). |
| 1251 | `The server stopped answering (ping timeout).` | `error` "ERROR: Ping timeout" | `waiting`, why "ping timeout: ..." | Yes, by mapping |
| 1251 | `The server closed the connection: <reason>.` | `error` "ERROR: ..." from a server ERROR line | `waiting`, why "server said: ..." | Yes, by mapping |
| 1251 | `Login failed: the server rejected the account name or password. honk stopped reconnecting. Check the account and password in your config, then type /connect.` | `error` "ERROR: SASL auth failed" | `stopped`, `fatal.code === "sasl-failed"` | Yes, by mapping. New fatal kinds (sasl-unavailable #151, nick-refused #166, banned #181, password-refused, 432) need new texts. |
| 1251 | describeCertError: `The TLS certificate of <host:port> was rejected: <reason>. honk stopped reconnecting...` | `error` with a cert code | `stopped`, `fatal.code === "tls-failed"` | Only with G1. |
| 1251 | `... honk stopped reconnecting. Type /connect to try again.` (fatal suffix) | `error` + `isFatalErrorMessage` | `stopped` with `fatal` | Yes, by mapping |
| 1052 | `The server sent a line longer than 65536 bytes. honk dropped it, and drops any more like it.` (once) | runtime `onTooLong` | framer too-long | Only with G3; today the layer calls it a bug. |
| 1029 + runtime.ts:31 | `A bug in honk: it could not handle this line from the server (<reason>, at <frame>): <line>` | `reportBug(describeLineError)` | honk's listener try/catch | Yes, if the line is rebuilt with `formatMessage` |
| runtime.ts:47 | `A bug in honk: it could not handle the <event> event (...)` | emit guard | gone | No: becomes the line form above (test 480 changes) |
| 1163 / 1165 | `Disconnected.` / `Disconnected. Type /connect to reconnect.` | disconnectServer | same | Yes |
| 669 / 692 | `The computer woke from sleep. Reconnecting...` / `The network changed. Reconnecting now...` | manager | same | Yes |
| 2070 | `No reply from the server in 15s. The connection looks dead.` (error) | delivery timeout | same | Yes, if G5 does not make it fire falsely |
| 2195 | `Nick <nick> is not available, trying <nick_>...` | `error_reply` 433/437 | nick-retry event (G7) | Yes, with G7 |
| 1430 | each MOTD line | `motd_reply` | honk's MOTD collection | Yes |
| 1543 | `You are now known as <nick>` | `nick` | view nick | Yes |
| 1465 / 1478 | `You joined <#c>` / `<nick> joined <#c>` (channel) | `join` | view join | Yes |
| 1494 | `<nick> left <#c> (<why>)` (channel) | `part` | view part | Yes |
| 1504 | `<nick> quit (<why>)` (channels) | `quit` | view quit | Yes |
| 1522 / 1529 | `You were kicked from <#c> by <by> (<why>)` / `<nick> was kicked by <by> (<why>)` | `kick` | view kick | Yes |
| 1550, 1561 | `<old> is now known as <new>` (channels, DM) | `nick` | view nick | Yes |
| 1577 | `Topic: <topic>` (channel) | `topic_reply` | numeric 332 | Yes |
| 1596 | `<who> changed the topic to: <topic>` / `<who> cleared the topic` | `topic` | TOPIC | Text yes; the topic keeps trailing spaces now (#183) |
| 1683 | `The server has no older messages in <#c>.` | chathistory `batch_end` | `batch-end` | Yes (see #195 note) |
| 1804 | WHOIS lines (`<nick> is <user@host> (<real>)`, `is in`, `is on`, `has been idle`, `is away:`, `No details about <nick>.`) | `whois_reply` | honk's WHOIS collection | Yes, if the fields match the plugin (channels split on " ", idle as an integer) |
| 1840 | `<nick> is away: <text>` / `<nick> is away.` | `raw:rpl_away` | numeric 301 | Yes |
| 1852 | `Logged in to the account <account>.` | `raw:rpl_loggedin` | numeric 900 | Yes |
| 1863 | `<by> invited you to <#c>. Type /join <#c> to accept.` | `invite` | INVITE | Yes (and only for you) |
| 1915 | describeStandardReply for FAIL (`Could not load history: ...`, `Could not save your read position: ...`) | `raw:fail` | view standard-reply | Yes |
| 1936 | describeStandardReply for WARN/NOTE | `warn`, `note` | view standard-reply | Yes |
| 2139, 2150 | describeErrorReply texts, and `<server>: <text>` in the buffer you are in | `error_reply`, onRawLine | view numeric + honk table | Yes, with the same numeric set |
| 2211 | `<#old> forwards to <#new>, so you are joining <#new> instead.` | onRawLine 470 | numeric 470 | Yes |

## 8. Gaps in the layer to close before the switch

These are small, but the switch can't keep today's behavior without them.
Each one is a `refactor`/`test` change in `src/irc/protocol/`.

- **G1. Keep the error cause.** `waiting` and `stopped` carry only `why`.
  Add the error `code` (or the Error) so honk can still say "refused the
  connection" and name the certificate problem.
- **G2. Liveness PING token.** `PING :honk-<now>` collides with delivery.ts
  (`honk-<seq>`). Use another prefix in the layer (such as `honk-live-`), or
  change delivery's.
- **G3. Too-long line event.** The framer reports it through `onBug`. honk
  shows its own text, once per connection.
- **G4. End the current attempt and retry.** For "the connection looks dead"
  (delivery timeout) honk needs `session.reconnect(why)` that goes to
  `waiting` with backoff, not `connect()` (which resets the failure count)
  and not `stop()`.
- **G5. Delivery timing.** The delivery timer starts when honk calls
  `track`, but the line and its PING can wait in the paced queue. A 10-line
  paste (`MAX_PASTE_LINES`) plus 10 PINGs is about 15 s at 1 line per
  second, the same as `DELIVERY_TIMEOUT_MS`. Either start the timer when the
  PING is written (a write callback from SendQueue), or send delivery PINGs
  on the immediate lane right after their line, or replace them with the
  window marker PONG.
- **G6. Raw send.** `/raw` needs to write a whole line, because
  `formatMessage` throws on middle params with a space or ":".
- **G7. Nick-retry event.** Today only a trace. honk prints a line for each
  retry.
- **G8. Test option.** A way to turn pacing off from `IrcManager` for tests.

Not gaps, but choices for honk: initial channels (manager joins), NickServ
(manager), MARKREAD (no layer support needed).

## 9. Proposed order

Each step keeps `bun test` green, and each is small enough to review alone.
Steps 1 to 3 change no behavior.

1. **Layer gaps** (G1 to G8) in `src/irc/protocol/`, with tests. `refactor`
   and `test` commits.
2. **Library-free helpers in honk.** One numeric table in `replies.ts`
   (code -> name, and the error set that `error_reply` covered, plus the 9
   extra numerics); `logRecorder.historyEvent` and the batch handler compare
   commands without case; `tagsRecord(tags)` that accepts a Map or a Record;
   `logRecorder.redact` takes a parsed message. Replace
   `replies.test.ts:16-23` with a test of the new table. `refactor`.
3. **honk's own user list, WHOIS and MOTD collectors** as plain modules with
   unit tests (input: parsed lines; output: `NickEntry[]`, `WhoisInfo`,
   `string[]`). Not wired yet. Match the library's sort order first, so the
   switch does not change the screen (fix #187 later, on purpose).
   `refactor` and `test`.
4. **The adapter.** `src/irc/legacyClient.ts`: a thin class with the old
   event names on top of one Session per connect attempt. `on(event)`,
   `state.caps.enabled`, `state.batches` (empty), `send`, `join`, `part`,
   `privmsg`, `action`, `nick`, `topic`, `whois`, `quit`, `connect`,
   `disconnect`. It builds the old payloads from `message` events (with the
   step 2 and 3 modules for `nicklist`, `whois_reply`, `motd_reply`,
   `error_reply`), and maps Session states to `connected`, `register`,
   `error` and `disconnected`. To keep manager's own reconnect in charge for
   now, the shim calls `session.stop()` at the first `waiting`, and maps the
   reason to an Error with the old message and code (G1). Then:
   `new Client` -> `new LegacyClient`; delete `createNodeRuntime`,
   `NodeSocketConn`, `onRawLine` numerics, the emit hook, `beforeSend`;
   remove the dependency, the patch and the lock entries. Update the tests
   listed in section 4. This is the one user-visible step: one pull request
   with a `BEGIN_COMMIT_OVERRIDE` block for the fixes it brings (section 10,
   group A).
5. **Remove the shim, one family at a time.** Each step adds cases to one
   `onEvent(ev: ProtocolEvent)` in manager.ts and deletes the shim's events
   for that family. `refactor` unless noted.
   1. Chat: `privmsg`, `ctcp_action`, `echo:privmsg`, `notice`,
      `echo:notice` -> view privmsg/notice. Use `ev.history` to skip History
      lines. (#172 is fixed here; it is user-visible, so give it its own
      `fix:` pull request, or list it in step 4's override block if it lands
      there.)
   2. Membership: `join`, `part`, `quit`, `kick`, `nick`, `nicklist` -> view
      kinds and honk's user list; delete `priorChannels`, `channelsWithNick`
      scans. (`perf:` for the netsplit freeze.)
   3. Replies: `error_reply`, `raw:rpl_*`, `whois_reply`, `motd_reply`,
      `topic_reply`, `topic`, `invite`, `raw:fail`, `warn`, `note`,
      `raw:markread`, `isupport:*`, end of MOTD -> view numeric,
      standard-reply, `ready`, `session.isupport`.
   4. Batches: `batch_end` -> `batch-end`, including `znc.in/playback` as
      History. Then `clampLimit` for CHATHISTORY (`fix:` #147).
   5. Lifecycle: `connected`, `register`, `error`, `disconnected` -> Session
      states. One Session per server for its life. Delete
      `scheduleReconnect`, `computeBackoffMs`, the three timers,
      `connectAborts`, `isStale`; turn on `autoRejoin`; join `cfg.channels`
      once. `fix:` pull request for #165 (key kept on rejoin), with the
      text changes (attempt number, register timeout) checked.
   6. Delete the shim, `tagsOf`, `runtime.ts` leftovers, and the comments
      that name the library.
6. **NickServ** after 001 with the 900 wait: its own `fix:` pull request
   (#152).
7. **Later, not part of the switch:** splitting `manager.ts` into modules (ADR 0005; the reducer was not taken), `request()`
   for History (after the #195 checks in section 6), labels for echo and
   delivery, #170 (show unknown replies), #113, #187.

Why the shim first: step 4 moves every line through the new read path,
registration and send path at once, while the 2800 lines of handlers stay
as they are. Each later step is a mechanical move that the existing
end-to-end tests check.

Step 4 is the riskiest step. If it is too big, split it: 4a the shim with
the library still installed (behind a flag in tests), 4b the removal.

## 10. Issues the switch fixes by itself

Checked against "Issues this fixes or unblocks" in
`docs/research/protocol-layer.md`. An issue is listed here only when the code
path that causes it is named, and that path is gone after the switch.

### Group A: fixed in step 4 (the read path, registration and send path)

| Issue | Code path that causes it today | Why the switch fixes it |
|---|---|---|
| #160 TLS to an IP address | `runtime.ts:249` sets `servername: opts.hostname` always; Bun throws for an IP | Layer transport sets `servername` only when `net.isIP(host) === 0` |
| #148 accented letters become two boxes | `NodeSocketConn.read` copies into the library's 4096-byte buffer; `core/client.js read()` calls `decoder.decode(bytes)` without `stream: true` | Framer cuts on bytes and decodes whole lines |
| #184 Latin-1 shows replacement characters | Library `TextDecoder` is UTF-8 only | `decodeLine` falls back to windows-1252 |
| #183 a leading space is lost (sending part) | Library `send()` adds ":" only when the text has a space after index 0, and trims the whole line | `formatMessage` adds ":" for any space. The topic-clear part also needs a honk command change: `/topic` with no text asks for the topic (3378-3386). Partly fixed. |
| #149 lines in unknown batches are lost | Library batch plugin holds every `raw:*` line with a `batch` tag; honk handles only chathistory and TARGETS batch ends | The stream never holds a line; netsplit and other unknown batches arrive live. Needs `znc.in/playback` handled at batch end (step 5.4), or ZNC playback is skipped as History. |
| #44 failed /history in a labeled batch shows no error | The FAIL line has a `batch` tag (the labeled-response batch), so the batch plugin holds it and `raw:fail` never fires | FAIL arrives live; manager.ts:1876 logic sees it |
| #167 a batch never closed hides lines and grows memory | `client.state.batches` has no limit and no timeout | Stream limits: 60 s idle, 10000 lines, 64 open |
| #100 a refused message marks an earlier one not sent | `runtime.ts` calls `onRawLine` for a whole socket read before the library handles it, so a 486/716 numeric reaches `delivery.reject` (2127) before the PONG for an earlier line in the same read | One ordered stream; the PONG is handled first |
| #179 one refused cap means no caps | Library `cap` plugin sends all caps in one REQ and on NAK sends CAP END | Registration asks again one cap per line |
| #156 cap values thrown away | Library `cap` plugin: `cap.split("=")[0]` | `Caps.offered` keeps values (used for the SASL mechanism check) |
| #151 loop on "Connection timed out" with a password and no SASL | Library waits for `sasl` in a CAP line forever; honk's 15 s `connectTimer` (1087) fires first and schedules a reconnect | Registration stops with `sasl-unavailable` after LS |
| #159 non-ASCII SASL password | Library `registration.js`: `btoa(...)` throws on non-Latin-1 | `sasl.ts` encodes UTF-8 with `Buffer` |
| #166 reconnect loop when the nick is refused | `onNumeric` stops retrying after 3, then the 15 s `connectTimer` reconnects, forever | Registration stops with `nick-refused` after the 3rd retry; 432 stops at once |
| #181 a banned user keeps reconnecting | `isFatalErrorMessage` (209) misses "You have been banned" (ergo) and 465 | `BAN_TEXT` and 465 (also after 001) stop the Session |
| #162 a long /me is cut | `client.action` -> `client.ctcp` -> `send("PRIVMSG")`; `message_split` hooks only `client.privmsg` | `say(..., { action: true })` splits and wraps each part |
| #163 flood disconnect on paste | No pacing: the `antiflood` plugin is off without `floodDelay` | Token bucket plus window |
| #164 wrong channel after a reconnect | `join_on_register` and `/join` (3318) send all channels in one JOIN line | `packJoin`: 510 bytes and TARGMAX per line |
| #188 `Example\x20Network` | Library `isupport` plugin stores the raw value | `unescapeIsupportValue` |

### Group B: fixed in a later step, by a small manager change the layer makes easy

| Issue | Step | Code path |
|---|---|---|
| #172 action without closing `\x01` | 5.1 | Library `isCtcp` requires a closing `\x01`, so the line shows as "ACTION waves"; `view.parseCtcp` does not require it |
| #147 CHATHISTORY page cap | 5.4 | `requestHistory` (326) sends the asked limit; use `clampLimit` with `session.chathistoryLimit` |
| #165 key lost on rejoin | 5.5 | `channelsToJoin` (985) is names only; `Channels` keeps keys from `join()` and MODE +k |
| #152 NickServ never logs in | 6 | Library sends identify on "connected", before 001 (451). The layer has no NickServ, so this is new manager code, not "by itself". |

### Listed in the plan, but not fixed by the switch alone

- **#170** (replies honk does not know are dropped): needs a default branch
  in honk that shows any numeric honk does not handle. The layer gives every
  numeric a `view`, but nothing shows it by itself.
- **#113** (show redacted lines): REDACT goes to the Log only (2160). The
  switch does not change the screen.
- **#187** (capital letters sort first): the library sorts with `a < b`.
  honk's own user list must sort with CASEMAPPING; step 3 copies the old
  order on purpose.
- **#158, #153, #157, #180, #110, #177, #134, #178, #150, #51**: unblocked,
  not fixed. #158 needs an `StsStore` passed to Session.

### Also changed by the switch, with no issue number

- Netsplit freeze (17 s for 2000 QUITs): the nicklist plugin goes away in
  step 4, and the `channelsWithNick` scan in step 5.2.
- INVITE with invite-notify says "invited you" for someone else's invite
  (1856 ignores the invited nick). Fixed if step 5.3 checks it.
- History lines inside an inner `draft/multiline` batch were lost; now they
  arrive (shown as separate lines until #110).
