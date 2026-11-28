# Notes behind the protocol layer plan

These are the detailed research notes for
[protocol-layer.md](../protocol-layer.md). Each one was written by one research
step, and the plan cites them.

| File | What it covers |
|---|---|
| `read-path.md` | Framing, decoding, parsing, dispatch, and the dispatch experiments |
| `session.md` | TLS, STS, CAP, SASL, registration, ISUPPORT and reconnects |
| `batches-send.md` | Batches, labeled requests, the byte budget, splitting and flood control |
| `live-results.md` | Every claim checked on the real servers in the lab, with transcripts |
| `prototype.md` | The prototype of the whole layer and its live scenarios |
| `boundary.md` | Five ways to connect the layer to honk's app code |
| `reducer-cost.md` | What an immutable app state costs with honk's real shapes |
| `switch-over-map.md` | Every place honk uses irc-client-ts, and the order of the switch |

The notes cite code as `client/file:line`, and their paths start at
`vendor/`. That folder is ignored by git. To read the cited code, recreate
it at the commits that were read:

```sh
mkdir -p vendor/clients vendor/specs vendor/servers
clone() { git clone -q "$2" "vendor/$1" && git -C "vendor/$1" checkout -q "$3"; }
clone clients/gamja https://codeberg.org/emersion/gamja.git 59ed8b13efad
clone clients/girc https://github.com/lrstanley/girc.git 806817998f37
clone clients/goguma https://codeberg.org/emersion/goguma.git 45f70cf7c175
clone clients/halloy https://github.com/squidowl/halloy.git ac6f34749562
clone clients/hexchat https://github.com/hexchat/hexchat.git b544ac3350e8
clone clients/irc-framework https://github.com/kiwiirc/irc-framework.git 75a6824a3c3c
clone clients/irc-go https://github.com/ergochat/irc-go.git 4f1eced8085d
clone clients/irssi https://github.com/irssi/irssi.git 43f1727ef9fe
clone clients/senpai https://github.com/delthas/senpai.git 7a4cc472922d
clone clients/thelounge https://github.com/thelounge/thelounge.git 70db8bcb6faf
clone clients/weechat https://github.com/weechat/weechat.git 243613caadb2
clone specs/irc-defs https://github.com/ircdocs/irc-defs.git 2dfd8956df18
clone specs/ircv3-specifications https://github.com/ircv3/ircv3-specifications.git 9ff58d1342af
clone specs/modern-irc https://github.com/ircdocs/modern-irc.git 8f4c3cc51f00
clone specs/parser-tests https://github.com/ircdocs/parser-tests.git 6b417e666de2
clone servers/ergo https://github.com/ergochat/ergo.git 47b63c9bb580
clone servers/inspircd https://github.com/inspircd/inspircd.git f244f4159824
clone servers/soju https://github.com/emersion/soju.git 8bff925bd7b9
```

The RFCs came from `https://www.rfc-editor.org/rfc/rfc<N>.txt` for 1459, 2810
to 2813, 4616, 5802, 6066, 7194 and 7677.

The experiment code under `vendor/experiments/` was throwaway. The notes keep
its real output. The prototype of the protocol layer moves into
`src/irc/protocol/`, and the lab of real servers moves into `dev/lab/`.
