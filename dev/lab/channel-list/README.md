# Channel list experiments

The scripts behind `docs/research/channel-list.md` (for #270). They are plain
scripts that you run by hand, not tests.

| Script | What it does |
|---|---|
| `probe.ts` | Connects to one server, records ISUPPORT and notices, and times LIST queries. Saves the raw 322 lines. |
| `populate.ts` | Fills a lab server with channels. It only connects to 127.0.0.1. |
| `bench.ts` | Parses saved lists with honk's framer and parser, and times memory, sorting, search and a JSON cache. |
| `churn.ts` | Compares two saved lists of the same network. |

## A public network

`probe.ts` is the second script in the lab that can talk to a public network
(the first is `libera/probe-libera.ts`). It sends NICK, USER, LIST, PONG and QUIT,
nothing else. Run it rarely: Solanum lets only one LIST per 10 seconds through
for the whole server, so your LIST can delay someone else's. Do not commit the
saved files: the lists hold other people's channel topics, and the `.json`
files can hold your public IP address (servers put it in their closing ERROR).

```
bun probe.ts libera irc.libera.chat 6697 1 /tmp/lists
bun probe.ts libera-all irc.libera.chat 6697 1 /tmp/lists ">0"
WAIT=65000 bun probe.ts ergo irc.ergo.chat 6697 1 /tmp/lists
```

Each run writes `<name>.json` (ISUPPORT, notices, one result per query) and
`<name>.list0.txt`, `<name>.list1.txt`... (the raw 322 lines of each query).
A result looks like this:

```
libera {"query":"(full)","atMs":13418,"why":"323","channels":6551,"bytes":1017342,"firstMs":35,"totalMs":1169}
```

`why` is `323` when the list ended normally, `263` when the server said to try
again later, or `timeout`.

## The lab

Start the lab first (see `../README.md`). Then fill a server and list it:

```
bun populate.ts 16667 3000 100 pe &                            # ergo
PACE=400 PAR=40 bun populate.ts 16668 3000 50 pi &             # InspIRCd
PACE=1100 PAR=100 bun populate.ts 16671 3000 15 ps &           # Solanum
WAIT=65000 bun probe.ts lab-ergo 127.0.0.1 16667 0 /tmp/lab FULL "*rust*"
PASS=labpass NICK=goose USERNAME=goose/ergo WAIT=65000 bun probe.ts lab-soju 127.0.0.1 16672 0 /tmp/lab
```

ergo and UnrealIRCd refuse LIST in the first minute, so use `WAIT=65000`.
Solanum hides channels with fewer than 3 users, so a list of channels with one
user each comes back empty; send `">0"` to see them. Stop `populate.ts` with
Ctrl+C; its channels go away with it.

## Cost and churn

```
bun bench.ts /tmp/lists
bun churn.ts /tmp/lists/libera.list0.txt /tmp/lists-later/libera.list0.txt
```

`bench.ts` uses every `*.list0.txt` with more than 100 lines in the directory.
