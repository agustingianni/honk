# honk speaks IRC with its own protocol layer, not a library

honk replaces irc-client-ts with its own module in `src/irc/protocol/`. 17
open issues came from the library's core: the reader, the writer, the command
table, batches and login. It dropped every **Line** it did not know, decoded
UTF-8 per 4 KB read, threw away capability values, and froze honk for 17 s on
a netsplit of 2000 users. honk had already grown its own parser, splitter and
a raw-line hook around it, and used only about 33 of its events.

The module has six layers, each tested alone: a transport, a read path that
cuts lines on bytes and decodes each line as UTF-8 or windows-1252, one ordered
stream that never holds a Line back, a pure registration state machine, a
session supervisor with one AbortController per attempt, and a send path with
a token bucket plus a window of unconfirmed lines.

## Considered options

- **Patch the library.** The patch would have become a fork of compiled
  JavaScript, with no types and no tests.
- **Another library.** Every one that was read loses lines in batches
  (irc-framework, irc-go), or ends the connection on a line it cannot parse
  (girc).

## Consequences

- Every rule is backed by a transcript from a real server: ergo, InspIRCd,
  UnrealIRCd, Solanum with Atheme services, soju and ZNC in a local Docker lab
  (`dev/lab/`), and a short session on Libera.Chat. A rule that only a spec
  asks for, and no server needs, is left out until a server needs it.
- Details and sources: `docs/research/protocol-layer.md`.

## Choices made without the owner, to confirm

These were open questions in the plan. Each one took the plan's
recommendation, and each is easy to reverse:

- A 432 at login for the configured nick stops honk with the server's
  reason. honk does not shorten that nick. With `altNicks` set (#364), honk
  first tries each of them, since some servers, such as UnrealIRCd, send 432
  for a nick held for services. It still makes up no nick from the refused
  one, and stops when the alternatives run out. A 432 for a retry nick such as
  "goose_" means it was too long, so the next tries keep the configured
  length: "goos_", then "goo__".
- A SASL failure stops honk. There is no option to go on without an
  account. The exceptions are a 906 that honk did not cause and a SASL
  exchange with no answer for 20 s: both mean the services are down, so honk
  retries with backoff.
- The NickServ method waits for 900, for at most 10 s, before autojoin.
- With a stored STS policy, honk refuses to connect without TLS.
