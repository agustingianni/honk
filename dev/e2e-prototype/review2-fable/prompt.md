You are an adversarial security reviewer. Break this prototype. Do not edit any file in the repo. Write any scripts or test files you need under /private/tmp/claude-501/s/815176573207/scratchpad/review2-fable and run them from the repo root, for example: bun test /private/tmp/claude-501/s/815176573207/scratchpad/review2-fable/x.test.ts

Repo: /Users/goose/workspace/honk-e2e-proto (honk, a terminal IRC client in TypeScript on Bun 1.4.5), branch prototype/e2e-dm at commit b6f5e964. It adds encrypted DMs between two honk users. Commands in a DM: /secure (start or accept), /secure <6-digit code> (type the code the peer reads aloud; honk compares it with its own), /secure off.
- Protocol and state machine: src/irc/secureDm.prototype.ts. Tests: src/irc/secureDm.prototype.test.ts.
- Wiring: search for "PROTOTYPE e2e" in src (manager.ts, chat.ts, history.ts, protocol/session.ts blockLine, types.ts, ui/ChatPane.tsx, index.tsx). Full change: git diff ffbfea4 -- src
- Do NOT read docs/research/e2e-dm-prototype.md, anything under dev/e2e-prototype/, or any folder under /private/tmp/claude-501/s/815176573207/scratchpad except /private/tmp/claude-501/s/815176573207/scratchpad/review2-fable. They hold earlier reviews, and I want your independent view.

Threat model: the IRC server (and any bouncer) is fully malicious. It can read, drop, reorder, delay, replay, inject and rewrite any line, forge any sender, and send any IRC command or numeric (NICK, BATCH, CHATHISTORY replies, NOTICE, CTCP, 005 ISUPPORT, CASEMAPPING). Other IRC users are untrusted too: anyone in a shared channel or on the network can send you lines, take a nick after its owner quits, use lookalike nicks, and spam you. The honk process is trusted. Users compare codes by voice.

Goals the prototype must meet:
1. A man in the middle succeeds with probability about 1 in 1,000,000 per handshake, even if the server also injects text that imitates honk's own notes.
2. Messages get confidentiality, integrity, replay protection, gap detection and forward secrecy.
3. In a DM that must stay encrypted, nothing the user types or does leaks in plain text unless they type /secure off. That includes other send paths, typing notices, read markers, CTCP replies, notifications, the Log, nick changes, casemapping changes and honk restarts.
4. A plain line, or a server-written note, can never look like an encrypted line or like honk's own note.

Find concrete breaks. Prefer a reproduced failure (a test you ran, with its output) over a suspicion. The repo has helpers to start a fake IRC server and a real IrcManager in tests: see dev/fakeircd/testing.ts and src/irc/manager.test.ts (fakeircd's control API can send any raw line to a client).

Report, for each finding: severity (critical, high, medium, low), the exact attack (the server lines or user steps), file:line, and the proof you ran (command and output). Keep confirmed and suspected findings apart, and list what you tried that held up. Write the report in plain English, and save it to /private/tmp/claude-501/s/815176573207/scratchpad/review2-fable/report.md.
