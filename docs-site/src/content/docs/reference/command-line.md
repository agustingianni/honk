---
title: Command line
description: The options, subcommands and environment variables honk takes.
---

`honk --help` prints this:

```text
honk: an IRC client for your terminal

Usage:
  honk [options]          start honk
  honk [options] url      connect to the server in an irc:// or ircs:// URL,
                          such as ircs://irc.libera.chat/#libera
  honk open-link url      the same, for a link handler: takes exactly one
                          URL and no options
  honk upgrade            install the latest release, if the install script
                          installed honk

Options:
  --server host[:port]    connect to this server (TLS unless --no-tls or port
                          6667; port 6697 by default),
                          or give an irc:// or ircs:// URL
  --port port             the server's port
  --nick nick             your nick
  --channel name          join this channel (repeat for more channels)
  --password password     log in with SASL
  --sasl                  use SASL (needs --password, or a password, passwordCommand or saslExternal in the config)
  --no-tls                connect without TLS
  --config path           read this config file, not ~/.config/honk/config.json
  --theme name            use this color theme, such as nord
  --timestamps format     the time on chat lines: HH:mm, HH:mm:ss, "h:mm a"
                          or none
  --ascii                 draw only ASCII symbols, for fonts or terminals
                          that show the Unicode ones wrong
  --no-mouse              leave the mouse to the terminal, to select text
  --demo                  the offline demo, with made-up networks and people
  -v, --version           print the version
  -h, --help              print this help

Environment:
  HONK_NO_UPDATE_CHECK=1  do not check for new releases
  HONK_UPGRADE_HINT=cmd   the command that upgrades this copy: honk upgrade
                          names it instead of replacing honk (the Docker
                          image sets it to docker pull)

More: https://agustingianni.github.io/honk/docs/
```

TLS is on by default. Inside honk, type `/help` for the commands (see
[Commands](/honk/docs/using/commands/)), and `/help connect` for one of them.
`--timestamps` takes the values of [Timestamps](/honk/docs/config/appearance/#timestamps).

## Files

| What | Where |
|---|---|
| The config file | `~/.config/honk/config.json`, or the file `--config` names |
| The log of your chats | `$XDG_DATA_HOME/honk/logs.db`, or `~/.local/share/honk/logs.db` (see [Log and search](/honk/docs/using/log/)) |
| What honk remembers between runs, such as servers you added | `$XDG_STATE_HOME/honk/`, or `~/.local/state/honk/` |
| The update check's cache | `$XDG_CACHE_HOME/honk/`, or `~/.cache/honk/` |

## Environment variables

| Variable | Does |
|---|---|
| `HONK_NO_UPDATE_CHECK=1` | No check for new releases (see [Install](/honk/docs/start/install/)) |
| `HONK_UPGRADE_HINT=cmd` | The command `honk upgrade` names instead of replacing honk |
| `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` | The proxy `honk upgrade` and the update check use (see [Install](/honk/docs/start/install/)) |
| `NODE_EXTRA_CA_CERTS=file` | More certificate authorities to trust for an `https://` proxy (see [Proxy and Tor](/honk/docs/guides/proxy-and-tor/)) |
| `XDG_DATA_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` | Move the folders in [Files](#files) |

The install script takes two more:

| Variable | Does |
|---|---|
| `HONK_VERSION=v0.1.0` | Install that release instead of the latest one |
| `HONK_INSTALL_DIR=~/bin` | Install into another folder than `~/.local/bin` |
