# honk proxy lab

SOCKS5 proxies, an HTTP proxy and a Tor onion service in Docker, to test honk's
`proxy` key (#377, #516) with real proxies, not only the fake one in the unit tests. It is its own
Compose project (`honkproxy`), apart from the IRC lab in `dev/lab/`, so both can
run at once.

## What runs

| Service           | On the host        | What it is                                      |
|-------------------|--------------------|-------------------------------------------------|
| `ergo`            | none               | ergo with TLS and STS, at 172.29.77.10          |
| `ergo-plain`      | none               | ergo with STS and fakelag off, at 172.29.77.11 and fd00:77::11 |
| `soju`            | none               | soju, user `goose/ergo`, password `labpass`, TLS on 6697 |
| `dante`           | `127.0.0.1:17280`  | Dante, no login                                 |
| `dante-v6`        | `[::1]:17287`      | Dante, on the IPv6 loopback                     |
| `dante-auth`      | `127.0.0.1:17281`  | Dante, user `alice`, password `s3cret`          |
| `microsocks`      | `127.0.0.1:17282`  | microsocks 1.0.4, no login                      |
| `microsocks-auth` | `127.0.0.1:17283`  | microsocks, user `alice`, password `s3cret`     |
| `silent`          | `127.0.0.1:17286`  | takes the connection and never answers          |
| `sshd`            | `127.0.0.1:17222`  | for `ssh -D 127.0.0.1:17285`, which check.ts starts |
| `tor`             | `127.0.0.1:17290`  | Tor's SocksPort, and both ergos as one onion    |
| `ss-local`        | `127.0.0.1:17300`  | shadowsocks-rust's SOCKS5 side, through `ss-server` to the ergos |
| `xray`            | `127.0.0.1:17301`  | Xray's SOCKS inbound, out with "freedom"        |
| `gost`            | `127.0.0.1:17302`  | gost v3, `-L socks5://:1080`                    |
|                   | `127.0.0.1:17304`  | the same gost as an HTTP proxy, `-L http://:8080` |
|                   | `127.0.0.1:17305`  | and with a login, user `alice`, password `s3cret` |
| `3proxy`          | `127.0.0.1:17303`  | 3proxy, emulated on arm64 (amd64 image only)    |
|                   | `127.0.0.1:17318`  | the same 3proxy as an HTTP proxy, `proxy -46`   |
| `squid`           | `127.0.0.1:17310`  | Squid 6 as installed: CONNECT only to port 443  |
| `squid-open`      | `127.0.0.1:17311`, `[::1]:17322` | Squid with the IRC ports in `SSL_ports` |
| `squid-auth`      | `127.0.0.1:17312`  | `squid-open` with user `alice`, password `s3cret` |
| `squid-ntlm`      | `127.0.0.1:17323`  | `squid-open` that wants NTLM or Negotiate, and no Basic |
| `squid-ntlm-basic`| `127.0.0.1:17324`  | `squid-ntlm` that also takes Basic, user `alice`, password `s3cret` |
| `cntlm`           | `127.0.0.1:17325`  | cntlm, which logs in to `squid-ntlm` with NTLM  |
| `tinyproxy`       | `127.0.0.1:17313`  | tinyproxy 1.11 as installed: any port           |
| `tinyproxy-443`   | `127.0.0.1:17314`  | tinyproxy with `ConnectPort 443` and `563`, as Debian ships it |
| `tinyproxy-auth`  | `127.0.0.1:17315`  | tinyproxy with user `alice`, password `s3cret`  |
| `privoxy`         | `127.0.0.1:17316`  | Privoxy 3.0 as installed: any port              |
| `privoxy-tor`     | `127.0.0.1:17317`  | Privoxy with `forward-socks5t / tor:9050 .`     |
| `apache`          | `127.0.0.1:17319`  | Apache 2.4 `mod_proxy_connect`: only 443 and 563 |
| `apache-open`     | `127.0.0.1:17320`  | Apache with `AllowCONNECT` for the IRC ports     |
| `mitmproxy`       | `127.0.0.1:17321`  | mitmproxy 10, which reads TLS as some company proxies do |

The ergos and soju are on an internal Docker network with no published port.
honk can reach them only through a proxy: without one, `ergo` is a name your
machine can't find. Their certificate is for the names `ergo` and `soju`, made
by `setup.sh`.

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

The cases, for Dante, microsocks, `ssh -D`, shadowsocks, Xray, gost and 3proxy:

- `socks5h` and `socks5`, with a host name, an IPv4 and an IPv6 address;
- plain text, TLS checked with the lab's certificate, an untrusted certificate,
  a pin, and an STS upgrade;
- a closed port, in plain text and with TLS, and an unknown host behind the proxy.

The HTTP proxies (gost, `squid-open`, `tinyproxy`, `privoxy`, 3proxy,
`apache-open`) get the same cases with `http://`, but the `socks5://` ones,
since an HTTP proxy always gets the host name. Their "address" cases send the
address in the CONNECT. Also for HTTP:

- the password cases for gost, `squid-auth` and `tinyproxy-auth`;
- `squid-ntlm`, with and without a login in the URL: honk says it can't do
  an NTLM or Negotiate login and names cntlm and px (#538). `squid-ntlm-basic`
  keeps the password messages, and `cntlm` gets through `squid-ntlm`;
- Squid, tinyproxy with Debian's ports and Apache as installed refuse
  CONNECT to 6697, and honk says that many proxies allow only port 443;
- a proxy on `[::1]`, one that is down, and a server's own `http://` proxy
  over the top-level one;
- mitmproxy: TLS through it is a certificate error, and a pin does not match.
  There is no plain-text case: mitmproxy reads a tunnel as HTTP or TLS, so
  IRC in plain text stalls in it;
- Privoxy in front of Tor, to the lab's onion, in plain text and with TLS.

And once each:

- right, wrong and missing proxy passwords (Dante, microsocks and gost http);
- a proxy on `[::1]`, a proxy that is down, and one that never answers;
- a server's own `proxy` over the top-level one;
- soju with TLS and SASL, with a wrong password, and with a password over plain
  text (held, then sent with `allowPlaintextPassword`);
- 2000 lines in from another client, and a paste of 60 lines out;
- a DCC offer, which must be passive and name no address;
- microsocks stopped and started during a session (`docker compose stop`, `start`);
- Tor: the lab's onion in plain text, with TLS and a pin, with a user and
  password, and `socks5`, which never looks up an onion;
- Tor: two servers without a user name in the URL get two circuits, and two
  with one user name share a circuit (#485). check.ts reads `GETINFO
  stream-status` from Tor's control port, which listens only inside the
  container (`ControlPort 127.0.0.1:9051` in `tor/torrc`);
- dante-auth and microsocks-auth refuse honk's made-up user name, and the next
  attempt offers no login (#485).

## From Linux

The same cases run from a Linux container on the lab's network, with the
proxies reached by service name. The cases that need the host are left out:

```
ONION=$(docker compose exec -T tor cat /var/lib/tor/irc/hostname)
docker run --rm --network honkproxy_out -e PROXY_LAB_NET=1 -e ONION=$ONION \
  -v "$(git rev-parse --show-toplevel)":/repo:ro -w /repo/dev/lab/proxy \
  oven/bun:1.4.5-alpine bun check.ts
```

## The real UI through Tor

Use a config file and folders of its own, so the run does not touch your Log
and state:

```
ONION=$(docker compose exec -T tor cat /var/lib/tor/irc/hostname)
mkdir -p /tmp/honk-tor/data /tmp/honk-tor/state
cat > /tmp/honk-tor/config.json <<JSON
{ "proxy": "socks5h://127.0.0.1:17290",
  "servers": [ { "id": "onion", "host": "$ONION", "port": 6667, "tls": false, "nick": "goose", "channels": { "#honk": {} } } ] }
JSON
XDG_DATA_HOME=/tmp/honk-tor/data XDG_STATE_HOME=/tmp/honk-tor/state bun run ../../../src/index.tsx --config /tmp/honk-tor/config.json
```

## Notes

- microsocks gives each thread 8 KB of stack on musl and crashes (exit 139) on
  its first connection on arm64. The Dockerfile raises it to 64 KB.
- What the HTTP proxies answer when they can't reach the server: Squid 503,
  Apache 503 for a closed port and 502 for an unknown host, mitmproxy 502,
  tinyproxy "500 Unable to connect", Privoxy "503 Connect failed" for a closed
  port and "404 No such domain" for an unknown host.
  3proxy says 200 for a closed port, then closes. tinyproxy answers a wrong
  password with 401, not 407.
- Squid's `ntlm_fake_auth` takes any NTLM user, but sends no "target info"
  block, so cntlm's NTLMv2 fails against it ("No target info block. Cannot do
  NTLMv2!"). The `cntlm` service uses NTLM (`Auth NT`). A Windows domain proxy
  sends the block.
- shadowsocks, Xray and 3proxy answer "connected" before they try the server. For a
  closed port or an unknown host they then close the connection, so honk can only say
  that the proxy closed it before the server said anything.
- Tor's HiddenServicePort takes an IP address, not a host name, so the ergos
  have fixed addresses.
- Dante logs in with system accounts: its image has a user `alice`. Its rules
  say `0/0`, since `0.0.0.0/0` allows no IPv6 target, and it picks its way out
  by route.
- Alpine's `sshd_config` says `AllowTcpForwarding no`, and sshd takes the first
  value, so the Dockerfile deletes that line.
- Docker gives other containers addresses from the upper half of the subnet:
  from the same range, one took ergo's fixed address.
- soju sends no 900 after a SASL login, so honk shows no "Logged in" line:
  "Connected to soju:6697 (TLS) as goose" means it worked.
