---
title: Install
description: Install honk on macOS or Linux, check the download, upgrade, and uninstall.
---

On macOS or Linux:

```sh
curl -fsSL https://agustingianni.github.io/honk/install.sh | sh
```

Then run `honk`. If your shell says "command not found", `~/.local/bin` is not on
your PATH yet: the script prints the line to add to your shell's startup file.

On Alpine and other musl-based distros, honk needs the C++ runtime first, and
base Alpine has `wget` but no `curl`:

```sh
apk add libstdc++ libgcc
wget -qO- https://agustingianni.github.io/honk/install.sh | sh
```

The [script](https://github.com/agustingianni/honk/blob/main/site/install.sh) picks the binary for your OS and CPU, checks its
SHA-256 checksum, and puts it in `~/.local/bin`. It never uses sudo and never
edits your shell config. It also writes a small file,
`~/.local/state/honk/receipt.json`, that records where it put honk, so that a
later `honk upgrade` only replaces a copy this script installed. Settings:

- `HONK_VERSION=v0.1.0` installs that release instead of the latest one.
- `HONK_INSTALL_DIR=~/bin` installs into another folder.

```sh
curl -fsSL https://agustingianni.github.io/honk/install.sh | HONK_VERSION=v0.1.0 sh
```

## Install by hand

Download `honk-<os>-<cpu>.gz` from the
[latest release](https://github.com/agustingianni/honk/releases/latest) and
unpack it.
Use `curl` rather than a browser: on macOS, a file downloaded in a browser is
quarantined, and Gatekeeper blocks it because the binary is not signed.

```sh
# Pick one: darwin-arm64 (Apple Silicon), darwin-x64, linux-x64, linux-arm64,
# linux-x64-musl or linux-arm64-musl (Alpine and other musl-based distros)
PLATFORM=darwin-arm64

mkdir -p ~/.local/bin
curl -fL -o /tmp/honk.gz \
  "https://github.com/agustingianni/honk/releases/latest/download/honk-$PLATFORM.gz" &&
  gunzip -c /tmp/honk.gz > ~/.local/bin/honk.new &&
  chmod +x ~/.local/bin/honk.new &&
  mv ~/.local/bin/honk.new ~/.local/bin/honk
```

Each step runs only if the one before it worked, so a failed download leaves
an installed honk as it was. `honk upgrade` does not replace a copy installed
by hand, because only the install script records where it put honk. To
upgrade, repeat these steps.

If you downloaded it in a browser anyway, remove the quarantine flag:

```sh
xattr -d com.apple.quarantine ~/.local/bin/honk
```

## Check a download

Each release has a `SHA256SUMS` file with the checksum of each `.gz` file.
Both the `.gz` files and the binaries inside them are signed with a build
provenance attestation. To check that your binary was built by this repo's
release workflow from a tagged commit:

```sh
gh attestation verify ~/.local/bin/honk -R agustingianni/honk
```

## Upgrade

If you installed honk with the install script, upgrade it with:

```sh
honk upgrade
```

It downloads the latest release and checks it the same way the install script
does: the checksum, and the attestation when `gh` is installed and logged in.
Then it replaces the binary. A honk that is already running keeps working.

`honk upgrade` only replaces the copy that the install script recorded in
`~/.local/state/honk/receipt.json`. If you installed honk another way, upgrade
it that way, or run the install script again.

In honk v0.2.0 and older, `honk upgrade` hangs after
`downloading honk-...gz`. Upgrade those once with the install script above,
with the same `HONK_INSTALL_DIR` if you set one. Later versions upgrade
themselves.

Once a day at most, honk asks GitHub in the background for the latest release
tag. When there is a newer one, the status bar at the bottom shows it, such as
`v0.3.0 available: honk upgrade`, and the status buffer explains it. It only
reads the tag: nothing is downloaded until you run `honk upgrade`. To turn the
check off, set `HONK_NO_UPDATE_CHECK=1`. It is also off when `CI` is set, in
`--demo`, and when the config sets a [proxy](/honk/docs/guides/proxy-and-tor/).

To check now, type `/update`, or pick `App: Check for Updates` in the omnibox
(Ctrl+O, then `>`). It asks GitHub at once, and answers in the buffer on screen,
also when you have the latest release:

```
honk v0.3.0 is the latest release.
```

`HONK_NO_UPDATE_CHECK` and `CI` do not stop a check you ask for. A proxy in the
config and `--demo` still do.

While a newer release is known, the omnibox also has `App: What's New in
v0.3.0`. It opens the release notes the way a clicked link opens (see
[Clicked links](/honk/docs/using/mouse/#clicked-links)). When honk has no way to open a link, such as over ssh, it shows
the link in the buffer on screen instead.

`HONK_UPGRADE_HINT` names the command that upgrades a copy that `honk upgrade`
must not replace. Then `honk upgrade` refuses and names that command, and so
does the notice. The Docker image sets it, and has the update check off, so
there only `honk upgrade` shows it:

```
$ docker run --rm ghcr.io/agustingianni/honk upgrade
honk: error: honk upgrade cannot replace this copy. To upgrade, run: docker pull ghcr.io/agustingianni/honk:latest
```

Behind a proxy, `honk upgrade` and the update check use `HTTPS_PROXY` (or
`ALL_PROXY`) and skip the hosts in `NO_PROXY`, like curl does.

## Uninstall

If you installed honk with the install script, delete the binary, the install
receipt and the update check's cache:

```sh
rm ~/.local/bin/honk
rm -rf ~/.local/state/honk ~/.cache/honk
```

If you installed into another folder with `HONK_INSTALL_DIR`, delete `honk`
from there instead. If you set `XDG_STATE_HOME` or `XDG_CACHE_HOME`, the other
two folders are `$XDG_STATE_HOME/honk` and `$XDG_CACHE_HOME/honk`.

The log of your chats is in `~/.local/share/honk/` (or `$XDG_DATA_HOME/honk/`).
Delete it too if you don't want to keep it.

Your config is in `~/.config/honk/`. It can hold server passwords, so delete it
too if you don't need it. If you installed honk another way, remove it that way.
