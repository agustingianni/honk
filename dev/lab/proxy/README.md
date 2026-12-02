# honk proxy lab

SOCKS5 proxies and a Tor onion service in Docker, to test honk's `proxy` key
(#377) with real proxies, not only the fake one in the unit tests. It is its own
Compose project (`honkproxy`), apart from the IRC lab in `dev/lab/`, so both can
run at once.

## What runs

| Service           | On the host        | What it is                                      |
|-------------------|--------------------|-------------------------------------------------|
| `ergo`            | none               | ergo with TLS and STS, at 172.29.77.10          |
| `ergo-plain`      | none               | the same ergo with STS off, at 172.29.77.11     |
| `dante`           | `127.0.0.1:17280`  | Dante, no login                                 |
| `dante-auth`      | `127.0.0.1:17281`  | Dante, user `alice`, password `s3cret`          |
| `microsocks`      | `127.0.0.1:17282`  | microsocks 1.0.4, no login                      |
| `microsocks-auth` | `127.0.0.1:17283`  | microsocks, user `alice`, password `s3cret`     |
| `tor`             | `127.0.0.1:17290`  | Tor's SocksPort, and both ergos as one onion    |

The two ergos are on an internal Docker network with no published port. honk
can reach them only through a proxy: without one, `ergo` is a name your
machine can't find. Their certificate is for the name `ergo`, made by
`setup.sh`.

The onion sends port 6667 to `ergo-plain` and port 6697 to `ergo`'s TLS.

## Real Tor

The `tor` service joins the public Tor network, so its traffic goes through
public Tor relays. The lab only uses it to reach its own onion service: no
public IRC network, and no Tor exit to the internet. Don't point it at a
public IRC server.

The onion address stays the same until you delete the `tor-data` volume:

```
docker compose exec tor cat /var/lib/tor/irc/hostname
```

The first connection to a new onion takes 10 to 60 seconds.

## Start, check, stop

From this folder:

```
./setup.sh && docker compose up -d --build
docker compose logs tor | grep Bootstrapped   # wait for 100%
bun check.ts                                   # every case
bun check.ts tor                               # only the cases with "tor" in the name
docker compose down                            # stop; down -v also deletes the onion key
```

`check.ts` loads a config file for each case with honk's own `loadConfig`,
connects one server with `IrcManager`, and waits until it is connected or
`*status` shows the line the case expects. It prints one line per case, with
that `*status` line:

```
PASS  dante: a closed port behind the proxy
      Connection problem with ergo:6668: the proxy refused the connection: nothing listens on that port, or the server refused it.
PASS  tor: socks5h to the lab's onion, TLS with a pin
      cuhbd...ppyad.onion:6697 is the HonkLab network.
```

The cases: `socks5h` and `socks5`, plain text, TLS checked with the lab's
certificate, an untrusted certificate, a pin, an STS upgrade, right, wrong and
missing passwords, a proxy that is down, a closed port and an unknown host
behind the proxy, a server's own `proxy` over the top-level one, and a proxy
that stops and starts during a session. The "stops and starts" case runs
`docker compose stop microsocks` and `start`.

## The real UI through Tor

Use a config file and folders of its own, so the run does not touch your Log
and state:

```
ONION=$(docker compose exec -T tor cat /var/lib/tor/irc/hostname)
mkdir -p /tmp/honk-tor/data /tmp/honk-tor/state
cat > /tmp/honk-tor/config.json <<JSON
{ "proxy": "socks5h://127.0.0.1:17290",
  "servers": [ { "id": "onion", "host": "$ONION", "port": 6667, "tls": false, "nick": "goose", "channels": ["#honk"] } ] }
JSON
XDG_DATA_HOME=/tmp/honk-tor/data XDG_STATE_HOME=/tmp/honk-tor/state bun run ../../../src/index.tsx --config /tmp/honk-tor/config.json
```

## Notes

- microsocks gives each thread 8 KB of stack on musl and crashes (exit 139) on
  its first connection on arm64. The Dockerfile raises it to 64 KB.
- Tor's HiddenServicePort takes an IP address, not a host name, so the ergos
  have fixed addresses.
- Dante logs in with system accounts: its image has a user `alice`.
