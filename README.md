# honk

An IRC client for your terminal, built around the keyboard. Built with
[Bun](https://bun.sh) and [OpenTUI](https://github.com/anomalyco/opentui).

![honk showing the #honk channel, a list of servers and channels, and a user list](site/demo.png)

**[Documentation](https://agustingianni.github.io/honk/docs/)** -
[Website](https://agustingianni.github.io/honk/) -
[Changelog](CHANGELOG.md)

## Install

On macOS or Linux:

```sh
curl -fsSL https://agustingianni.github.io/honk/install.sh | sh
```

The [script](site/install.sh) picks the binary for your OS and CPU, checks its
SHA-256 checksum, and puts it in `~/.local/bin`, without sudo. On Alpine, run
`apk add libstdc++ libgcc` first. honk tells you when a new version is out, and
`honk upgrade` installs it.

To download a binary yourself, check where it came from, or run honk with
Docker (also on Windows), see
[Install](https://agustingianni.github.io/honk/docs/start/install/) and
[Run with Docker](https://agustingianni.github.io/honk/docs/start/docker/).

## First run

```sh
honk
```

The first time, a welcome screen asks for your nick and a network, such as
Libera.Chat or OFTC. Or connect from the command line:

```sh
honk --server irc.libera.chat --nick your_nick --channel '#honk'
```

To look around first, without connecting anywhere, run `honk --demo`.

## Keys

| Key | Does |
|---|---|
| Ctrl+O | Open the omnibox: jump to a channel, DM or nick, or run a command |
| Alt+Up, Alt+Down | Previous or next channel or DM |
| Tab | Complete a nick, channel or command |
| Ctrl+F | Search your chat logs |
| Alt+1 to Alt+9 | Go to a pinned channel or DM |
| Ctrl+B | Show or hide the sidebar |
| `/help` | List every command |
| `/settings` | Change settings, with each one's help next to it |
| Alt+W, `/part` | Leave this channel, or close this DM |
| Ctrl+C | Clear the input (Up brings the text back); on an empty input, press it twice to quit |
| `/quit` | Quit honk |

On macOS, Alt is Option, and your terminal must send it as Alt: see
[Option on macOS](https://agustingianni.github.io/honk/docs/using/keys/#option-on-macos).
In any terminal, Ctrl+X and then the key's letter or digit does the same as an
Alt key, such as Ctrl+X W for Alt+W. To change a key, or to find an action's
name such as `closeBuffer`, see
[Change the keys](https://agustingianni.github.io/honk/docs/using/keys/#change-the-keys).

## What you get

- Several servers at once, with TLS by default, SASL login and bouncers.
- A log of your chats on disk, so scrollback survives a restart, and Ctrl+F
  searches it.
- Desktop notifications for mentions and DMs, even over SSH, and the number of
  unread mentions in the terminal title.
- Tor, SOCKS5 and HTTP proxies, for every server or only one.
- An ignore list, the usual channel operator commands, DCC, and image previews
  that download nothing until you ask.
- More than 60 color themes, a settings screen, and a JSON schema for the
  config file, so your editor catches a wrong key.

See also
[what honk does not do yet](https://agustingianni.github.io/honk/docs/reference/limits/).

## Documentation

The docs at **https://agustingianni.github.io/honk/docs/** cover everything:

- **Start here:** [Install](https://agustingianni.github.io/honk/docs/start/install/),
  [Connect to a server](https://agustingianni.github.io/honk/docs/start/connect/),
  [Run with Docker](https://agustingianni.github.io/honk/docs/start/docker/)
- **Using honk:** [Keys](https://agustingianni.github.io/honk/docs/using/keys/),
  [Commands](https://agustingianni.github.io/honk/docs/using/commands/),
  [Pinned buffers](https://agustingianni.github.io/honk/docs/using/pins/),
  [Log and search](https://agustingianni.github.io/honk/docs/using/log/),
  [Mouse and links](https://agustingianni.github.io/honk/docs/using/mouse/)
- **Configuration:** [Settings screen](https://agustingianni.github.io/honk/docs/config/settings/),
  [The config file](https://agustingianni.github.io/honk/docs/config/config-file/),
  [Nicks and login](https://agustingianni.github.io/honk/docs/config/nicks-and-login/),
  [Notifications](https://agustingianni.github.io/honk/docs/config/notifications/)
- **Guides:** [Proxy and Tor](https://agustingianni.github.io/honk/docs/guides/proxy-and-tor/),
  [Over SSH](https://agustingianni.github.io/honk/docs/guides/over-ssh/)

The site is built from the Markdown files in
[`docs-site/src/content/docs/`](docs-site/src/content/docs/). Read the docs on
the site: in the files, the links between pages lead nowhere.

## Community

Ask questions and talk about honk in `#honk` on Libera.Chat. honk can take you
there:

```sh
honk --nick yournick ircs://irc.libera.chat/#honk
```

Answers may take a few hours. For a bug, open an
[issue](https://github.com/agustingianni/honk/issues) so it is not lost.
Everyone follows the [code of conduct](CODE_OF_CONDUCT.md).

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to set up, test, and send a
pull request, and how the website, the docs, and releases work.

## License

[MIT](LICENSE)
