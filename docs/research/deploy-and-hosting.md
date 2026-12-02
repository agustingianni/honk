# Easy deployment, and a hosted honk

Research notes, 2026-12-02. Every fact has a link. Text marked
**Recommendation** is advice, not fact.

The question has two parts. First: how can people deploy the planned
`honk serve` (the **Core**) easily, in Docker and on one-click platforms?
Second: what would a later business that hosts honk for others ("cloud IRC")
need, and what does the Core need now so that it is possible later without a
rewrite? The current plan is in
[server-and-clients.md](server-and-clients.md) (Summary, "Recommended design",
"Remote access from a phone").

## Summary

1. Inside a container, a server that listens on `127.0.0.1` cannot be reached
   through a Docker port mapping. Measured: Bun on `127.0.0.1` in the
   container -> `curl` from the host fails (exit 52); Bun on `0.0.0.0` ->
   works. The host's connection arrives from `172.17.0.1`, and a sibling
   container's from `172.20.0.3`, never from loopback. So the current rule
   "the web listener accepts only loopback addresses" blocks Docker. soju's
   own compose file shows the usual answer: listen on all interfaces inside
   the container, and publish the port on the host as `127.0.0.1:6667:6667`.
2. The IRC bouncers in this survey (The Lounge, soju, ZNC) create the first
   user with a command in the container: `docker exec -it thelounge thelounge add <name>`,
   `docker compose exec soju sojuctl user create ... -admin`,
   `docker run -it ... znc --makeconf`. So `docker exec -it honk honk pair` is
   normal and fine. But one-click platforms have no terminal for the user:
   Umbrel wrote a pre-start hook that runs `thelounge add umbrel --password
   $APP_PASSWORD`, and a Railway template added a `THELOUNGE_PASSWORD`
   variable. Jupyter and Portainer solve the same problem by printing a
   one-time token to the container log.
3. Apps known for easy setup let you add things in the web UI after the first
   start: The Lounge's Connect window, gamja's "Add network" (chat.sr.ht), ZNC's
   webadmin, Home Assistant's and Jellyfin's onboarding pages. honk already
   adds servers at run time (`/connect`, remembered in `state.json`, ADR
   0006). The Core plan "servers are edited by hand and apply at the next
   start" throws that away and would make a phone-only or hosted user stuck.
4. One data folder per app is the norm: `/var/opt/thelounge`, `/znc-data`,
   `/config` (Home Assistant, Quassel), `/data` (Vaultwarden), `/app/data`
   (Uptime Kuma, Gotify). honk spreads its files over four XDG folders. The
   honk image works around this with `HOME=/home/nonroot`, but a `HONK_HOME`
   setting would be clearer and is what a hosted version needs (one folder per
   user).
5. One-click catalogs list The Lounge almost everywhere (PikaPods, YunoHost,
   Umbrel, Cloudron, linuxserver's Unraid templates, two Railway templates).
   soju is in none of those catalogs (YunoHost has an unlisted `soju_ynh`
   repo). ZNC is in linuxserver's Unraid templates and on YunoHost's wishlist.
   TrueNAS's community app catalog has no IRC app. PikaPods says it gives "20% revenue
   share with project authors where possible."
6. Hosted IRC is a small, cheap market. IRCCloud: $6 a month or $60 a year
   (since 2023), free plan with "2 IRC connections" and a disconnect after 2
   hours idle. IRC Today (soju): 0, 20 or 50 euro a year. pico+ (soju): $2 a
   month. chat.sr.ht (soju + gamja): part of a paid sourcehut account, from 4
   euro or $4 a month.
7. Networks need to tell one hosted user from another. IRCCloud gives each
   user an ident `uid12345` or `sid12345` and an IPv6 address derived from the
   user id, publishes its IP ranges in `hosts.json` with reverse DNS under
   `irccloud.com`, and has an abuse address. soju has `upstream-user-ip` "to
   avoid having the whole bouncer banned from an upstream network because of
   one malicious user." Bun's `net.connect` honors `localAddress` (measured),
   so honk can do the same later.
8. Libera does not publish its per-IP limits or a policy for bouncer
   providers. It does say that some ranges, "typically used by VPN,
   cloud-computing, and mobile network providers", require SASL to an
   existing account. OFTC has a "Limit Exceptions" page and asks for IPs,
   duration and a connection ceiling by email. Solanum's example config allows
   3 local and 5 global connections per IP, and 4 per IPv6 /64.
9. Multi-tenant shape: The Lounge, soju, ZNC and Quassel all run many users in
   one process. IRCCloud is one service in Erlang with Redis, PostgreSQL and
   Cassandra. Measured for honk: a process with one connected user uses
   22 MB RSS; each more user in the same process adds about 0.5 MB, or about
   1.4 MB with its own SQLite Log. The full TUI binary in a container used
   54 MiB.
10. Licensing: MIT lets anyone sell hosted honk with no duty to share changes.
    soju and gamja are AGPLv3, and chat.sr.ht publishes its soju patches in a
    `srht` branch. Element moved Synapse to AGPLv3 in 2023 with a CLA, because
    it was "losing its ability to compete" with companies that host Matrix
    without contributing.
11. **Recommendation:** keep the Core single-user, and host it later as one
    Core per user (a process or a container) behind a small router. Do these
    cheap things now: a `HONK_HOME` folder, listen settings from flags and
    environment, non-loopback listen allowed by an explicit setting, a pairing
    code printed to the log on the first start, `honk pair` for scripts,
    servers added from any client at run time, CIDR `trustedProxies`, a health
    endpoint, a clean exit on SIGTERM, an export of the data folder, and an
    outgoing `bindAddress`. Let the rest wait.

## Contents

- [Measurements](#measurements)
- [Easy self-hosting: what other apps do](#easy-self-hosting-what-other-apps-do)
- [One-click platforms](#one-click-platforms)
- [Hosted IRC businesses](#hosted-irc-businesses)
- [What the networks say](#what-the-networks-say)
- [Matrix and Zulip as models](#matrix-and-zulip-as-models)
- [Multi-tenant shape](#multi-tenant-shape)
- [Licensing](#licensing)
- [The current choices, one by one](#the-current-choices-one-by-one)
- [Do now, and what can wait](#do-now-and-what-can-wait)
- [What I could not confirm](#what-i-could-not-confirm)
- [Open decisions for the user](#open-decisions-for-the-user)
- [Sources](#sources)

## Measurements

All numbers come from this Mac (macOS 27.2.1, arm64) with Bun 1.4.5 and
Docker Desktop (engine 29.9.3), measured on 2026-12-02. Scripts are in the
session scratchpad and are not part of the repo.

### honk's memory

A small Bun script imports `src/irc/manager.ts`, makes `IrcManager` objects
with no UI, and prints `process.memoryUsage()` after `Bun.gc(true)`. For the
connected runs, a fakeircd ran in a separate process on port 27667, so its
memory is not counted. Each manager connected as its own nick, opened
`#honk`, and then got 200 lines from fakeircd's `/say` control route (each
manager kept 250 lines in the buffer at the end).

```ts
const m = new IrcManager({ log });   // log: undefined, or openLog(<own dir>/logs.db)
m.addServer({ id: "lab", name: "lab", host: "127.0.0.1", port: 27667, tls: false, nick: `u${i}x`, autoConnect: false });
await m.connectServer("lab");
m.openChannel("lab", "#honk");
```

| Run | RSS | heapUsed |
|---|---|---|
| Bare `bun -e` | 4.0 to 4.8 MB | 0.1 MB |
| After importing the manager | 16.7 to 18.5 MB | 2.0 MB |
| 1 manager, `startDemo()`, after 15 s (no sockets) | 16.2 MB | 1.9 MB |
| 10 managers, `startDemo()`, after 15 s | 17.4 MB | 2.3 MB |
| 1 connected user, no Log | 22.2 MB | 4.2 MB |
| 10 connected users, no Log | 32.2 MB | 6.3 MB |
| 50 connected users, no Log | 48.2 MB | 13.8 MB |
| 10 connected users, one Log each | 42.4 MB | 8.1 MB |
| 50 connected users, one Log each | 98.4 MB | 21.0 MB |

What this says:

- The demo opens no socket, so it says little. Use the connected rows.
- One more user in the same process costs about (48.2 - 22.2) / 49 = 0.5 MB
  without a Log, and about (98.4 - 42.4) / 40 = 1.4 MB with its own SQLite
  Log.
- One process for one user costs at least 22 MB here, with no UI and run by
  `bun run`. The compiled TUI binary in a container used more:
  "`docker stats` showed 54 MiB" for the demo and for a session connected to a
  server ([docker-image.md](docker-image.md)).
- Limits of this test: one channel, 250 lines, a quiet fake server, macOS
  RSS. Real users with 20 busy channels will use more. Treat the numbers as an
  order of size, not a price list.

### Loopback inside a container

The question: can the Core keep "listen only on loopback" inside Docker?

```
$ docker run -d --name lt -p 127.0.0.1:28697:8697 oven/bun:1.4.5 \
    bun -e "Bun.serve({hostname:'127.0.0.1', port:8697, fetch:()=>new Response('ok')})"
$ curl http://127.0.0.1:28697/
(curl exit 52: empty reply)
$ docker exec lt bun -e "console.log(await (await fetch('http://127.0.0.1:8697/')).text())"
ok
```

The same with `hostname:'0.0.0.0'`: `curl` from the host gets `ok`.

Which address the server sees, with `server.requestIP(req)`:

| Client | Address the server sees |
|---|---|
| `curl` on the host, through `-p 127.0.0.1:28697:8697` | `172.17.0.1` |
| a sibling container on a user network (as Caddy in a compose file would be) | `172.20.0.3` |

So:

- Inside a container, a listener on `127.0.0.1` is reachable only from inside
  that same container. Docker's port mapping and a Caddy container both come
  from a bridge address.
- The thing that keeps the port private is the host side of the mapping.
  Docker's docs: by default "the Docker daemon publishes ports to all host
  addresses", and with `-p 127.0.0.1:8080:80` "only the Docker host can access
  the published container port" ([Docker port publishing][docker-ports]).
- A `trustedProxies` setting that takes only exact addresses breaks in
  Docker, because the proxy's bridge address can change. It needs CIDR ranges,
  as soju's `accept-proxy-ip <cidr...>` takes ([soju(1)][soju-man]).

### Choosing the outgoing address

A hosted service gives each user their own source IP (see IRCCloud and soju
below). honk's transport calls `net.connect` and `tls.connect` with no
`localAddress` today (`src/irc/protocol/transport.ts`). A test that Bun
honors it:

```
$ bun bind.ts   # net.connect({ host: "127.0.0.1", port: 28701, localAddress: "127.0.0.1", localPort: 40123 })
client local 127.0.0.1 40123
server sees 127.0.0.1 40123
```

Only loopback was tested. Binding to a real IPv6 address from a routed prefix
(soju's recipe below) was not tested.

## Easy self-hosting: what other apps do

### The overview

| App | Official image | Config | First admin | Data folder |
|---|---|---|---|---|
| The Lounge | `ghcr.io/thelounge/thelounge` ([install][tl-install]) | `config.js` in the data folder; no env vars except `THELOUNGE_HOME` ([image][tl-docker], [Dockerfile][tl-dockerfile]) | `docker exec -it [container_name] thelounge add [username]`; the log says "There are currently no users. Create one with thelounge add <name>." ([image][tl-docker], [clientManager.ts][tl-clientmanager]) | `/var/opt/thelounge` |
| soju + gamja | `codeberg.org/emersion/soju`, `codeberg.org/emersion/gamja` ([soju-containers][soju-containers]) | a `soju/config` file (scfg format) | `docker compose exec soju sojuctl user create -username <username> -password <password> -admin` ([soju-containers][soju-containers]) | `/db` and `/uploads` volumes, config at `/soju-config` |
| ZNC | `znc` on Docker Hub ([ZNC image docs][znc-docker-docs]) | `znc.conf`, made by `--makeconf`; later webadmin ([ZNC README][znc-readme]) | `docker run -it -v znc-cfg:/znc-data znc --makeconf` | `/znc-data` |
| Quassel core | none found from the project; linuxserver's `quassel-core` was archived in Dec 2024 ([repo][lsio-quassel]) | files, or `--config-from-environment` ([quassel.cpp][quassel-options]) | the first desktop client runs a wizard: "Create an admin user, select SQLite as your storage backend" ([linuxserver readme][lsio-quassel-readme]); or `quasselcore --add-user` | `/config` |
| WeeChat relay | `weechat/weechat` on Docker Hub; the container repo is archived and moved into the WeeChat repo ([weechat-container][weechat-container]) | `/set` commands, saved to `.conf` files ([quickstart][weechat-quickstart]) | none: one user; set `relay.network.password`, then `/relay add api 9000` ([user guide][weechat-user]) | `/home/user/.weechat` or the XDG folders |
| Kiwi IRC | none found; "pre-built and ready to use installers" and static files ([kiwiirc][kiwi]) | `config.conf` for the gateway, reload with SIGHUP ([webircgateway][kiwi-gateway]) | none: a web client, no accounts | none |
| Home Assistant | `ghcr.io/home-assistant/home-assistant:stable` ([install][ha-linux]) | YAML files and the web UI | onboarding in the browser at `http://<host>:8123`; "There is no way to recover the owner credentials." ([onboarding][ha-onboarding]) | `/config` |
| Jellyfin | `jellyfin/jellyfin` ([container][jellyfin-container]) | web UI | setup wizard: "Set up an administrator account for managing the server." ([wizard][jellyfin-wizard]) | `/config`, `/cache` |
| Vaultwarden | `vaultwarden/server` ([compose][vw-compose]) | env vars (`DOMAIN`, `SIGNUPS_ALLOWED`), then the `/admin` page | `ADMIN_TOKEN` env var; hash it with `docker exec -it vwcontainer /vaultwarden hash` ([admin page][vw-admin]) | `/data` |
| Uptime Kuma | `louislam/uptime-kuma:2` ([install][kuma-install]) | web UI; a few env vars ([env vars][kuma-env]) | "Browse to http://localhost:3001 after started" | `/app/data`; warns about "file locking problems such as those commonly encountered with NFS" |
| ntfy | `binwiederhier/ntfy` ([install][ntfy-install]) | `server.yml`, flags, or env vars ([config][ntfy-config]) | `ntfy user add --role=admin phil`, or users listed in `auth-users` / `NTFY_AUTH_USERS` | `/var/cache/ntfy`, `/etc/ntfy` |
| Gotify | `gotify/server` ([install][gotify-install]) | `config.yml` or `GOTIFY_*` env vars ([config][gotify-config]) | `GOTIFY_DEFAULTUSER_NAME=admin`, `GOTIFY_DEFAULTUSER_PASS=admin`, "Only applied when the database is first created" | `/app/data` |
| Portainer | `portainer/portainer-ce:lts` ([install][portainer-install]) | web UI | "new Portainer instances require a setup token"; it is in the logs: "look for the `setup_token=` line" ([setup][portainer-setup]) | `/data` |
| Jupyter (Docker stacks) | `quay.io/jupyter/...` | files | a token URL in the log, "http://127.0.0.1:8888/lab?token=..."; find it again with `docker logs --tail 3 notebook` ([running][jupyter-docker]) | the work folder |

### Configuration: file, environment, or web UI

Three styles show up:

- **A file in the data folder** (The Lounge, soju, ZNC, ntfy). Easy to back
  up, hard to change from a phone.
- **Environment variables** (Vaultwarden, Gotify, ntfy, Quassel with
  `--config-from-environment`). Easy for compose files and one-click
  platforms. Two traps in the sources:
  - Vaultwarden: once you save in the admin page, `config.json` wins.
    "Values in this file will take precedence over the corresponding
    environment variable" ([Vaultwarden admin page][vw-admin]).
  - Gotify: the default user is "Only applied when the database is first
    created; later changes must be made through the WebUI"
    ([Gotify config][gotify-config]).
  - ntfy: users in `auth-users` are created at start, and a user removed from
    the list is deleted from the database at the next restart
    ([ntfy config][ntfy-config]). So the variable is the truth, every start.
- **The web UI** (Home Assistant, Jellyfin, Uptime Kuma, Portainer, ZNC
  webadmin, The Lounge's network settings). The friendliest for a phone, and
  the only one a hosted user can use.

### First start and the first admin

Five patterns:

1. **A command in the container.** The Lounge (`thelounge add`, which also
   takes `--password` for scripts, [add.ts][tl-add]), soju (`sojuctl user
   create`), ZNC (`--makeconf`), ntfy (`ntfy user add`), Vaultwarden
   (`vaultwarden hash`), Quassel (`--add-user`). This is what honk's `honk
   pair` is.
2. **The first browser to arrive becomes admin.** Home Assistant, Jellyfin,
   and Quassel's first client. The docs of Home Assistant and Jellyfin do not
   warn that the page is open to whoever comes first (checked: no such
   warning in [HA onboarding][ha-onboarding] or [Jellyfin wizard][jellyfin-wizard]).
   This is my reading, not their words: on a server reachable from the
   internet, someone else can finish the wizard before you.
3. **A one-time secret printed to the log.** Jupyter's token: "This token is
   logged to the terminal, so that you can copy/paste the URL into your
   browser" ([Jupyter Server security][jupyter-security]). Portainer's
   `setup_token=` line ([Portainer setup][portainer-setup]).
4. **A password in an environment variable.** Gotify (`admin`/`admin` by
   default), Vaultwarden (`ADMIN_TOKEN`), ntfy (`NTFY_AUTH_USERS` with a
   bcrypt hash).
5. **The platform scripts pattern 1.** Umbrel's The Lounge app has a
   `pre-start` hook that brings the container up and runs
   `thelounge add "${USER_NAME}" --password "${APP_PASSWORD}"` until it works,
   then writes a `.user_created` file so it runs once
   ([Umbrel hook][umbrel-tl-hook]). The app manifest sets
   `defaultUsername: "umbrel"` and `deterministicPassword: true`
   ([umbrel-app.yml][umbrel-tl-manifest]). A Railway template for The Lounge
   does the same with variables: "You set `THELOUNGE_PASSWORD` before
   deploying, and the container creates the account named in
   `THELOUNGE_USER` (default `admin`) on first boot" (the template page's
   words, as read by the fetch tool; [Railway template][railway-tl]).

Lesson for honk: pattern 1 is fine for people with a terminal. Platforms
need a way with no terminal: pattern 3 (a code in the log) or pattern 4 (a
secret from the environment). Pattern 2 is the risky one.

### Listening inside a container

| App | Default listen address | Container advice |
|---|---|---|
| The Lounge | `host: undefined`, "to listen on all interfaces" ([config.js][tl-config]) | publish `9000:9000` |
| soju | `listen ircs://` by default ([config.in][soju-configin]); plain text only on `localhost` unless the scheme says `+insecure` ([soju(1)][soju-man]) | the container config says `listen irc+insecure://` and `listen http+insecure://`, and the compose file publishes `"127.0.0.1:6667:6667"` and `"127.0.0.1:8080:80"` ([compose.yaml][soju-compose], [config][soju-container-config]) |
| Quassel | `--listen` default `::,0.0.0.0` ([quassel.cpp][quassel-options]) | publish `4242:4242` |
| WeeChat relay | `relay.network.bind_address` empty: "connection is possible on all interfaces" ([user guide][weechat-user]) | ranges must match: "-p 1400-1405:1400-1405" ([weechat-container][weechat-container]) |
| Uptime Kuma | `UPTIME_KUMA_HOST` default `::` ([env vars][kuma-env]) | `-p 3001:3001` |
| Gotify | empty: "Leave empty to listen on all interfaces" ([config][gotify-config]) | `-p 80:80` |
| Home Assistant | | `network_mode: host` and `privileged: true` in the official compose ([install][ha-linux]) |

soju's design is the one to copy. Plain text is allowed on `localhost` by
default. To listen on all interfaces without TLS, you must write the word
`insecure` in the URI. The official container does that, and keeps the port
private on the host side.

Behind a proxy, the app must know which peers may set `X-Forwarded-For`:
The Lounge has `reverseProxy: true`; soju has `accept-proxy-ip <cidr...>`, and
"By default, all IPs are rejected"; ntfy has `behind-proxy`, and without it
all visitors are rate limited as if they were one visitor (the fetch tool's
summary of [ntfy config][ntfy-config]).

### Data folder and upgrades

- One folder holds everything: The Lounge "reads and stores all of its
  configuration, logs and other data at `/var/opt/thelounge`"
  ([image][tl-docker]); ZNC "stores its configuration in `/znc-data`"
  ([ZNC image docs][znc-docker-docs]); Vaultwarden `/data`; Gotify: "include
  this directory in your backups" ([Gotify install][gotify-install]).
- soju splits config (`/soju-config`, read only), the database (`/db`) and
  uploads (`/uploads`) ([soju-containers][soju-containers]).
- The Lounge's Dockerfile sets `ENV THELOUNGE_HOME "/var/opt/thelounge"` and
  `VOLUME "${THELOUNGE_HOME}"`, and runs as `node:node`, so "volume contents
  must be owned by that user" (fetch summary of [image][tl-docker]).
- Upgrades are "pull the new image and restart" everywhere. The Lounge's
  install page gives no Docker upgrade steps ([install][tl-install]). soju's
  Quadlet file has an `AutoUpdate` directive, which works only with
  `podman-auto-update` enabled ([soju-containers][soju-containers]).
- `docker stop` sends `SIGTERM`, then `SIGKILL` after "10 seconds for Linux
  containers" by default ([docker stop][docker-stop]). Umbrel gives The Lounge
  `stop_grace_period: 1m` ([Umbrel compose][umbrel-tl-compose]).

honk today (from [docker-image.md](docker-image.md) and `src/config.ts`): the
config is `~/.config/honk/config.json` (no `XDG_CONFIG_HOME`), the Log is in
`$XDG_DATA_HOME/honk/`, state and STS in `$XDG_STATE_HOME/honk/`, the update
cache in `$XDG_CACHE_HOME/honk/`. The image sets `HOME=/home/nonroot`, so one
volume at `/home/nonroot` keeps all of them. It works, but the layout inside
the volume is four nested folders.

## One-click platforms

Checked on 2026-12-02 in each platform's catalog source where one is public.

| Platform | The Lounge | soju | ZNC | Other IRC | Source |
|---|---|---|---|---|---|
| PikaPods | yes, "From $2.65/month" | no | no | Convos | [apps page][pikapods-apps] |
| YunoHost | yes (`thelounge`, level 6) | no: repo `YunoHost-Apps/soju_ynh` exists (last push 2024-12-07) but is not in `apps.toml` | on the wishlist | gamja, Kiwi IRC, Ergo, Convos | [apps.toml][ynh-apps], [wishlist.toml][ynh-wishlist], [soju_ynh][ynh-soju] |
| Umbrel | yes (`thelounge`, v4.4.3) | no | no | none | [umbrel-apps][umbrel-tl] |
| Cloudron | yes (`io.github.thelounge`) | no | no | none | [Cloudron app API][cloudron-api] |
| Unraid (linuxserver templates) | yes (`thelounge.xml`) | no | yes (`znc.xml`) | ngircd | [linuxserver templates][lsio-templates] |
| TrueNAS apps | no | no | no | none | [truenas/apps community][truenas-apps] |
| Railway | community templates (at least two) | not found | not found | | [Railway template][railway-tl] |
| fly.io | not checked: no public catalog found | | | | |

Notes:

- PikaPods: "20% revenue share with project authors where possible", prepaid
  credit "billed by the hour", "$5 welcome credit" ([PikaPods][pikapods]).
  Whether The Lounge's authors take part is not stated.
- linuxserver.io still builds `docker-thelounge` and `docker-znc` (pushed in
  Nov 2026), but archived `docker-quassel-core` (GitHub API, 2026-12-02).
- Every catalog entry for The Lounge needs the first-user step solved by the
  packager (Umbrel's hook, Railway's variables). This is a cost that every
  packager pays again.

**Recommendation:** the cheapest way into these catalogs is an official image
plus a compose file that starts with no terminal step. That means: listen
settings from the environment, one data folder, and a first pairing that
works from the log or from a secret given in the environment.

## Hosted IRC businesses

### IRCCloud

- **What it is.** "IRCCloud essentially provides bouncers as a service"
  ([Libera clients guide][libera-clients]). "The backend is written in Erlang,
  with Redis, PostgreSQL, and Cassandra. The frontend is all JavaScript and
  websockets." "We no longer offer an on-premises enterprise version."
  ([IRCCloud FAQ][icc-faq]). The mobile apps are open source; the server is
  not. Nothing more on the architecture is public that I found.
- **Prices.** Since 9 January 2023: $6.00 a month (solo and team members),
  $60.00 a year (solo); before, $5.00 and $50.00. Reason: "prices everywhere
  have been going up, including our upstream providers"
  ([IRCCloud blog][icc-price-2023]). The pricing page shows Free, Solo and
  Team tiers, but the fetch did not return the numbers
  ([pricing][icc-pricing]).
- **Free plan.** "2 IRC connections"; "Stay connected for 2 hours while
  inactive" ("permanent for first 7 days"); paid plans "Stay connected
  permanently while inactive" ([pricing][icc-pricing]). Libera's guide adds:
  "using a traditional IRC client with IRCCloud is limited to paying users"
  ([Libera clients guide][libera-clients]). Paid users connect other clients
  with a password like `bnc@laptop:abcxyz` ([IRCCloud bouncer post][icc-bouncer]).
- **How networks see its users** ([IRCCloud networks page][icc-networks]):
  - IPv6 ranges `2a03:5180:f::/62`, `2a03:5180:f:4::/63`,
    `2a03:5180:f:6::/64`; IPv4 `5.254.36.56/29`, `5.254.36.104/29`, also in
    machine-readable form at [`/static/hosts.json`][icc-hosts].
  - Each user connects from "their own unique IPv6 address", mapped from the
    user id; this is the "preferred" way for a network to allow IRCCloud.
  - Ident: `[u|s]id[UID]`, `uid123` for free users and `sid456` for paid ones,
    and users cannot change it. Hostnames: `id-1234.highgate.irccloud.com`,
    with forward and reverse DNS.
  - Networks are asked to raise the session limit for these ranges. "If IPv6
    fails, IRCCloud retries over IPv4", and UnrealIRCd counts a /64 as one host
    by default, so networks should set a limit per address.
  - Contact for other arrangements: "james on irc.irccloud.com" or
    team@irccloud.com.
- **Abuse** ([abuse page][icc-abuse]): ban with `*!*id12345@*.irccloud.com`.
  Report ban evasion to abuse@irccloud.com with nicks, hosts, times and logs.
  "We will investigate abuse reports and either warn the user or ban them
  outright in particularly egregious cases." IRCCloud does not share users'
  email or IP addresses with reporters.
- **WEBIRC and identd:** not mentioned on these pages. The ident scheme above
  says "ident-verified", so IRCCloud runs an ident service, but how is not
  public.

### soju-based services

soju's list of "Hosted instances": IRC Today, SourceHut, pico
([hosted.md][soju-hosted]).

| Service | What | Price | Source |
|---|---|---|---|
| chat.sr.ht | "based on the soju IRC bouncer and the gamja webchat client"; "only available for users with a paid sourcehut account"; Libera by default, other networks through "Add network" in the webchat or `/msg BouncerServ network create -addr <hostname>` | sourcehut plans: 4, 8 or 12 euro or dollars a month; chat.sr.ht payment "Required" | [chat.sr.ht][srht-chat], [bouncer usage][srht-bouncer], [pricing][srht-pricing] |
| IRC Today | "Your modern hosted IRC bouncer"; "Our IRC bouncer technology is open source" (links to soju.im); servers "hosted in France" | Free 0 euro (Libera only, 1 week of history), Basic 20 euro a year (all networks, 1 month), Full 50 euro a year (unlimited history) | [IRC Today][irctoday], [pricing][irctoday-pricing] |
| pico | "a private soju instance available to all pico+ users"; web client gamja at chat.pico.sh, terminal client senpai over SSH; "For libera.chat you must ensure you have a libera account" | pico+ "$2 / month", billed yearly | [pico bouncer][pico-bouncer], [pico+][pico-plus] |

soju itself has the switches a provider needs ([soju(1)][soju-man]):

```
db postgres "host=/run/postgresql dbname=soju"   # or sqlite3
max-user-networks 5                               # "By default, there is no limit."
upstream-user-ip 2001:db8::/32                    # one address per user
disable-inactive-user 30d
enable-user-on-auth true
auth oauth2 https://auth.example.org              # or: auth http <url>, auth pam
listen ident://                                   # ident on port 113
```

The per-user IP doc: "This allows upstream networks to easily ban a single
user when a misbehavior is detected, instead of banning the whole bouncer."
The recipe uses `net.ipv6.ip_nonlocal_bind=1` and
`ip route add local 2001:db8::/32 dev lo` ([per-user-ip.md][soju-ip]).

### Others

- **The Lounge** has no hosted offer from its authors ([The Lounge][tl-home]).
  It has `webirc` (per host password), `identd` and `oidentd` settings, a
  `bind` setting for the outgoing address, and `lockNetwork` so users cannot
  change host, port and TLS ([config.js][tl-config], [config docs][tl-configdocs]).
- **Kiwi IRC**: kiwiirc.com lets you "generate a custom client hosted by
  kiwiirc.com" to embed on a website ([kiwiirc][kiwi]). Its gateway advises:
  "Configure WEBIRC for your IRC servers. This will show the users correct
  hostname on your network so that bans work", and "Disable identd lookups
  for webircgateway clients" ([webircgateway][kiwi-gateway]). That is a
  web gateway (no history), not a bouncer.

## What the networks say

### Libera.Chat

- **SASL-only ranges.** "Some IP address ranges are configured to require
  SASL authentication to an existing NickServ account." "These ranges are
  typically used by VPN, cloud-computing, and mobile network providers."
  "These restrictions are not targeted at individual users." A new user on
  such a range must create the account from another address
  ([Libera SASL guide][libera-sasl]). For a hosted honk on a cloud provider,
  this means: assume every Libera user needs a registered account and SASL.
- **Bouncers.** "A bouncer connects to the network on behalf of one or more
  clients." "Each user on a bouncer has their own puppeted client connected on
  the IRC network." ([Libera FAQ][libera-faq]). Channel invite exemptions can
  name "users of a particular shared bouncer"
  ([Libera news, 2022][libera-features-2022]).
- **Limits and exemptions.** No public page gives Libera's per-IP limit or a
  process for bouncer providers. The FAQ says one-to-one bridging "may hit
  connection limits or trip anti-abuse measures. Please contact
  support@libera.chat about such issues", and for bots: "Additional
  exemptions may be allocated when the need for them is demonstrated"
  ([Libera FAQ][libera-faq]). `gateway` cloaks exist for gateway services
  such as Tor, and "You cannot request these cloaks"
  ([Libera cloaks][libera-cloaks]).
- **A warning from history.** Libera asked Element Matrix Services to turn
  off "the portalling bouncer-like feature of the Matrix bridge" and then to
  disable the bridge. Reasons in the post include abusive bots that "were
  consuming a portion of the bridge's connection limit", slow fixes, and a
  privacy leak fixed "without a transparent announcement"
  ([Libera retrospective][libera-matrix-retro]). A hosted service depends on
  the network's trust, and loses it network-wide.

### OFTC

OFTC's "Limit Exceptions" page (as summarized by the fetch tool, which would
not quote it in full): OFTC limits connections per host "to limit the
resources that may be used by misconfigured software"; the error is "No more
connections from this host allowed"; "OFTC has no limitations on users
connecting with two or three clients"; to ask for an exception, email
support@oftc.net with the time of the error, the reason, NAT addresses, how
long you need it, and a reasonable connection ceiling
([OFTC Limit Exceptions][oftc-limits]). No number is given. chat.sr.ht notes
that OFTC "currently does not provide SASL support"
([chat.sr.ht bouncer usage][srht-bouncer]).

### How a server enforces it (Solanum, Libera's ircd)

From Solanum's `reference.conf` (an example config, not Libera's real one)
([Solanum reference.conf][solanum-ref]):

```
class "users" {
	number_per_ip = 3;          /* local users per host */
	number_per_ip_global = 5;   /* network-wide, per host */
	cidr_ipv6_bitlen = 64;
	number_per_cidr = 4;        /* per IPv6 /64 */
};
auth {
	flags = kline_exempt, exceed_limit;   /* an "I-line" that exempts from limits */
};
```

`exceed_limit` is described as "allow user to exceed class user limits".
WEBIRC is a module (`extensions/m_webirc`) and an `auth` block with a
password per gateway; "k/d/x lines, auth blocks, user limits, etc are checked
using the real host/ip" ([m_webirc.c][solanum-webirc]). The IRCv3 spec:
"The `WEBIRC` command allows the WebIRC gateway to pass on the user's actual
IP address and hostname to the IRC server", and it "MUST be the first
command" ([IRCv3 WEBIRC][ircv3-webirc]).

What this means for a hosted honk (my reading): WEBIRC fits a web gateway,
where each IRC connection belongs to one browser at one IP. A bouncer's
connection lives on while the user's phone changes networks, so the "real
IP" is unclear. IRCCloud and soju use one source address per user instead,
plus a fixed ident. That gives the network a stable ban mask per user with
no special config on the network's side, except a higher limit per range.

## Matrix and Zulip as models

### Element

- **Server license.** On 2023-11-06 Element said Synapse and Dendrite move to
  AGPLv3 in new repositories under Element's GitHub organization. Reason: it
  was "losing its ability to compete" with companies that build products on
  Matrix "without the responsibility and costs of maintaining the bulk of
  Matrix". New contributors sign a CLA that lets Element license their work
  commercially. Companies that want to keep changes private must "contact
  Element ... to arrange an alternative license" ([Element blog][element-agpl]).
- **Self-hosted plans.** Community (1 to 100 users, "Free of charge frontend
  and backend", "Open source under AGPL"), Enterprise ("From 100" users,
  "Priced per seat/month"), Sovereign (air-gapped, per deployment)
  ([Element pricing][element-pricing]).
- **Hosted (EMS / Element Cloud).** In 2021: $3 per monthly active user from
  five seats, $4 for Enterprise; "Element Cloud offers multi-tenant based
  hosting, with support for custom DNS" ([Element blog, 2021][element-plans-2021]).
  The EMS FAQ: billing counts users "registered on your server" and active
  more than two days in a month; the homeserver name must be set "at host
  creation time"; to leave, you ask support for a Synapse database snapshot,
  which is possible only "if you use your own domain (Custom DNS)"; customers
  cannot host their own bridges ([EMS FAQ][ems-faq]).
- **Many small servers.** ESS Pro has "a multi-tenancy Matrix hosting
  capability designed for operating many small Matrix homeservers more
  cost-efficiently"; the doc does not say whether tenants share processes
  ([ESS Pro migration][ess-pro]).
- The public matrix.org server is adding premium accounts "To help pay for
  the costs associated with providing a public homeserver"; prices are "not
  yet been finalised" ([matrix.org pricing][matrix-premium]).

Lessons (my reading): sell hosting of the same open code; let customers leave
with their data (EMS ties that to a custom domain); a homeserver per customer
is the simple start, and shared processes come later for cost.

### Zulip

Zulip Cloud Standard is "$6.67 /user/month billed annually or $8 billed
monthly"; self-hosted Business has the same price; and "All plans offer the
same 100% open-source software" ([Zulip plans][zulip-plans]). The page did
not name the license, so I did not confirm it there.

## Multi-tenant shape

### What the others do

| System | Users per process | Storage | Notes |
|---|---|---|---|
| The Lounge | all users in one Node process: `loadUsers()` loads every user at start ([clientManager.ts][tl-clientmanager]) | one SQLite file per user, `logs/<user>.sqlite3` ([sqlite.ts][tl-sqlite]) | `maxHistory` 10000 lines kept in memory per channel, "to reduce the memory usage of the server" ([config.js][tl-config]) |
| soju | all users in one Go process; "Each user has a dedicated goroutine responsible for dispatching all messages" ([architecture.md][soju-arch]) | one database for all (SQLite or PostgreSQL), messages in the db, on disk, or in memory ([soju(1)][soju-man]) | "well-suited for both small and large deployments" ([README][soju-readme]) |
| ZNC | many users in one process | files per user | buffer settings "can greatly increase ZNC's memory usage if you are hosting many users" (fetch summary of [ZNC README][znc-readme]) |
| Quassel core | many users in one core (`--add-user`) | SQLite or PostgreSQL | |
| IRCCloud | one service (Erlang, Redis, PostgreSQL, Cassandra) | shared | the rest is not public |
| EMS | "dedicated EMS servers" (FAQ wording); Element Cloud in 2021: "multi-tenant based hosting" | per homeserver | |

### One process per user, or one process for many

| | One Core per user (process or container) | One multi-user Core |
|---|---|---|
| Memory | about 22 MB (no UI) to 54 MiB (full binary) per user, measured above | about 0.5 MB per user, or 1.4 MB with its own Log, plus one base |
| Isolation | the kernel separates users: a crash, a memory leak, a stuck loop or a bug touches one user; cgroup limits per user | one bug in login, routing or a query can show user A's DMs to user B |
| Noisy neighbors | one user's heavy search or 50-network `/list` uses their own CPU | Bun runs JavaScript on one thread; one user's slow work delays all. WeeChat warns that relay password hashing in its main loop slows WeeChat down ([WeeChat relay protection][weechat-relay-protection]) |
| SQLite | one Log file per user, as today; no change | one file per user (The Lounge) works; one shared file means one writer for everyone |
| Security model | honk's current model stays true: one owner, one data folder, a pairing code | needs user ids in every table, every message and every check |
| Operations | needs a supervisor that starts, stops and routes to each Core; idle Cores can be stopped (as soju's `disable-inactive-user`) | one process to run, but upgrades restart everyone at once |
| Code change | almost none in the Core | a rewrite of the Core's assumptions |

Rough cost, from the measured numbers (an estimate, not a test): 1000 users
as Cores of 30 to 60 MB is 30 to 60 GB of RAM; in one process it would be
about 1.5 GB plus the base. A machine with 64 GB of RAM holds the first case.
At IRCCloud's $6 a month, 1000 paying users is $6000 a month, far more than
that machine costs.

**Recommendation:** keep the Core single-user. A hosted honk runs one Core
per user, in a container with a memory limit and its own volume, behind a
small router that knows "this session belongs to that Core". Revisit a
shared process only if memory becomes the main cost, which at the numbers
above means many thousands of users.

## Licensing

Facts:

- **honk** is MIT: permission "to deal in the Software without restriction,
  including without limitation the rights to use, copy, modify, merge,
  publish, distribute, sublicense, and/or sell copies"
  ([LICENSE](../../LICENSE)). Anyone may run a paid hosted honk, closed
  changes included, if they keep the copyright notice.
- **The Lounge** is MIT ([LICENSE][tl-license], [The Lounge][tl-home]).
  PikaPods sells hosted The Lounge "From $2.65/month" ([PikaPods][pikapods-apps]).
  I found no statement from The Lounge's authors about hosting businesses.
- **soju and gamja** are AGPLv3 ([soju README][soju-readme], [gamja][gamja]).
  AGPL section 13: "if you modify the Program, your modified version must
  prominently offer all users interacting with it remotely through a computer
  network ... an opportunity to receive the Corresponding Source"
  ([soju LICENSE][soju-license]). chat.sr.ht: "Our downstream patches for soju
  are kept in the 'srht' branch of our fork" ([chat.sr.ht][srht-chat],
  [fork][srht-fork]). I found no statement from soju's author on why AGPL was
  chosen.
- **ZNC** is Apache-2.0 ([ZNC][znc-readme]).
- **IRCCloud**: closed server, open mobile apps ([IRCCloud FAQ][icc-faq]).
- **Element**: Apache-2.0 -> AGPLv3 plus a CLA in 2023, with a paid license
  for those who want to keep changes private ([Element blog][element-agpl]).
- **Zulip**: the same open software on every plan, hosted or self-hosted
  ([Zulip plans][zulip-plans]).

What follows from these facts (not legal advice): with MIT, a competitor can
host honk with no duty to share. Element's path shows that changing the
license later is possible, and that it used a CLA so it could also sell other
licenses. Whether honk would need consent from past contributors to change
its license is a legal question this note does not answer.

## The current choices, one by one

| Choice | Blocks easy deploy? | Blocks a hosted business? | Change |
|---|---|---|---|
| Core is single-user | no | no, if hosted as one Core per user | keep |
| Web listener off unless `web.listen` and `web.publicUrl` in the config | a little: a container must edit a file first | no | also read them from flags and env vars |
| Listener accepts only loopback | **yes**: Docker port mapping and a Caddy container can't reach it (measured) | **yes**: the router reaches each Core over a network | allow other addresses behind an explicit opt-in |
| HTTPS from Caddy or Cloudflare Tunnel | no | no: the router ends TLS | keep; ship a compose file with Caddy |
| `trustedProxies` as single addresses | **yes** in Docker: proxy addresses are bridge addresses | same | accept CIDR ranges |
| First login only with `honk pair` in a terminal | no for Docker users (`docker exec` is normal); **yes** for one-click platforms | **yes**: hosted users have no terminal | add a code in the log on first start, and a non-interactive mode |
| 90-day `HttpOnly` cookie | no | no | keep |
| Servers edited by hand, applied at next Core start | **yes** for phone-only users | **yes** | keep ADR 0006 in the Core: `/connect` from any client adds a server at run time |
| Files spread over four XDG folders | a little: works through `HOME` | **yes**: one Core per user wants one folder | add `HONK_HOME` |

### Listen address

**Recommendation:** follow soju. Loopback stays the default and needs no
flag. Any other address needs a word that says you mean it, and the image
sets it:

```json
"web": {
  "listen": "0.0.0.0:8697",
  "allowRemote": true,
  "publicUrl": "https://honk.example.org",
  "trustedProxies": ["172.16.0.0/12"]
}
```

or, for containers, the same from the environment (names are a proposal):

```
HONK_WEB_LISTEN=0.0.0.0:8697
HONK_WEB_ALLOW_REMOTE=1
HONK_PUBLIC_URL=https://honk.example.org
HONK_TRUSTED_PROXIES=172.16.0.0/12
```

Without `allowRemote`, a non-loopback `listen` is an error that names the
setting. The Host check, the Origin check and the session cookie stay the
guard either way. The docs show `-p 127.0.0.1:8697:8697` on the host side,
as soju's compose file does.

### A compose file for the README

```yaml
services:
  honk:
    image: ghcr.io/agustingianni/honk:latest
    command: ["serve"]
    environment:
      HONK_HOME: /data
      HONK_WEB_LISTEN: "0.0.0.0:8697"
      HONK_WEB_ALLOW_REMOTE: "1"
      HONK_PUBLIC_URL: "https://honk.example.org"
      HONK_TRUSTED_PROXIES: "172.16.0.0/12"
    volumes:
      - honk:/data
    restart: unless-stopped
    stop_grace_period: 30s
  caddy:
    image: caddy:2
    ports: ["80:80", "443:443"]
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy:/data
    restart: unless-stopped
volumes:
  honk:
  caddy:
```

```
# Caddyfile
honk.example.org {
    reverse_proxy honk:8697
}
```

Vaultwarden's wiki ships the same shape: the app plus `caddy:2` with a
read-only Caddyfile ([Vaultwarden compose][vw-compose]).

### First pairing in a container

**Recommendation:** three ways, all ending in the same session cookie:

1. As planned, in a terminal: `docker compose exec honk honk pair`. The
   image is distroless, but `exec` of the binary itself needs no shell.
2. New: while no device is paired, `honk serve` prints a pairing code to its
   log at start, as Jupyter and Portainer do:

   ```
   $ docker compose logs honk
   honk serve: no device is paired yet.
   Open https://honk.example.org/pair and enter 482-913
   This code works until the first device pairs. `honk pair` makes a new one.
   ```

   The code still has the rate limits of the main plan. On a plain Docker
   host, reading container logs needs access to Docker, which already means
   control of the machine. On a platform that shows logs in a dashboard, the
   dashboard login guards the code.
3. New, for platforms and the hosted version: `honk pair --code-file
   /run/secrets/honk_pair` (or `HONK_PAIR_CODE_FILE`) reads a code that the
   platform made, as Umbrel gives The Lounge `$APP_PASSWORD`. A file, not a
   plain variable, so the secret does not show in `docker inspect`.

### Adding networks from a phone

The web UI's first version should let a user type `/connect irc.libera.chat`
(and later fill a form), and the Core should keep ADR 0006's rules: the
server is remembered in `state.json` after its first 001, and passwords are
saved only on `/save`. Everyone else does this: The Lounge has its Connect
window (with `lockNetwork` for a provider that allows one network), soju has
`BouncerServ network create` and gamja's "Add network", ZNC has webadmin.
For a hosted version, the Core needs one more setting later: which networks a
user may add (as `lockNetwork` and soju's `max-user-networks`).

### One data folder

**Recommendation:** `HONK_HOME=/data` (or `--home /data`) puts everything in
one place:

```
/data/config.json
/data/logs.db          (+ -wal, -shm, .lock)
/data/state.json
/data/sts.json
/data/channels/
/data/web-sessions.db  (new: pairing and sessions)
```

Without `HONK_HOME`, the XDG paths stay as they are. The Unix socket stays
in the runtime folder (a short path matters there, see server-and-clients.md).

## Do now, and what can wait

**Recommendation, cheap now** (each is small, and each also helps
self-hosters):

1. `HONK_HOME`, as above.
2. Listen settings from flags and env vars, with `allowRemote`.
3. `trustedProxies` as CIDR ranges.
4. The pairing code in the log on first start, and `honk pair --code-file`.
5. Servers added at run time from any client (ADR 0006 in the Core).
6. `GET /healthz` that answers without a session, for Docker `HEALTHCHECK`
   and platforms (the soju image has `HEALTHCHECK CMD ["sojuctl", "help"]`,
   read from its image config).
7. A clean exit on `SIGTERM` within Docker's default 10 seconds: send `QUIT`,
   flush the Log, close the database.
8. `honk export` that writes the data folder (or a SQLite backup of it) to
   one file, and an import. This makes "self-hosted -> hosted -> back" easy;
   EMS shows the cost of not having it.
9. An optional `bindAddress` per server (The Lounge's `bind`). Bun honors
   `localAddress` (measured). Hosted honk later sets one IPv6 address per
   Core.
10. An optional `ident`/username per server that the host can force (for an
    IRCCloud-style `uid123` scheme later).
11. Nothing in the Core that assumes one Core per machine: no fixed port, no
    fixed lock path outside `HONK_HOME`, no global temp files.

**Recommendation, wait:**

- A multi-user Core, user tables, PostgreSQL.
- Signup, billing, quotas, and the router in front of many Cores.
- An ident server, an IPv6 pool, reverse DNS, a published `hosts.json`.
- Talks with Libera and OFTC about limits. Do this before any public launch,
  with a working abuse contact and a per-user ban mask ready.
- WEBIRC (it fits gateways, not bouncers; see above).
- Trusting identity headers from a proxy (Cloudflare Access and similar).
- An admin web UI.

## What I could not confirm

- Libera's real per-IP and per-/64 limits, and whether Libera grants I-lines
  or WEBIRC blocks to commercial bouncer providers. No public page says.
- OFTC's default limit number, and whether OFTC treats bouncer providers
  differently from other requests.
- How IRCCloud runs ident, and whether it uses WEBIRC anywhere.
- IRCCloud's current price on its own pricing page (the fetch returned the
  tiers without numbers; the $6 and $60 come from IRCCloud's 2023 blog post).
- Current EMS and Element Cloud prices; only 2021 prices are public that I
  found.
- Whether any Railway template for soju or ZNC exists, and anything on fly.io.
- An official Quassel core image from the Quassel project.
- Whether the first-run pages of Uptime Kuma create the admin in the browser;
  its install page says only to browse to port 3001.
- The Lounge's and soju's authors' own views on hosting businesses.
- Zulip's license, from its plans page.
- Memory of a real busy user (many channels, many lines) in a honk Core.

## Open decisions for the user

1. **The non-loopback opt-in.** A setting named `allowRemote` (proposed), or
   soju's style of a scheme in the address (`http+insecure://0.0.0.0:8697`),
   or no opt-in at all.
2. **The first pairing without a terminal.** Code in the log, code from a
   file, both, or a password from a file. Suggested: both codes; a password
   comes later, as planned.
3. **Env var names**, and whether every config key gets one (ntfy style) or
   only the few a container needs. Suggested: only the few.
4. **`HONK_HOME` layout**, and whether a plain desktop `honk` ever uses it by
   default, or only when set.
5. **Networks from the web UI** in the first web release, or a release later.
   Suggested: `/connect` in the first one, since the TUI already has it.
6. **An official compose file with Caddy** in the repo, and a Cloudflare
   Tunnel variant.
7. **Which catalogs to target first.** Suggested: the image and compose file
   first, then Umbrel and YunoHost, which list The Lounge and take community
   packages.
8. **Hosted shape** if the business happens: one Core per user (suggested)
   or a multi-user Core.
9. **License.** Stay MIT, or decide on AGPL or a CLA before many outside
   contributions arrive. This is a business decision and may need a lawyer.
10. **A free tier**, and if so, IRCCloud's rule (disconnect after idle
    hours) or IRC Today's (Libera only, short history).

## Sources

### IRC software

- The Lounge, install and upgrade: [tl-install]
- The Lounge Docker image README: [tl-docker]
- The Lounge Dockerfile: [tl-dockerfile]
- The Lounge `defaults/config.js`: [tl-config]
- The Lounge configuration docs: [tl-configdocs]
- The Lounge `server/clientManager.ts`: [tl-clientmanager]
- The Lounge `server/plugins/messageStorage/sqlite.ts`: [tl-sqlite]
- The Lounge `server/command-line/users/add.ts`: [tl-add]
- The Lounge home page: [tl-home]
- The Lounge LICENSE: [tl-license]
- soju docs and source (commit de8690c): [soju-readme], [soju-man], [soju-arch], [soju-ip], [soju-hosted], [soju-configin], [soju-license]
- soju-containers (commit 54cb2ea): [soju-containers], [soju-compose], [soju-container-config]
- gamja: [gamja]
- ZNC: [znc-readme], [znc-docker-docs]
- Quassel command line options: [quassel-options]
- linuxserver quassel-core (archived): [lsio-quassel], [lsio-quassel-readme]
- WeeChat: [weechat-user], [weechat-quickstart], [weechat-relay-protection], [weechat-container]
- Kiwi IRC: [kiwi], [kiwi-gateway]
- Solanum (commit b87fc7bb9c): [solanum-ref], [solanum-webirc]
- IRCv3 WEBIRC: [ircv3-webirc]

### Other self-hosted apps

- Home Assistant: [ha-linux], [ha-onboarding]
- Jellyfin: [jellyfin-container], [jellyfin-wizard]
- Vaultwarden: [vw-admin], [vw-compose]
- Uptime Kuma: [kuma-install], [kuma-env]
- ntfy: [ntfy-install], [ntfy-config]
- Gotify: [gotify-install], [gotify-config]
- Portainer: [portainer-install], [portainer-setup]
- Jupyter: [jupyter-docker], [jupyter-security]
- Docker docs: [docker-ports], [docker-stop]

### Platforms

- PikaPods: [pikapods], [pikapods-apps]
- YunoHost: [ynh-apps], [ynh-wishlist], [ynh-soju]
- Umbrel: [umbrel-tl], [umbrel-tl-compose], [umbrel-tl-manifest], [umbrel-tl-hook]
- Cloudron: [cloudron-api]
- linuxserver Unraid templates: [lsio-templates]
- TrueNAS apps: [truenas-apps]
- Railway template for The Lounge: [railway-tl]

### Hosted services and networks

- IRCCloud: [icc-faq], [icc-pricing], [icc-networks], [icc-hosts], [icc-abuse], [icc-price-2023], [icc-bouncer]
- SourceHut: [srht-chat], [srht-bouncer], [srht-pricing], [srht-fork]
- IRC Today: [irctoday], [irctoday-pricing]
- pico: [pico-bouncer], [pico-plus]
- Libera.Chat: [libera-sasl], [libera-faq], [libera-clients], [libera-cloaks], [libera-features-2022], [libera-matrix-retro]
- OFTC: [oftc-limits]
- Element and Matrix: [element-agpl], [element-pricing], [element-plans-2021], [ems-faq], [ess-pro], [matrix-premium]
- Zulip: [zulip-plans]

### honk (this repo)

- [server-and-clients.md](server-and-clients.md), [docker-image.md](docker-image.md)
- [ADR 0006](../adr/0006-remember-servers-in-state-save-to-config-on-request.md)
- `Dockerfile`, `LICENSE`, `src/config.ts`, `src/irc/protocol/transport.ts`

[tl-install]: https://thelounge.chat/docs/install-and-upgrade
[tl-docker]: https://github.com/thelounge/thelounge-docker
[tl-dockerfile]: https://github.com/thelounge/thelounge-docker/blob/master/Dockerfile
[tl-config]: https://github.com/thelounge/thelounge/blob/master/defaults/config.js
[tl-configdocs]: https://thelounge.chat/docs/configuration
[tl-clientmanager]: https://github.com/thelounge/thelounge/blob/master/server/clientManager.ts
[tl-sqlite]: https://github.com/thelounge/thelounge/blob/master/server/plugins/messageStorage/sqlite.ts
[tl-add]: https://github.com/thelounge/thelounge/blob/master/server/command-line/users/add.ts
[tl-home]: https://thelounge.chat/
[tl-license]: https://github.com/thelounge/thelounge/blob/master/LICENSE
[soju-readme]: https://codeberg.org/emersion/soju/src/branch/master/README.md
[soju-man]: https://soju.im/doc/soju.1.html
[soju-arch]: https://codeberg.org/emersion/soju/src/branch/master/doc/architecture.md
[soju-ip]: https://codeberg.org/emersion/soju/src/branch/master/doc/per-user-ip.md
[soju-hosted]: https://codeberg.org/emersion/soju/src/branch/master/contrib/hosted.md
[soju-configin]: https://codeberg.org/emersion/soju/src/branch/master/config.in
[soju-license]: https://codeberg.org/emersion/soju/src/branch/master/LICENSE
[soju-containers]: https://codeberg.org/emersion/soju-containers
[soju-compose]: https://codeberg.org/emersion/soju-containers/src/branch/master/compose.yaml
[soju-container-config]: https://codeberg.org/emersion/soju-containers/src/branch/master/soju/config
[gamja]: https://codeberg.org/emersion/gamja
[znc-readme]: https://github.com/znc/znc
[znc-docker-docs]: https://github.com/docker-library/docs/blob/master/znc/content.md
[quassel-options]: https://github.com/quassel/quassel/blob/master/src/common/quassel.cpp
[lsio-quassel]: https://github.com/linuxserver/docker-quassel-core
[lsio-quassel-readme]: https://github.com/linuxserver/docker-quassel-core/blob/master/readme-vars.yml
[weechat-user]: https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay
[weechat-quickstart]: https://weechat.org/files/doc/weechat/stable/weechat_quickstart.en.html
[weechat-relay-protection]: https://weechat.org/files/doc/weechat/stable/weechat_user.en.html#relay_protection
[weechat-container]: https://github.com/weechat/weechat-container
[kiwi]: https://github.com/kiwiirc/kiwiirc
[kiwi-gateway]: https://github.com/kiwiirc/webircgateway
[solanum-ref]: https://github.com/solanum-ircd/solanum/blob/main/doc/reference.conf
[solanum-webirc]: https://github.com/solanum-ircd/solanum/blob/main/extensions/m_webirc.c
[ircv3-webirc]: https://ircv3.net/specs/extensions/webirc
[ha-linux]: https://www.home-assistant.io/installation/linux
[ha-onboarding]: https://www.home-assistant.io/getting-started/onboarding/
[jellyfin-container]: https://jellyfin.org/docs/general/installation/container/
[jellyfin-wizard]: https://jellyfin.org/docs/general/post-install/setup-wizard/
[vw-admin]: https://github.com/dani-garcia/vaultwarden/wiki/Enabling-admin-page
[vw-compose]: https://github.com/dani-garcia/vaultwarden/wiki/Using-Docker-Compose
[kuma-install]: https://github.com/louislam/uptime-kuma/wiki/%F0%9F%94%A7-How-to-Install
[kuma-env]: https://github.com/louislam/uptime-kuma/wiki/Environment-Variables
[ntfy-install]: https://docs.ntfy.sh/install/
[ntfy-config]: https://docs.ntfy.sh/config/
[gotify-install]: https://gotify.net/docs/install
[gotify-config]: https://gotify.net/docs/config
[portainer-install]: https://docs.portainer.io/start/install-ce/server/docker/linux
[portainer-setup]: https://docs.portainer.io/start/install-ce/server/setup
[jupyter-docker]: https://jupyter-docker-stacks.readthedocs.io/en/latest/using/running.html
[jupyter-security]: https://jupyter-server.readthedocs.io/en/latest/operators/security.html
[docker-ports]: https://docs.docker.com/engine/network/port-publishing/
[docker-stop]: https://docs.docker.com/reference/cli/docker/container/stop/
[pikapods]: https://www.pikapods.com/
[pikapods-apps]: https://www.pikapods.com/apps
[ynh-apps]: https://github.com/YunoHost/apps/blob/main/apps.toml
[ynh-wishlist]: https://github.com/YunoHost/apps/blob/main/wishlist.toml
[ynh-soju]: https://github.com/YunoHost-Apps/soju_ynh
[umbrel-tl]: https://github.com/getumbrel/umbrel-apps/tree/master/thelounge
[umbrel-tl-compose]: https://github.com/getumbrel/umbrel-apps/blob/master/thelounge/docker-compose.yml
[umbrel-tl-manifest]: https://github.com/getumbrel/umbrel-apps/blob/master/thelounge/umbrel-app.yml
[umbrel-tl-hook]: https://github.com/getumbrel/umbrel-apps/blob/master/thelounge/hooks/pre-start
[cloudron-api]: https://api.cloudron.io/api/v1/apps
[lsio-templates]: https://github.com/linuxserver/templates/tree/main/unraid
[truenas-apps]: https://github.com/truenas/apps/tree/master/ix-dev/community
[railway-tl]: https://railway.com/deploy/the-lounge--thelounge
[icc-faq]: https://www.irccloud.com/faq
[icc-pricing]: https://www.irccloud.com/pricing
[icc-networks]: https://www.irccloud.com/networks
[icc-hosts]: https://www.irccloud.com/static/hosts.json
[icc-abuse]: https://www.irccloud.com/abuse
[icc-price-2023]: https://blog.irccloud.com/2023-price-increase/
[icc-bouncer]: https://blog.irccloud.com/bouncer/
[srht-chat]: https://man.sr.ht/chat.sr.ht/
[srht-bouncer]: https://man.sr.ht/chat.sr.ht/bouncer-usage.md
[srht-pricing]: https://sourcehut.org/pricing/
[srht-fork]: https://git.sr.ht/~bitfehler/soju/tree/srht
[irctoday]: https://irctoday.com/
[irctoday-pricing]: https://irctoday.com/pricing
[pico-bouncer]: https://pico.sh/bouncer
[pico-plus]: https://pico.sh/plus
[libera-sasl]: https://libera.chat/guides/sasl
[libera-faq]: https://libera.chat/guides/faq
[libera-clients]: https://libera.chat/guides/clients
[libera-cloaks]: https://libera.chat/guides/cloaks
[libera-features-2022]: https://libera.chat/news/new-and-upcoming-features
[libera-matrix-retro]: https://libera.chat/news/matrix-bridge-disabled-retrospective
[oftc-limits]: https://www.oftc.net/LimitExceptions/
[element-agpl]: https://element.io/blog/element-to-adopt-agplv3/
[element-pricing]: https://element.io/pricing
[element-plans-2021]: https://element.io/blog/simpler-plans-for-element-on-premise-and-cloud/
[ems-faq]: https://docs.element.io/latest/element-cloud-documentation/frequently-asked-questions/
[ess-pro]: https://docs.element.io/latest/element-server-suite-pro/migration/ess-classic-to-ess-pro/
[matrix-premium]: https://matrix.org/homeserver/pricing/
[zulip-plans]: https://zulip.com/plans/
