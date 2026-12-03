# honk IRC lab

Real IRC servers on localhost, to test honk's protocol layer against
something other than `dev/fakeircd`. Everything runs in Docker and listens
only on 127.0.0.1. Nothing here connects to a public network, except
`libera/probe-libera.ts` (see the last section) and
`channel-list/probe.ts` (see `channel-list/README.md`). SOCKS5 proxies and a
Tor onion service, for the `proxy` key, are in their own lab: see
`proxy/README.md`.

The lab is for manual runs on a developer's machine. CI does not start it,
and `bun test` does not run its tests: they are plain scripts (`*.ts`, not
`*.test.ts`) that you start by hand. The findings from the runs so far are in
`docs/research/protocol-notes/live-results.md`.

## Start, stop, reset

Start everything, from the repo root:

```
cd dev/lab && ./make-certs.sh && docker compose up -d --build
```

The first build takes about 5 minutes. `make-certs.sh` makes the TLS files
(see "Certificates" below); it keeps files that already exist, so it is safe
to run again.

Run these in `dev/lab/`:

```
docker compose ps                 # all nine services should be "running"
docker compose logs -f ergo       # follow one server's log
docker compose stop               # stop, keep data (ergo accounts, soju networks)
docker compose down -v            # stop and delete all data (full reset)
```

After you edit a config file, recreate that one service. A restart is not
enough, because the config files are single-file bind mounts:

```
docker compose up -d --force-recreate ergo
```

soju keeps state (joined channels, history). To give it a clean state:

```
docker compose rm -sf soju && docker volume rm honklab_soju-data && docker compose up -d soju
```

## Servers and ports

| Service | Software | Image | Plain | TLS |
|---|---|---|---|---|
| ergo | Ergo 2.19.1 | `ghcr.io/ergochat/ergo:v2.19.1` | 16667 | 16697 |
| insp-a | InspIRCd 4.12.1 | `inspircd/inspircd-docker:4.12.1` | 16668 | 16698 |
| insp-b | InspIRCd 4.12.1, linked to insp-a | same | 16669 | none |
| unrealircd | UnrealIRCd 6.2.8 | built from the release tarball (`unrealircd/Dockerfile`) | 16670 | 16700 |
| solanum | Solanum, commit b87fc7b | built from git (`solanum/Dockerfile`) | 16671 | 16701 |
| atheme | Atheme 7.3.0-rc2 (git bf55352), services for solanum | built from git (`atheme/Dockerfile`) | none | none |
| soju | soju, commit 8bff925 | built from git (`soju/Dockerfile`) | 16672 | 16702 |
| znc | ZNC 1.9.1 with the playback module | `znc:1.9.1` plus a build step (`znc/Dockerfile`) | 16673 | 16703 |
| ircnet | IRCnet ircd 2.11.3, with no CAP command | built from the v2.11.3 tag (`ircnet/Dockerfile`) | 16674 | none |

soju is a bouncer in front of ergo. Log in with user `goose`, password
`labpass`. Use `USER goose/ergo` (or SASL user `goose/ergo`) to bind to the
ergo network, or plain `goose` for a bouncer control connection.

ZNC is a bouncer in front of ergo too. Log in with ZNC user `goose`,
password `labpass`, network `ergo`. ZNC accepts these forms:

```
PASS goose/ergo:labpass          # user/network:password
PASS labpass + USER goose/ergo   # password alone, network in USER
PASS goose:labpass               # no network: the user's first network
```

ZNC 1.9.1 offers no `sasl` cap to clients, so there is no SASL login. On
ergo, ZNC's nick is `zgoose` (soju already uses `goose`). It autojoins
`#honk` and `#znc`.

ircnet is the one server here without CAP. It ignores `CAP LS` from a
client that has not registered: no 421, no 451. Use it to test what honk
does with a server that predates IRCv3.

The ports are fixed in `compose.yaml` and in `probe.ts`. So only one copy
of the lab can run on a machine at a time.

## Certificates

`certs/` is not committed. `./make-certs.sh` makes it:

| File | What it is |
|---|---|
| `certs/cert.pem`, `certs/key.pem` | server cert for every TLS port: CN=localhost, SAN DNS:localhost and IP:127.0.0.1, RSA 2048, 10 years |
| `certs/noip-cert.pem`, `certs/noip-key.pem` | the same without the IP SAN; only `tests/s26-tls-ip.ts` uses it |
| `certs/client/cert.pem`, `certs/client/key.pem` | client cert for SASL EXTERNAL: EC P-256, CN=goose-honklab, 10 years |

All of them are self-signed. To trust the server cert from honk:
`NODE_EXTRA_CA_CERTS=dev/lab/certs/cert.pem`. `./make-certs.sh --force`
deletes `certs/` and makes new files. After that, recreate the servers
(`docker compose up -d --force-recreate`) and run `bun tests/atheme-setup.ts`
again, so Atheme knows the new client cert.

Oper login on every server: `OPER admin labpass`. UnrealIRCd accepts OPER
only over TLS (port 16700).

STS is on for ergo (`sts=...port=16697`), insp-a (`port=16698`) and
UnrealIRCd (`port=16700`). Solanum has no STS support. A client that obeys
STS must reach these host ports, so the policies name the host ports.

## What differs from the default configs

The configs start from each server's shipped example and change only what a
lab on one machine needs. Every client reaches the servers from the same
docker gateway IP, so the per-IP limits are raised:

- ergo (`ergo/ircd.yaml`, from the image's `default.yaml`): network name
  `HonkLab`, TLS cert, STS on, `ip-limits` raised, oper password. ergo
  refuses a network name with a space (see `results/13-ergo-network-space.txt`).
- InspIRCd (`inspircd/common.conf`, `insp-a.conf`, `insp-b.conf`): values from
  `inspircd.example.conf`, `localmax`/`globalmax` raised, IRCv3 modules, STS,
  `sasl` module (no services, so no `sasl` cap), link insp-a <-> insp-b.
  Network name `Insp Lab` (with a space, to test the `\x20` escape).
- UnrealIRCd (`unrealircd/unrealircd.conf`, from `example.conf`): `maxperip`
  raised, an `except ban` for private ranges (connect-flood, maxperip), STS.
- Solanum (`solanum/ircd.conf`, from `reference.conf`): `throttle_count`
  raised, `disable_auth = yes` (no ident lookups), class limits raised,
  a `connect` block for the Atheme services (see below).
- soju (`soju/config`, `soju/entrypoint.sh`): on first start creates user
  `goose` with network `ergo` (`irc+insecure://ergo:6667`).
- ZNC (`znc/znc.conf`, written by hand, no `--makeconf`): user `goose`
  (sha256 password hash of `labpass`), network `ergo` (`ergo 6667`, plain),
  channels `#honk` and `#znc`. Global modules `playback` and `corecaps`;
  user modules `chansaver` and `controlpanel`; network module `buffextras`.
  `AutoClearChanBuffer` and `AutoClearQueryBuffer` are false (ZNC's default
  is true), as the playback module asks. The TLS listener uses the lab's
  `certs/cert.pem` and `certs/key.pem` (`SSLCertFile`, `SSLKeyFile`), not a
  ZNC-made pem. FloodRate and FloodBurst keep their defaults (2.00 and 9).
  `znc/Dockerfile` builds `znc/playback.cpp` (jpnurmi/znc-playback at commit
  8dd128b, 2020) with `znc-buildmod`. `znc/10-seed-config.sh` copies
  `znc.conf` into the data dir on every start, because ZNC rewrites its
  config file and so it cannot be a read-only mount. So ZNC has no volume:
  every recreate starts clean, and its buffers live only in memory.
- ircnet (`ircnet/ircd.conf`, written by hand from `doc/ircd.conf.example`):
  one listener on 6667, one client class that pings every 90 s, and an
  I-line that lets anyone in. `ircnet/Dockerfile` builds without iauth
  (`#undef USE_IAUTH`), so there are no ident or DNS checks, and it replaces
  the bundled `config.guess`, which predates aarch64.

## Atheme: services for Solanum

The `atheme` service is Atheme IRC Services linked to solanum as the server
`services.lab`, the same shape as Libera.Chat (Solanum + Atheme). It has no
host port: clients reach NickServ, ChanServ and SaslServ through solanum
(16671 plain, 16701 TLS). ergo has its own services built in; InspIRCd and
UnrealIRCd have none.

Atheme 7.2.12, the last release, has no `protocol/solanum` and no SCRAM
module. So `atheme/Dockerfile` builds master at commit bf55352 (2026-11-10),
which calls itself 7.3.0-rc2. It builds with OpenSSL (the crypto provider)
and GNU libidn (SASLprep for SCRAM). `atheme/atheme.conf` is written by hand
from `dist/atheme.conf.example` and loads `protocol/solanum`, NickServ,
ChanServ, OperServ and SaslServ with PLAIN, EXTERNAL,
ECDSA-NIST256P-CHALLENGE and SCRAM. Atheme can offer only one SCRAM digest;
the lab uses SCRAM-SHA-512, like Libera. So solanum offers:

```
sasl=PLAIN,EXTERNAL,ECDSA-NIST256P-CHALLENGE,SCRAM-SHA-512
```

Accounts live in the volume `honklab_atheme-data` (the first start creates
an empty database with `-b`). Create them once, after `docker compose up`:

```
bun tests/atheme-setup.ts      # safe to run again
```

| Account | Password | Notes |
|---|---|---|
| `goose` | `labpass` | SASL EXTERNAL with the cert in `certs/client/` |
| `umlaut` | `pässwörd-日本` (17 bytes in UTF-8) | |

Each machine makes its own client cert, so the fingerprint is not in any
config file. `tests/atheme-setup.ts` connects with the cert and runs
`NickServ CERT ADD`, which stores the fingerprint of the cert in use. Solanum
uses `certfp_method = spki_sha256`; `make-certs.sh` prints the same value.

`#honk-reg` is registered to goose with MLOCK `+ntr` (only logged-in users
may join) and GUARD on. ChanServ joins it when the channel is created and
stays (no `leave_chans`), but after an atheme restart the channel exists only
after someone joins it.

Atheme logs to stdout without `rawdata`: with raw logging on, services tell
every user "Services are presently running in debug mode".

What changed in Solanum's config (`solanum/ircd.conf`) for this: one
`connect "services.lab"` block (host `*`, because the atheme container's IP
changes; passwords `labpass`; class `server`; `flags = topicburst`). The
`service { name = "services.lab"; }` block, `sasl_service = "SaslServ"` and
`identify_service = "NickServ@services.lab"` were already there.

To restart only these two, without touching the other servers:

```
docker compose up -d --force-recreate --no-deps solanum
docker compose up -d --force-recreate --no-deps atheme
```

Atheme reconnects 5 s after a lost link (`recontime`). Test:
`bun tests/atheme.ts` (`CLAIMS=caps,plain,...`; claim `down` stops atheme
for a few seconds, claim `hung` pauses it for about 40 s). Results:
`results/atheme-*.txt`. The `atheme-proto-*.txt` files come from the
protocol prototype, which is not in this repo.

## The probe

`probe.ts` opens raw sockets (node:net and node:tls, like honk) and writes a
timestamped transcript. Lines marked `->` are sent, `<-` received, `**`
events, `..` socket reads (with `bytes: true`), `#` notes.

As a CLI with a small script:

```
cat > /tmp/s.txt <<'X'
a: connect ergo --bytes
a: send CAP LS 302
a: expect CAP 3000
b: connect insp-a-tls
b: register bob
b: send JOIN #lab
b: expect " 366 "
X
bun probe.ts /tmp/s.txt                       # print the transcript
bun probe.ts /tmp/s.txt --out results/x.txt   # or save it
```

Options also take `cert` and `key` (PEM text) for SASL EXTERNAL.

Server names: `ergo`, `ergo-tls`, `insp-a`, `insp-a-tls`, `insp-b`, `unreal`,
`unreal-tls`, `solanum`, `solanum-tls`, `soju`, `soju-tls`, `znc`, `znc-tls`.

As a library, several clients at once (see `tests/lib.ts`):

```ts
import { Probe, Transcript } from "./probe.ts";
const t = new Transcript("demo");
const a = await Probe.open("a", "ergo", t);
const b = await Probe.open("b", "ergo", t, { bytes: true });
await a.register("alice", { caps: ["server-time", "batch"] });
await b.register("bob");
a.send("JOIN #lab"); await a.waitFor(/ 366 /);
b.send("JOIN #lab"); await b.waitFor(/ 366 /);
a.send("PRIVMSG #lab :hi");
await b.waitFor(/PRIVMSG #lab/);
t.save("results/demo.txt");
```

`register()` asks only for caps that the server offers, because one unknown
cap makes the server NAK the whole `CAP REQ`.

## The claim tests

Each file in `tests/` checks one claim and writes
`results/<claim>-<server>.txt`. The claims and what the runs found are in
`docs/research/protocol-notes/live-results.md`; the claim numbers there match
the file names here. Run a test from `dev/lab/`, with the lab up:

```
bun tests/session.ts           # claims 2, 13, 14, 16 (CAP LS, ISUPPORT, a normal session)
bun tests/c01-capnak.ts        # one test per claim, c01 ... c19
ONLY=ergo,soju bun tests/c11-chathistory.ts   # limit to some servers
bun tests/c16-numerics.ts      # reads all results, lists unknown numerics
./tests/s24-escape.sh          # starts a throwaway InspIRCd on 16679
bun tests/s28-no-cap-hold.ts   # honk's password hold against ircnet and solanum
```

Transcripts hide passwords: PASS, OPER, NickServ IDENTIFY and SASL payloads
show as `<hidden>`. Send a line with a password through `sendSecret()`. The
transcripts in `results/` were recorded before this rule, so they show the
lab's test passwords, which are the public values in this README.

Notes:

- `tests/c15-bans.ts` runs the banned client in a container
  (`oven/bun:1.4.5`) on the compose network, so a D-line does not ban the
  host. It removes the bans afterwards.
- `tests/s27-soju-upstream-down.ts` stops ergo for about a minute.
- `tests/s-idle.ts` runs for 6 minutes (`MINUTES=n` to change).
- `tests/c04-no-cap-end.ts` runs for up to 200 s.
- `tests/s28-no-cap-hold.ts` runs honk's own IrcManager from `src/`, with the
  link reported as the public address 203.0.113.5, for 130 s on ircnet.
  `ONLY=solanum` and `SECONDS=n` change what it runs.
- Tests on soju leave channels joined in soju; reset soju (see above) when a
  test needs a clean state.
- ZNC: `bun tests/znc.ts` (`CLAIMS=caps,login,...` to pick some) and
  `bun tests/znc-ping.ts` (11 minutes). They write `results/znc-*.txt`.
  `upstream` runs `*status jump` and `disconnect`, which reconnects ZNC to
  ergo. To give ZNC a clean state:
  `docker compose up -d --force-recreate --no-deps znc`.
- `results/12-read-split-ergo.txt` (3.6 MB) is not committed.
  `bun tests/c12-read-split.ts` writes it again. Its summary is claim 12 in
  `docs/research/protocol-notes/live-results.md`.

## Libera.Chat

`libera/probe-libera.ts` uses a public network (so does
`channel-list/probe.ts`, for LIST only): one
short, polite session on irc.libera.chat, to check what the lab cannot copy
(real caps, real ISUPPORT, a real cloak). It is not part of the lab, and you
should not run it often. It writes `libera/results/libera-<date>.txt`. That
folder is gitignored and its transcripts are not committed, because they hold
the client's public IP address.
