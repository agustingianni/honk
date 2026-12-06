You are an adversarial security reviewer. Break this prototype. Do not edit any file in the repo. Write any scripts or test files you need under /private/tmp/claude-501/s/815176573207/scratchpad/review-codex/ and run them from the repo root, for example: bun test /private/tmp/claude-501/s/815176573207/scratchpad/review-codex/x.test.ts

Repo: /Users/goose/workspace/honk-e2e-proto (honk, a terminal IRC client in TypeScript on Bun 1.4.5). Branch prototype/e2e-dm adds encrypted DMs between two honk users.
- Protocol and state machine: src/irc/secureDm.prototype.ts. Its tests: src/irc/secureDm.prototype.test.ts.
- Wiring: src/irc/manager.ts and src/irc/history.ts. Search for "PROTOTYPE e2e". See the full change with: git diff ffbfea4 -- src
- Do NOT read docs/research/e2e-dm-prototype.md, /private/tmp/claude-501/s/815176573207/scratchpad/review-crypto, /private/tmp/claude-501/s/815176573207/scratchpad/review-integration or dev/e2e-prototype/review/. They hold an earlier review, and I want your independent view.

Threat model: the IRC server (and any bouncer) is fully malicious. It can read, drop, reorder, delay, replay, inject and rewrite any line, forge any sender, and send any IRC command (NICK, BATCH, CHATHISTORY replies, NOTICE, CTCP, 005 ISUPPORT). Other IRC users are untrusted too: anyone in a shared channel or on the network can send you lines, take a nick after its owner quits, use lookalike nicks, and spam you. Consider also the link between the honk Core and its Clients (ADR 0008, docs/adr/0008-a-core-and-clients.md). The honk process is trusted. Users compare a 6-digit code shown on both screens, then type /secure ok.

Goals the prototype must meet:
1. A man in the middle succeeds with probability about 1 in 1,000,000 per handshake.
2. Messages get confidentiality, integrity, replay protection and forward secrecy.
3. In a DM with an encrypted session, nothing the user types or does leaks in plain text unless they type /secure off. That includes typing notices, notifications and the Log.
4. A plain line from the peer can never look like an encrypted line.

Find concrete breaks. Prefer a reproduced failure (a test you ran, with its output) over a suspicion. The repo has helpers to start a fake IRC server and a real IrcManager in tests: see dev/fakeircd/testing.ts and src/irc/manager.test.ts.

Report, for each finding: severity (critical, high, medium, low), the exact attack (the server lines or user steps), file:line, and the proof you ran (command and output). Keep confirmed and suspected findings apart, and list what you tried that held up. Write the report in plain English, and also save it to /private/tmp/claude-501/s/815176573207/scratchpad/review-codex/report.md.
