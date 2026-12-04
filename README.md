# honk

A terminal IRC client, built with [Bun](https://bun.sh) and [OpenTUI](https://github.com/anomalyco/opentui).

## Install

On macOS or Linux:

```sh
curl -fsSL https://agustingianni.github.io/honk/install.sh | sh
```

The [script](site/install.sh) picks the binary for your OS and CPU, checks its
SHA-256 checksum, and puts it in `~/.local/bin`. It never uses sudo and never
edits your shell config. It also writes a small file,
`~/.local/state/honk/receipt.json`, that records where it put honk, so that a
later `honk upgrade` only replaces a copy this script installed. Settings:

- `HONK_VERSION=v0.1.0` installs that release instead of the latest one.
- `HONK_INSTALL_DIR=~/bin` installs into another folder.

```sh
curl -fsSL https://agustingianni.github.io/honk/install.sh | HONK_VERSION=v0.1.0 sh
```

On Alpine and other musl-based distros, honk needs the C++ runtime first:

```sh
apk add libstdc++ libgcc
```

### Install by hand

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

### Check a download

Each release has a `SHA256SUMS` file with the checksum of each `.gz` file.
Both the `.gz` files and the binaries inside them are signed with a build
provenance attestation. To check that your binary was built by this repo's
release workflow from a tagged commit:

```sh
gh attestation verify ~/.local/bin/honk -R agustingianni/honk
```

### Run with Docker

From 0.3.0 on, each release is also a Docker image for amd64 and arm64, at
`ghcr.io/agustingianni/honk`. Nothing is installed, so it is a quick way to try
honk, and the way to run it on Windows (with Docker Desktop).

Try the demo, with made-up networks and people:

```sh
docker run -it --rm ghcr.io/agustingianni/honk --demo
```

Connect to a real server. Without `--nick`, your nick is `guest`. The `honk`
volume keeps your config, Log and state between runs:

```sh
docker run -it --rm -v honk:/home/nonroot \
  ghcr.io/agustingianni/honk --nick yournick ircs://irc.libera.chat/#libera
```

The image runs as a user without root (65532), and has no shell and no package
manager: only honk, its renderer library and the C library, on Google's
[distroless](https://github.com/GoogleContainerTools/distroless) base. honk's
update check is off; to upgrade, pull the image again. In Windows Terminal, add
`-e COLORTERM=truecolor` for full color.

To limit the container further, add these flags. honk works with all of them,
and the release tests the image with them:

```sh
docker run -it --rm --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --pids-limit=64 --memory=512m -v honk:/home/nonroot \
  ghcr.io/agustingianni/honk --nick yournick ircs://irc.libera.chat/#libera
```

- `--read-only`: honk cannot change any file in the image. It writes only to
  the `honk` volume.
- `--cap-drop=ALL` and `--security-opt=no-new-privileges`: honk gets no Linux
  capabilities and cannot gain any.
- `--pids-limit` and `--memory`: a ceiling on threads and memory. honk uses
  about 55 MB and 16 threads.
- For the demo, add `--network=none` too, since it never connects anywhere.

To check that the image was built by this repo's release workflow:

```sh
gh attestation verify oci://ghcr.io/agustingianni/honk:0.3.0 -R agustingianni/honk
```

The tags are the version (`0.3.0`), the newest patch of a minor version
(`0.3`), and `latest`.

### Upgrade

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
`--demo`, and when the config sets a [proxy](#proxy-and-tor).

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

### Uninstall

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

## Usage

Connect to one server from the command line:

```sh
honk --server irc.libera.chat --nick goose --channel '#libera'
honk ircs://irc.libera.chat/#libera
```

A link on the command line may come from a web page, so honk does not join its
channels by itself. It opens `#libera` and shows "Press Enter to join #libera on
irc.libera.chat." Press Enter there to join. A channel in your config, or one
honk remembers for that server, joins as usual. So does a `--channel` that you
type, and a link that you type with `/connect`.

Or start honk and connect from inside it. With no servers, honk opens on a
welcome screen: choose your nick, then Libera.Chat, OFTC, another server, or the
demo, and press Enter. Once honk logs in, the server's channel list opens. To
type a command there instead, type `/`. honk uses TLS on port 6697 and your
user name as the nick, unless you give a port or a nick:

```
/connect ircs.overthewire.org #wargames
/connect irc.libera.chat #libera alex
```

honk tells the words apart by how they look: digits are a port, a word that
starts with `#` or `&` is a channel, and the first other word after the host is
your nick. So the word after the port is your nick. In irssi
(`/connect host port password nick`) and HexChat (`/server host port password`),
that word is a password:

```
/connect irc.example.org 6697 secret
```

In honk, this logs in with the nick `secret` and no password. A password of
only digits is read as a second port, so `/connect irc.example.org 6697 123456`
stops with an error. honk ignores a password in a URL, such as
`ircs://alex:secret@irc.example.org`.

`/connect` cannot take a password. To log in with one, start honk with
`--password`: `honk --server irc.example.org --nick alex --password secret`.
Then type `/save` to keep the server and its password (see below). Or add the
server with `/connect`, type `/save`, and add `"password"` (SASL) or
`"serverPassword"` to that server in your config file.

`/connect` also takes the forms that web pages and other clients print, such as
`/connect -ssl ircs.overthewire.org 6697`, `irc.libera.chat/6697`, and
`ircs://` or `irc://` URLs. An IPv6 host goes in brackets when a port follows it,
as in `/connect [2001:db8::1]:6697` or `ircs://[2001:db8::1]/`; alone it needs
none: `/connect 2001:db8::1`. honk uses TLS on any port, except 6667, which
means plain text. To connect without TLS on another port, add `-notls`. If the
port has no TLS, honk stops and shows the command to type:

```
irc.example.org:7000 does not offer TLS.
honk stopped reconnecting.
Without TLS, anyone on the network path can read your messages. To connect anyway, type:
  /connect -notls irc.example.org 7000
Or add this to the server in your config, then start honk again:
  "tls": false
```

The same rule holds for `--server` and for a server in the config file. So a
config server with `"port": 6667` and no `"tls"` connects without TLS; add
`"tls": true` if your server offers TLS on 6667. honk checks the port in plain
text, with `CAP LS`, only after a TLS hello fails, and never for a server that
asked for TLS with STS.

honk remembers a server you add with `/connect` or `--server`, once it logs
you in. At the next start, it comes back with the channels you were in, and it
connects if it was connected when you quit honk:

```
Connected to ircs.overthewire.org:6697 (TLS) as goose.
honk will remember ircs.overthewire.org and connect to it at the next start.
To keep it in your config file, type:
  /save
To forget it, type this here:
  /close
```

After `/disconnect`, it comes back disconnected. Typing `/close` in its
*status forgets it; Alt+W or a middle click closes it for this run only. honk keeps these servers in its state file,
`~/.local/state/honk/state.json`, not in your config, with one list for each
config file: `honk --config test.json` does not connect to the servers you use
every day. honk never saves a password there, so a server you first add with
`--password` is not kept in state.json: type `/save` to keep it in your config
file. If you later add the same host and port to your config, the config's
entry replaces the remembered one.

A server you open with a link, such as `honk ircs://irc.example.org/#rust`,
is for this run only, because a web page can make that link. honk does not
open it at the next start. A link to a server honk remembers or has in the
config uses that server, and its nick changes nothing that honk saves. Its
channels wait for you to press Enter in them. `/save` keeps a server from a
link.

To keep the server in your config file instead, type `/save`. honk adds it
to `"servers"`, with the channels you are in:

```
/save
Saved OverTheWire to /Users/goose/.config/honk/config.json.
```

```json
{ "id": "ircs.overthewire.org", "name": "OverTheWire", "host": "ircs.overthewire.org", "nick": "goose", "channels": ["#wargames"] }
```

`/save` also saves the login honk uses on that server, if it has one: from
`--password`, or an account you just made with `/register`:

```
/register * correct-horse
Registered the account goose: Account successfully registered.
Until honk quits, it logs in as goose each time it reconnects to HonkLab.
Type /save to log in at every start.
/save
Saved HonkLab to /Users/goose/.config/honk/config.json.
```

The entry then has `"password"` and `"authMethod": "sasl"`, and after
`/register` also `"username"`, so honk logs in at every start. honk never prints the password. When the file
gets a password, honk makes it mode 0600, so only you can read it.

When the server is in your config file already, `/save` updates its entry. It
writes only what you changed with a command since honk started: the login from
`/register` or `/verify`, and a `tlsFingerprint` from `/trust`. Your other keys
stay as you wrote them, also `"nick"`, and also a password you changed in the
file while honk ran:

```
/save
Updated HonkLab in /Users/goose/.config/honk/config.json.
```

```json
{ "id": "lab", "host": "lab.example", "nick": "goose", "username": "goose", "password": "correct-horse" }
```

The entry had `"id"`, `"host"` and `"nick"`; `/save` added the last two keys.
When nothing changed, it says "HonkLab in ... is already up to date." and
writes nothing.

honk changes your config file only when you type `/save`, `/ignore` or
`/unignore`, pick a theme, or change a setting in `/settings`. It reads the
file again at that moment, so your own edits are kept. It keeps your
spacing and the order of your keys, and writes nothing if the file is not
valid JSON.

After you edit the servers in your config file, type `/reload` to use them
without a restart. honk matches servers by `"id"`: a new entry connects, a
removed one closes, and a server whose host, port, nick or login changed
connects again. Give each entry an `"id"`: without one, honk names it by its
place in the list, so moving entries changes them. Say you moved OverTheWire to your soju bouncer:

```json
{ "id": "otw", "name": "OverTheWire", "host": "bouncer.lan", "port": 6667, "tls": false,
  "nick": "goose", "username": "goose/overthewire", "password": "hunter2", "authMethod": "sasl",
  "channels": ["#social"] }
```

```
/reload
Reloaded /Users/goose/.config/honk/config.json: reconnected OverTheWire.
```

A new channel in `"channels"` is joined without a new connection. A server you
disconnected takes the new settings and stays disconnected. Servers you added
with `/connect` stay. A login from `/register` and a pin from `/trust` that you
have not saved yet are kept, and so are `--server`, `--nick` and `--password`
from the command line. If the file is missing or not valid, honk says why and
changes nothing.

`/reload` also applies the other settings of the file, such as `"joinPart"`,
`"highlights"`, `"theme"` and `"keys"` (see [Change the keys](#change-the-keys)),
and names each one it changed. A few can change only when honk starts: today
`"notifications"`, `"title"` and `"programStatus"`. `/reload` says so, at each
`/reload` until the next start:

```
/reload
Reloaded /Users/goose/.config/honk/config.json: changed "joinPart" and "theme".
"title" changes when honk starts again.
```

`"logs"`, `"dcc"` and `"images"` are read only when honk starts.

At the next start, honk opens on the buffer you had on screen when you quit,
such as `#rust` on libera. A channel shows once honk has joined it; until then
you see its server's *status. If that channel is no longer in your config, or
honk can't join it, honk opens as before: on the first channel it joins.

To look around first, without connecting anywhere, run the offline demo. It has
made-up networks, channels and people, and sends nothing over the network:

```sh
honk --demo
```

Flags: `--server host[:port]`, `--port`, `--nick`, `--channel` (can repeat),
`--password` (uses SASL), `--sasl` (needs `--password`, or a `password`, `passwordCommand` or `saslExternal` for that server in the config), `--no-tls`, `--config path`, `--theme`,
`--timestamps` (see [Timestamps](#timestamps)), `--ascii`, `--no-mouse`, `--demo`, `--version` (or `-v`), `--help` (or `-h`).
TLS is on by default. Type `/help` inside the client for the commands, and
`/help connect` for one of them.

While you type a command, honk shows dimmed after the cursor the arguments
still to type, what the command does and, before any argument, an example:

```
❯ /join   <#channel>[,#more] [key]  - Join channels  e.g. /join #rust
❯ /connect irc.libera.chat   [port] [nick] [#channel...]  - Connect to a server
```

On a narrow screen it shows what fits, the arguments first. Flags such as
`-notls` show while you type a `-`.

`/topic` works on the channel you are in, or on the one you name first, from any
buffer of that server:

```
/topic Release on Friday          sets the topic of this channel
/topic #rust Release on Friday    sets the topic of #rust
/topic #rust                      shows the topic of #rust
/topic -delete #rust              clears the topic of #rust
```

A topic that starts with a channel name names the channel twice:
`/topic #rust #rust is the place`.

`/echo` shows your own text in the buffer you are in, and sends nothing. honk
does not keep it in the Log, so it is gone at the next start:

```
/echo deploy at 5
```

Some commands also answer to the names other IRC clients use, so a line from
an irssi or HexChat setup works as it is: `/quote` is `/raw`, and `/ns` and
`/cs` message NickServ and ChanServ. There is no `/server`: in those clients its
third word is the server password, and `/connect` would send it as your nick.

```
/ns identify goose hunter2    same as /msg NickServ identify goose hunter2
/cs op #honk                  same as /msg ChanServ op #honk
```

They hide a password as `/msg NickServ` does.

For channel operators, honk has the usual commands. Each works on the channel
you are in, and `/help kick` explains one:

```
/kick troll spam            remove troll from this channel, with a reason
/ban troll                  ban troll; /unban takes the ban away
/kickban troll              ban troll, then kick them
/op alice bob               make alice and bob operators; /deop undoes it
/voice alice                let alice talk in a moderated channel; /devoice undoes it
/halfop alice               give alice halfop; /dehalfop undoes it
/mode +m                    set a channel mode
/banlist                    show the ban, exception, invite and quiet lists
/invite alice               invite alice to this channel
```

To look people up, use `/whois`, `/whowas` (for someone who left), `/who` and
`/names`.

### Open irc:// links with honk

To open `irc://` and `ircs://` links from your browser in honk, make honk the
handler for them. The handler runs `honk open-link <url>`. This command takes
exactly one `irc://` or `ircs://` link and no options, so a web page cannot add
a flag such as `--config` to it. The link then opens like
`honk ircs://irc.libera.chat/#rust`: its channels wait for you to press Enter,
and honk does not keep the server for the next start. Anything else stops with
an error and exit code 2:

```
$ honk open-link ircs://irc.example.org/ --config /tmp/evil.json
honk open-link: takes one irc:// or ircs:// link and no options, but got 3 words.
```

honk needs a terminal, so on Linux the handler starts one. Save this as
`~/.local/share/applications/honk.desktop`:

```ini
[Desktop Entry]
Type=Application
Name=honk
Comment=IRC client for your terminal
Exec=honk open-link %u
Terminal=true
NoDisplay=true
MimeType=x-scheme-handler/irc;x-scheme-handler/ircs;
```

Then make it the handler for both schemes:

```sh
xdg-mime default honk.desktop x-scheme-handler/irc
xdg-mime default honk.desktop x-scheme-handler/ircs
```

`Terminal=true` opens honk in your desktop's default terminal. If `honk` is not
on the `PATH` of your desktop session, give its full path in `Exec`, such as
`Exec=/home/you/.local/bin/honk open-link %u`. Each link starts a new honk; honk
does not hand the link to one that is already running.

If honk refuses a link, it exits at once, and the terminal may close before you
can read why. To see the error, run the same command in a terminal, such as
`honk open-link 'ircs://irc.example.org/#chat'`.

On macOS, a link handler must be an app, and honk has none. Copy the link
and paste it into honk with `/connect`, which takes the same links:

```
/connect ircs://irc.libera.chat/#honk
```

### Keys

| Key | What it does |
|---|---|
| Ctrl+K | Open or close the omnibox: switch buffers, join channels, run actions |
| Ctrl+F | Search your chat logs (see [Search](#search)) |
| Ctrl+B | Show or hide the sidebar |
| Alt+U, Ctrl+X U | Show or hide the user list |
| Alt+H, Ctrl+X H | Show only the pinned and unread buffers in the sidebar, or all of them (see [Show only pinned and unread](#show-only-pinned-and-unread)) |
| Ctrl+X , | Open the settings (see [Settings](#settings)) |
| Alt+L, Ctrl+X L | List and search the channels on this server (see [Channel list](#channel-list)) |
| Ctrl+O | Offer the newest image link in this buffer; Enter loads it (see [Image previews](#image-previews)) |
| Alt+W, Ctrl+X W | Close this channel or DM (as `/close`; a channel is also left), or a disconnected server in its `*status`. Not a pinned one |
| Alt+Up, Alt+Down, Ctrl+X Up, Ctrl+X Down | Go to the previous or next buffer, in sidebar order |
| Alt+1 to Alt+9, Ctrl+X 1 to Ctrl+X 9 | Go to the 1st to 9th [pinned buffer](#pinned-buffers) |
| Tab, Shift+Tab | Complete the nick, channel or command at the cursor. With one match, it goes in at once. With several, the best one goes in and a list shows the others: Tab, Shift+Tab, Up and Down put the next or previous match in, typing goes on from the match, Enter closes the list and keeps the match, and Esc puts back what you typed. A `#` word also completes from the server's channel list, loaded on the first Tab when there is none |
| Up, Down, Ctrl+P, Ctrl+N | Walk through the lines you sent. A long line you are typing wraps onto up to 5 rows: there they first move the cursor a row, and go to the lines you sent from the first or last row |
| Ctrl+A, Ctrl+E, Home, End | Move to the start or end of the input |
| Alt+A, Alt+E | Move to the start or end of the row in a long line that wraps. In a line on one row, the same as Ctrl+A and Ctrl+E |
| PageUp, PageDown | Scroll the chat by half a screen |
| Shift+Up, Shift+Down | Scroll the chat by three lines. With chat text selected, move the end of the selection one line up or down instead, and copy it again (Esc clears the selection) |
| Shift+Left, Shift+Right | With chat text selected and nothing typed in the input, move the end of the selection one character left or right, and copy it again. After a double-click, one word |
| Ctrl+C | Quit. With text selected, copy it and clear the selection instead. With the omnibox or an image preview open, close it instead |

In the omnibox, Up and Down (or Ctrl+P and Ctrl+N) move the selection, Enter
runs it, and Esc or Ctrl+C closes the omnibox. A click outside the omnibox closes it too, and does nothing else.

Ctrl+X is the leader key: press it, let go, then press the second key. Ctrl+X W
closes the buffer, and Ctrl+X 1 goes to pin 1. While honk waits for the second
key, the status bar lists them. It waits 2 seconds, and Esc stops it. The second
key never goes into the input line, also when it does nothing. Every Alt key has
one of these, because the second key is a plain key: it works in every terminal,
also where Option types characters, as it does by default on a Mac.

#### Change the keys

Set `"keys"` in the config file to give an action other keys:

```json
{
  "keys": {
    "nextBuffer": ["alt+down", "ctrl+g"],
    "previousBuffer": ["alt+up", "ctrl+t"],
    "closeBuffer": []
  }
}
```

`"<leader>w"` is the leader key, then W, and `"leader"` sets the leader key
itself, such as `"leader": "ctrl+g"`. After the leader, a plain key such as
`"<leader>q"` is fine: it never types into the input line. The leader key works
in the chat view, so the channel list's keys can't start with `<leader>`, and
Ctrl+C, Ctrl+Z, Ctrl+H, Ctrl+I, Ctrl+M and Ctrl+J stay out after it too.

An action you leave out keeps its keys. `"none"`, `false` or `[]` leave an action
with no key. A string can hold several keys with commas, such as
`"alt+down,ctrl+g"`. The hints in the status bar, the omnibox and `/help` name the
keys you set. `/reload` reads them again.

A key is `ctrl`, `alt` or `shift`, joined with `+`, then a letter, a digit, a
symbol such as `!`, or one of `up`, `down`, `left`, `right`, `home`, `end`,
`pageup`, `pagedown`, `insert`, `delete`, `backspace`, `space` and `f1` to `f12`.
`option` and `meta` also mean Alt, `enter` and `esc` name those keys, and `plus`
is the `+` key. This is the syntax of opencode's key config, from
[@opentui/keymap](https://www.npmjs.com/package/@opentui/keymap).

honk refuses a key that would get in the way, and says why:

- A key without `ctrl` or `alt` that types a character, such as `"w"`.
- A key honk or the input already uses, such as `"ctrl+w"` (delete a word) or `"ctrl+h"` (Backspace in most terminals).
- A key most terminals can't send as itself: `ctrl` with a digit or a symbol, `ctrl+shift` with a letter, and `ctrl` or `shift` with `tab`, `enter` or `esc` (but `shift+tab` is fine).
- `super`, `cmd` and `hyper`: honk does not take them yet. They reach honk only in a terminal with the kitty keyboard protocol, such as kitty, Ghostty or WezTerm. honk turns the protocol on in each terminal that has it.
- With `shift` and a digit or symbol, write the character Shift types instead: `"alt+!"`, not `"alt+shift+1"`.

A key you give one action is taken from the keys another action has by default.
With `"closeBuffer": ["alt+l"]`, Alt+L closes the buffer, and the channel list
has no key until you give it one. The omnibox is the exception: a key can take
Ctrl+K only when `"omnibox"` gets another key too.

A comma right after `+` is the comma key, so write `"alt+,"` for Alt+Comma, and
`"alt+,,ctrl+g"` for Alt+Comma and Ctrl+G.

| Action | Keys | What it does |
|---|---|---|
| `leader` | Ctrl+X | Start a key in two parts, such as Ctrl+X W |
| `omnibox` | Ctrl+K | Open or close the omnibox |
| `search` | Ctrl+F | Search your chat logs |
| `preview` | Ctrl+O | Offer the newest image link |
| `toggleSidebar` | Ctrl+B | Show or hide the sidebar |
| `toggleUserList` | Alt+U, Ctrl+X U | Show or hide the user list |
| `toggleHideRead` | Alt+H, Ctrl+X H | Show only the pinned and unread buffers in the sidebar, or all of them |
| `settings` | Ctrl+X , | Open the settings |
| `listChannels` | Alt+L, Ctrl+X L | List the channels on this server |
| `closeBuffer` | Alt+W, Ctrl+X W | Close this channel or DM |
| `previousBuffer` | Alt+Up, Ctrl+X Up | Go to the buffer above |
| `nextBuffer` | Alt+Down, Ctrl+X Down | Go to the buffer below |
| `pin1` to `pin9` | Alt+1 to Alt+9, Ctrl+X 1 to Ctrl+X 9 | Go to the 1st to 9th pinned buffer |
| `reloadChannels` | Ctrl+R | In the channel list: ask the server for the list again |
| `smallChannels` | Ctrl+S | In the channel list: show or hide the small channels |

#### Option on macOS

Mac keyboards have Option where other keyboards have Alt, so on macOS honk
names these keys Option+L, Option+U, and so on. On Linux and Windows, Alt
works as it is.

By default, a Mac terminal makes Option type characters instead of acting as
Alt, so these keys never reach honk. Instead, you see a character in the input
line. When honk sees one of these in an empty input line, it says once what
happened. It stays quiet for `£` and `§`, which other layouts type without
Option:

| Key | Types instead (U.S. layout) |
|---|---|
| Option+H | `˙` |
| Option+L | `¬` |
| Option+W | `∑` |
| Option+1 to Option+9 | `¡ ™ £ ¢ ∞ § ¶ • ª` |
| Option+U | nothing yet: it waits for a letter to put an umlaut on |

The fix is to make the left Option key act as Alt in your terminal. The right
Option key keeps typing characters, which matters on layouts that need Option
for `@` or brackets:

| Terminal | Setting |
|---|---|
| Ghostty | `macos-option-as-alt = left` in its config |
| iTerm2 | Settings > Profiles > Keys > General: "Left Option key" to "Esc+" |
| kitty | `macos_option_as_alt left` in `kitty.conf` |
| Alacritty | `option_as_alt = "OnlyLeft"` in the `[window]` table |
| WezTerm | Nothing to do: the left Option key is Alt by default |
| Terminal.app | Settings > Profiles > Keyboard: "Use Option as Meta key" (both Option keys) |
| Rex | Bind the keys in `init.lua`, as shown below. This covers both Option keys |

Rex has no Option-as-Alt setting, so bind each key honk uses to send it as
Alt. Add this to `~/.config/rex/init.lua`, then run `rex config reload`:

```lua
for _, k in ipairs({ "H", "L", "U", "W" }) do
  rex.bind("alt+[Key" .. k .. "]", "pane.send_key", { key = "alt+" .. k:lower() })
end
for d = 1, 9 do
  rex.bind("alt+[Digit" .. d .. "]", "pane.send_key", { key = "alt+" .. d })
end
```

Without the setting, use the leader key, such as Ctrl+X W or Ctrl+X 1 (see
[Keys](#keys)). Or use the omnibox: pick "Server: List Channels on ...",
"View: Toggle User List" or "Channel: Close ...", type `/list`, or type part of a pinned
buffer's name to go to it.

In Ghostty, Option+Up and Option+Down work without this, because Option with
an arrow key types no character.

### Pinned buffers

Type `/pin` in a channel or DM to keep it in the Pinned section at the top of
the sidebar, above all servers. It leaves its server's group, and pins keep the
order you pinned them in. `/unpin` puts it back in its server's group. In the
omnibox (Ctrl+K, then `>`), "Sidebar: Pin" and "Sidebar: Unpin" work on any
channel or DM of any server (type part of its name, such as `>pin rust`), and
"Sidebar: Move Pin Up" and "Sidebar: Move Pin Down" change the order.

With the mouse, point at a channel or DM in the sidebar: a `☆` shows next to
the close mark `×`, and a click on it pins the row. A pinned row shows `★`
there instead, and a click on it unpins the row. With `--ascii`, the marks are
`-` and `+`.

```
 Pinned           ★
  #rust libera   3
  #rust oftc
  @erin libera

 libera           ●
  *status
  #bun
```

With more than one server, a pinned row shows its server's `id` after its name.
Alt+1 to Alt+9, or Ctrl+X 1 to Ctrl+X 9, go to the 1st to 9th pinned row, on any
server, also with the sidebar hidden. The status bar names the keys you can use,
such as `Alt+1-3 pins`, or `^X 1-3 pins` on macOS.
A pinned row has no close mark, and Alt+W and a middle click don't close it.
`/close` and `/part` do, and they also remove the pin. A kick keeps it.

honk saves the pins in its state file, `~/.local/state/honk/state.json`, not
in your config. At the next start, a pinned channel is joined even if
it is not in `channels` (except behind a bouncer that restored your channels),
and a pinned DM opens again. A pin of a server that is not connected stays in
its place, muted. A pin of a server you closed comes back when you reopen it.
The pins of a server that is not in this run, such as one removed from the
config, stay in the state file without showing, and come back with it.

### Show only pinned and unread

Alt+H, or Ctrl+X H, makes the sidebar show only the buffers you need to look
at: the pinned ones, the ones with unread lines, and the one on screen. A
server's `*status` also shows while the server is not connected. Every server
keeps its header, so you still see its connection state. A hidden buffer shows
again as soon as a new line arrives in it. The buffer on screen stays until
you switch away from it.

```
 lab              ●
  #rust          3
▎ @erin

 oftc             ●

 12 hidden
```

The last row says how many buffers are hidden, and a click on it shows them
all again. Alt+H again does the same. In the omnibox, the actions are
"Sidebar: Show Only Pinned and Unread" and "Sidebar: Show All". Alt+Up and
Alt+Down walk only the buffers that are not hidden, also with the sidebar
closed (Ctrl+B), and closing the buffer on screen goes to one of them. Ctrl+K
still finds the hidden ones. honk saves the choice in its state file, so it stays on after a
restart.

### Channel list

Alt+L, or `/list words`, lists the channels on the server you are on and
searches them as you type:

```
Channels on libera   6,556   updated 3 min ago
##rust                         Rust language | https://rust-lang.org   1,051
#debian-rust                                 Debian Rust packaging       182
```

Channel names match first, the way the omnibox matches, then channels whose
topic holds the words. Channels with more users come first when the match is
as good. Enter joins the channel, or goes to it if you are in it. Ctrl+R asks
the server for a new list. On servers that allow it, Ctrl+S adds the channels
with only 1 or 2 users, which Libera and other Solanum servers leave out.

honk asks for the list when you open it, never when it connects, and keeps it
on disk, so after a restart the last list shows at once. A list older than
5 minutes shows at once while a new one loads. A list older than a week is not
shown.
Many servers allow one list for everybody every few seconds, or none in the
first minute after you connect. honk then tries once more after 12 seconds, or
shows what the server said. On Libera and EsperNet, the `alis` service
also searches channels: `/msg alis LIST *rust*`.

### What honk does not do yet

- Run on Windows without Docker: there is no Windows binary yet. See
  [Run with Docker](#run-with-docker).
- Scripts and plugins.

Of the CTCP requests, honk answers only VERSION, CLIENTINFO, PING and TIME (see
[CTCP replies](#ctcp-replies)). It does not answer USERINFO, FINGER and the
others, and this is on purpose: each request honk answers is one more way to make
it send many replies at once, or to tell others something about you.

Missing something you need?
[Open an issue](https://github.com/agustingianni/honk/issues).

## Configuration

To change a setting such as the theme or the join lines without editing a file,
type `/settings` (see [Settings](#settings)).

To connect to several servers at startup, create a config file. honk reads the
file given with `--config`, else `~/.config/honk/config.json`. At start, it
says in `*status` which file it read:

```
Read the config from ~/.config/honk/config.json.
```

honk never reads a config file from the folder you start it in. Such a file in
a folder you cloned could replace your config, and `/save` would write your
passwords into it.

Start from [`honk.example.json`](honk.example.json):

```sh
mkdir -p ~/.config/honk
curl -fL -o ~/.config/honk/config.json \
  https://raw.githubusercontent.com/agustingianni/honk/main/honk.example.json
```

The example names honk's JSON Schema in its `"$schema"` key. With it, an editor that
knows JSON Schema (VS Code, Zed, or Neovim with the JSON language server) checks
the file as you type: it underlines a misspelled key such as `"autoconect"` or a
wrong value such as `"joinPart": "some"`, suggests keys and values, and shows
what each key does. To use it in a config you already have, add the same key:

```json
{
  "$schema": "https://raw.githubusercontent.com/agustingianni/honk/main/honk.schema.json",
  "servers": []
}
```

The schema follows the newest honk on main. With an older honk, the editor may
suggest a key your honk does not have yet. honk still checks the file when it
starts, also the rules the schema can't express, such as `tlsFingerprint`
needing TLS.

Each server takes `id`, `host`, `nick`, and optionally `name`, `altNicks`, `port`, `tls`,
`channels`, `username`, `realname`, `password`, `passwordCommand`, `serverPassword`,
`serverPasswordCommand`, `authMethod`
(`sasl`, `scram`, `saslExternal` or `NickServ`), `allowPlaintextPassword`, `autoConnect`,
`logExclude`, `highlights`, `ignore`, `onConnect`, `regainNick`, `tlsFingerprint`, `tlsServerName`
(see [Over SSH](#over-ssh)), `tlsCert`, `tlsKey`, `proxy` (see [Proxy and Tor](#proxy-and-tor)) and
`images` (see [Image previews](#image-previews)), and `via`.

The sidebar shows, next to a server's name, the bouncer you reach it through.
honk finds it by itself when the bouncer says what it is, or when `username`
has a `/` in it, as in soju's `goose/libera`. Otherwise, `via` names it:

```json
{ "id": "libera", "host": "bouncer.lan", "nick": "goose", "via": "znc" }
```

When the server refuses your `nick` at login, because someone else has it or
the server holds it, honk tries each nick in `altNicks`, in order. When the
server refuses them all, honk adds `_` to your nick, up to three times, and
then stops. honk never sends the same nick twice at one login. When the server
calls your nick erroneous (432), which some servers do for a nick held for
services, honk tries only `altNicks`, and adds no `_`. `/nick` and the saved config keep your `nick`.

```json
{ "id": "libera", "host": "irc.libera.chat", "nick": "goose", "altNicks": ["goose_", "gooseirc"] }
```

```
433 goose    -> NICK goose_
433 goose_   -> NICK gooseirc
001 gooseirc    (you are gooseirc)
```

Often the nick is taken by your own ghost: after a dropped connection, the old
session stays online until the server's ping timeout, which can take a few
minutes. So when the server refused `nick` as taken, honk watches it with
IRCv3 MONITOR and takes it back when it goes offline. *status then says
`You are goose again.` honk tries once each time the nick goes offline, so two
clients that want the same nick never take it back and forth. After a `/nick`
you type, honk stops until the next login. Behind a Bouncer, or on a server
without MONITOR, honk does nothing. `"regainNick": false` turns it off.

```
433 * goose :Nickname is already in use
NICK goose_
001 goose_
MONITOR + goose                  (honk watches the nick it wanted)
731 goose_ :goose                (the ghost timed out)
NICK goose
:goose_!u@h NICK goose           (you are goose again)
MONITOR - goose
```

`onConnect` is a list of slash commands that honk runs, in order, each time it
logs in to the server: at the start, and again after each reconnect, when the
server's welcome (its MOTD) ends. They run before honk joins the channels, so a
`/mode` that hides your host is set before anyone sees you join. Each runs as if
you typed it in the server's *status, but it does not move you to another
buffer. When honk refuses a command, it says why in *status, and the next one
still runs. An error from the server shows where its errors always show. A line
without `/` is a config error. Channels go in `channels`, not in a `/join` here:
honk rejoins those by itself after a reconnect.

```json
{ "id": "lab", "host": "irc.example.org", "nick": "goose",
  "onConnect": ["/mode goose +x", "/msg bot hi"] }
```

```
376 goose        (end of the MOTD)
MODE goose +x
PRIVMSG bot hi
JOIN #honk
```

A `/msg` here opens its DM, as a typed one does. A `/msg NickServ IDENTIFY`
reaches the Log as `IDENTIFY (hidden)`, and `/oper` and `/raw PASS` are never
written down.

`/delay <seconds>` in the list waits before the next line, for a server that
needs time to answer one line before the next one makes sense. It takes more
than 0 and at most 60 seconds, such as `/delay 2` or `/delay 0.5`. The channels
wait too: honk joins them after the last line. A disconnect during a delay
stops the rest of the list, and the next login runs it again from the top.
`/delay` works only here: typed, honk refuses it.

```json
"onConnect": ["/msg BotServ LOGIN goose pw", "/delay 3", "/msg bot !op"]
```

```
376 goose        (end of the MOTD)
PRIVMSG BotServ :LOGIN goose pw
                 (3 seconds)
PRIVMSG bot !op
JOIN #honk
```

In a line, `$nick` is the nick honk logged in with, which is not always your
`nick`: when the server refuses it, honk takes one from `altNicks`. Only the exact
lowercase word `$nick` changes: `$nickname`, `$NICK` and `$$` stay as you wrote
them, so a password with `$` in it is safe.

```json
{ "id": "lab", "host": "irc.example.org", "nick": "goose", "altNicks": ["goose_"],
  "onConnect": ["/mode $nick +x"] }
```

```
433 goose        (goose is taken)
001 goose_       (you are goose_)
376 goose_       (end of the MOTD)
MODE goose_ +x
```

With a `password`, honk logs in with SASL unless `authMethod` says otherwise.
`sasl` uses SCRAM-SHA-512 or SCRAM-SHA-256 when the server lists one (Libera
lists SCRAM-SHA-512, Ergo SCRAM-SHA-256), and PLAIN otherwise. With SCRAM the
password itself never goes to the server, and the server proves that it knows
your password too; when that proof is wrong, honk stops and does not try PLAIN.
When the server refuses SCRAM (an account may have no SCRAM key yet), honk
tries PLAIN once on the same connection, if the server lists it.
`scram` uses SCRAM only, and stops on a server without it. `NickServ` sends
`/msg NickServ IDENTIFY <account> <password>` after the server welcomes you,
but first asks `WHOIS NickServ`. The password goes only when the reply says
NickServ is a network service (313, or 310 on ngIRCd). While services are down, anyone can take
the nick NickServ; then honk keeps the password and says why in *status:

```
NickServ does not show as a network service in WHOIS, so honk did not send your password: while services are down, anyone can take the nick. If you trust it, log in with /msg NickServ IDENTIFY.
```

Atheme hides the 313 of its clients on UnrealIRCd, and on InspIRCd with the
hideoper module, so on those networks the NickServ method never sends the
password. Use `sasl` there, which Atheme supports. When a server you log in to
with `NickServ` offers SASL with PLAIN or SCRAM, *status suggests `sasl` once
per run, except behind a bouncer, whose SASL logs you in to the bouncer.

`authMethod`
`sasl`, `scram` or `NickServ` without a `password` or `passwordCommand` (in the config, or from
`--server host --password`) is an error, because honk would connect without
logging in. `--password` keeps the server's `authMethod`; `--sasl` switches it
to `sasl`, unless it is `scram` or `saslExternal`.

To keep a password in a password manager instead of the config file, give the
command that prints it as `passwordCommand`. honk runs it when it connects
and uses the first line it prints as the password. Without `authMethod`, honk
logs in with SASL, as with `password`.

```json
{ "id": "libera", "host": "irc.libera.chat", "nick": "goose",
  "passwordCommand": ["pass", "show", "libera.chat/goose"] }
```

```json
"passwordCommand": ["security", "find-generic-password", "-s", "libera", "-w"]
"passwordCommand": ["op", "read", "op://Private/Libera/password"]
```

The command is a list of words, and honk runs it without a shell, so no word
needs quotes. For a pipe or a variable, write `["sh", "-c", "..."]`. The
command gets no terminal: a password manager that asks for a passphrase must
ask in a window, such as pinentry-mac for pass, or the fingerprint prompt of
1Password. A prompt in the terminal can't work. When the command fails, prints
nothing, or takes longer than 60 seconds, honk does not connect, says why in
*status, and stops until you type `/connect`. The message has the command's
last error line, never what it printed on its output. `serverPasswordCommand`
does the same for `serverPassword`. A server can't have both `password` and
`passwordCommand`, or both `serverPassword` and `serverPasswordCommand`.
`--password` on the command line replaces `passwordCommand` for that run.
`/save` never writes a password to a server with `passwordCommand`.

honk keeps the password in memory until it quits, as it keeps one from the
config. A reconnect that honk starts by itself, after a lost connection, a
network change or sleep, uses the kept password and does not run the command.
So a password manager behind a YubiKey does not ask for a touch while you are
away. honk runs the command again when you type `/connect`, and once more when
the server refuses the kept password, which may have changed. If the server
refuses a password the command just gave, honk stops. When several servers
have a command, honk runs them one after the other, never at the same time, so
you touch the key once for each, and each command gets its own 60 seconds.

Never write the password itself in the command, as in
`["sh", "-c", "echo hunter2"]`: it is then in your config file again, and any
user of the computer sees the command's words in `ps`.

To log in with a client certificate (CertFP), set `authMethod` to
`saslExternal`, and set `tlsCert` and `tlsKey` to the paths of the certificate
and its private key, as PEM files. A relative path starts at the config file's
folder, and `~/` is your home folder. Both files can be the same file. honk
shows the certificate in the TLS handshake, and the server logs you in to the
account that has it, with no password. First add the certificate's
fingerprint to your account, for example with `/msg NickServ CERT ADD` while
you are logged in.

```json
{ "id": "libera", "host": "irc.libera.chat", "nick": "goose",
  "authMethod": "saslExternal", "tlsCert": "~/.config/honk/libera.pem", "tlsKey": "~/.config/honk/libera.key" }
```

honk always checks a server's TLS certificate, and has no setting that turns
the checks off. A bouncer with its own, self-signed certificate is rejected,
and the error shows the certificate's SHA-256 fingerprint. If it matches the
fingerprint on the bouncer (`openssl x509 -in znc.pem -noout -fingerprint -sha256`
there), put it in `tlsFingerprint` for that server. honk then trusts that one
certificate, and nothing else, for that server: a different certificate stops
honk before it logs in or sends a message. (With `saslExternal`, the TLS
handshake still shows your client certificate to that server first.) When the bouncer gets a new certificate, put
the new fingerprint in the config.

```json
{ "id": "bnc", "host": "bnc.home.example", "port": 6697, "nick": "goose",
  "tlsFingerprint": "6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2" }
```

To trust it without editing the config, type `/trust` with the fingerprint in
that server's `*status`, or give it to `/connect` with `-fingerprint`. honk
remembers the pin with a server you added; on a server from the config it
lasts until honk quits. `/save` writes the server to the config with its
`tlsFingerprint`:

```
/trust 6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2
/connect bnc.home.example +6697 -fingerprint 6C:BA:6D:CD:E5:AB:D0:54:7F:7A:A8:64:8D:84:76:76:EC:53:1F:4A:C7:0B:76:CE:34:03:05:B8:2D:E5:F2:A2
```

A command never changes a `tlsFingerprint` from the config: when that
certificate changes, someone may be between you and the server, so you check
the new value and change the config yourself.

honk sends `password` and `serverPassword` without TLS only to a server on
your own machine or your private network: an address such as `127.0.0.1` or
`::1`, `192.168.x.x`, `10.x.x.x`, `172.16.x.x` to `172.31.x.x` (Docker's
networks), a link-local `169.254.x.x` or `fe80::`, or an IPv6 address in
`fc00::/7`. A global address is not enough, even in the
same subnet as your machine: on a VPS that is another customer. Nor is
`100.64.x.x` to `100.127.x.x`, which ISPs share between customers and some
VPNs also use. For a bouncer reached at such an address, or at a global IPv6
address, turn TLS on or set `"allowPlaintextPassword": true` on that server. The
name does not matter, only the address honk connects to. That covers the SASL login, the server password, and the NickServ IDENTIFY. To
a public address without TLS, anyone on the network path could read them, so
honk first sends only `CAP LS`, which holds no secret. If the server offers STS
there, honk moves to TLS and logs in over it, with no flag. If not, honk does
not log in and says why. A server without CAP, such as IRCnet's ircd 2.11, does
not answer `CAP LS`; honk tries twice, then says so (about two minutes). To
send them anyway, set
`"allowPlaintextPassword": true` on that server in the config (a server given
only with `--server` has no way to set it); honk then warns in `*status` before
it logs in. A server that gave honk an STS policy on an earlier TLS connection
is reached over TLS from the start. honk keeps these policies in
`~/.local/state/honk/sts.json` (or under `$XDG_STATE_HOME`), so they outlast
a restart, for as long as the server asked and at most a year. honk never
falls back to plain text for such a server: it retries over TLS, and stops if
the server's certificate is rejected. Removing the host from that file ends
the policy. honk can't see past a local forwarder: an `ssh -L` tunnel or
a proxy on `127.0.0.1` gets the password, and sends it on as it is.

```json
{ "id": "lab", "host": "irc.example.org", "tls": false, "nick": "goose",
  "password": "hunter2", "allowPlaintextPassword": true }
```

honk joins the `channels` at every start. A channel you close with `/close`
or Alt+W stays closed until honk quits, also across reconnects, and honk never
edits the config. To leave a channel for good, remove it from `channels`.
The same goes for servers: `/close` in a server's `*status` disconnects it and
removes it until honk quits, and it comes back at the next start with its DMs.
Alt+W closes a server only when it is not connected, so pressing it once too
often never drops all of a server's channels.

When you are kicked from a channel, it stays open with the kick in it, and its
name in the sidebar turns muted. honk does not send what you type there, and
does not rejoin it by itself, also after a reconnect. Type `/join` in it to
rejoin, with its key if it had one, or close it.

Set `id` on each server, and don't change it later. The log files each line
under the server's `id`. Without an `id`, honk uses the `name` or the `host`, so
renaming the server would start a new log for it.

### Settings

`/settings`, Ctrl+X `,`, or "Preferences: Settings" in the omnibox opens the
settings in the chat pane's place. Each setting shows its value. Under the list
are the selected setting's help and its key as the config file writes it:

```
Chat
>* Join part            smart
   Highlights           none
   Paste confirm lines  more than 5 lines
   Count bot unread     [x]
----------------------------------------------------------------------------
Which join, part and quit lines a channel shows: "all" (the default),
"smart" (only of people who talked in the last 10 minutes) or "none".
"joinPart" is set in your config file (the *).
```

- Type to find a setting by its title, its key or its help, such as `join`.
- Left and Right change the value: on and off, the next choice, or a number one up or down.
  On `theme`, they and Enter open the theme picker, which shows each theme as you move to it.
- An on/off setting shows a checkbox, `[x]` or `[ ]`. Enter, Left, Right or a click
  on the box toggles it.
- Enter on a setting with a few values, such as `joinPart`, lists them under it with
  what each one does. Up and Down move, Enter chooses, Esc goes back.
- Enter on `highlights`, `linkCommand`, `proxy` or a number opens a field to type the value.
  Enter saves it, Esc goes back.
- A `*` marks a setting your config file sets. Ctrl+R takes it out of the file,
  so honk uses the default again.
- Esc goes back to the chat.

Each change is written to the config file and applies at once, as `/reload` would
apply it. honk edits only that key, so your spacing, key order and other keys stay
as they were. A value honk can't use is not written, and the screen says why.
`notifications`, `title` and `programStatus` change at the next start, and the
screen says so. A flag such as `--theme` wins over the file until honk restarts.
The servers, `"keys"`, `"logs"`, `"dcc"` and `"images"` are not on this screen:
edit the file, then `/reload`.

### Proxy and Tor

honk can connect through a SOCKS5 proxy, such as Tor, or an HTTP proxy. It is
tested with Tor, `ssh -D`, Dante, microsocks, shadowsocks (`ss-local`), Xray,
gost and 3proxy, and with gost as an HTTP proxy.
Set `proxy` at the top level for every server, or on one server; a server's own
`proxy` wins:

```json
{
  "proxy": "socks5h://127.0.0.1:9050",
  "servers": [
    { "id": "hidden", "host": "your-server-address.onion", "port": 6697, "nick": "goose" },
    { "id": "lab", "host": "10.0.0.5", "nick": "goose", "proxy": "socks5://10.0.0.1:1080" }
  ]
}
```

- `socks5h://` sends the server's host name to the proxy, which looks it up.
  Use it for Tor: a `.onion` host works only this way, and your own DNS server
  never sees the name.
- `socks5://` makes honk look up the host itself and send the proxy the
  address. With a `.onion` host, it is a config error, since only Tor can look
  up an onion.
- `socks5h://alice:s3cret@proxy.example:1080` logs in to the proxy with that
  user name and password (RFC 1929). Write a `@` or `:` in them as `%40` or `%3A`.
  Without a port, honk uses 1080. Tor listens on 9050.
- `http://proxy.example:3128` asks an HTTP proxy to connect, with `CONNECT`.
  The proxy gets the host name, as with `socks5h://`. A user name and password,
  as in `http://alice:s3cret@proxy.example:3128`, go to the proxy as a `Basic`
  login; a `:` can go in the password, not in the user name. Without a port,
  honk uses 80. Squid allows `CONNECT` only to port 443 unless its config says more,
  so honk says "the proxy's rules do not allow this connection (HTTP 403)" for
  port 6697. Over `http://`, the login and the `CONNECT` line go in plain text.
- `https://proxy.example` does the same over TLS to the proxy, so nobody between
  you and the proxy reads the login or the server's name. Without a port, honk
  uses 443. The proxy's certificate must come from a well-known CA, from a CA in
  your system's store (the Keychain on macOS, `/etc/ssl` on Linux), where a
  company puts the CA of its proxy, or from the file in `NODE_EXTRA_CA_CERTS`.
  On macOS, the Keychain counts only for the proxy, not for IRC servers.
  `/trust` and `tlsFingerprint` are for IRC servers, never for the proxy. Squid
  sends only the certificates in its `tls-cert` file, so put the intermediate
  certificate in that file after the proxy's own. If the proxy's certificate is
  rejected, honk stops reconnecting:

  ```
  Connection problem with irc.example.org:6697: the certificate of the proxy proxy.example:443 was rejected: DEPTH_ZERO_SELF_SIGNED_CERT. honk trusts only proxy certificates your system trusts: add the proxy's CA to the system, or set NODE_EXTRA_CA_CERTS.
  honk stopped reconnecting.
  After you add the CA, start honk again.
  If the network was in the way for a while, such as a hotel's login page, type:
    /connect
  ```

  For a certificate that is for another name, honk says which name to write in
  `proxy`. For an expired one, the proxy needs a new certificate.
- honk logs in to an HTTP proxy only with `Basic`. Many company proxies want an
  NTLM or Negotiate (Kerberos) login instead, and honk then says "the proxy
  wants an NTLM or Negotiate login, which honk can't do". Run a local helper,
  such as [cntlm](https://cntlm.sourceforge.net) or
  [px](https://github.com/genotrance/px), which logs in to the company proxy for
  you, and point `proxy` at it:

  ```json
  { "proxy": "http://127.0.0.1:3128" }
  ```

  cntlm and px listen on port 3128 by default.

Without a user name in a `socks5://` or `socks5h://` URL, honk sends one of its
own for each server, such as `honk-libera` for the server with the `id` "libera". Tor puts connections
with different user names on different circuits, so the Tor exit, or someone
who watches it, can't link your nick on one network to your nick on another.
It costs Tor about one second, once per server. Other proxies, such as Dante,
microsocks and `ssh -D`, pick "no login" and never see the name. If a proxy
takes the name and then refuses it, honk says so and the next attempt asks for
no login. Write a user name in the URL, such as
`socks5h://shared:x@127.0.0.1:9050`, to keep every server on one circuit: honk
uses it as written. A reconnect sends the same name as before, so it needs no
new circuit.

TLS goes through the proxy to the IRC server, also inside an `https://` proxy's
own TLS, so the certificate checks,
`tlsFingerprint` and `tlsCert` work as without a proxy. With a proxy set, honk
never connects straight to the server, also when the proxy fails. It says what
went wrong and tries again later:

```
Connection problem with irc.example.org:6697: the proxy refused the connection: nothing listens on that port, or the server refused it.
```

For an onion, Tor can say why it failed, such as an onion that is offline or an
address with a typo, when its `SocksPort` has `ExtendedErrors` (Tor Browser's
has it). Without it, Tor gives no reason. In your `torrc`:

```
SocksPort 9050 ExtendedErrors
```

Through a proxy, honk can't see the server's address, so it counts as public:
honk sends a password without TLS only with `"allowPlaintextPassword": true`,
also to a `.onion` host. A `/reload` with a new `proxy` connects again through
it. An image preview goes through the proxy of the server whose buffer is on
screen, see [Image previews](#image-previews). A DCC connection still goes
straight from your machine, and shows your IP address. honk makes none until
you ask for it (see [What honk tells other people](#what-honk-tells-other-people)).
A clicked link opens in your normal browser, outside the proxy.
`linkCommand` (see [Clicked links](#clicked-links)) opens links with another
program. Click a test link once to check that it opens there.
A DCC offer through a proxy is passive and names no address, but the peer
still sees your address when honk connects to it. With a proxy set, at the top
level or on any server, honk does not ask GitHub for a new version, so it
can't tell you about one: run `honk upgrade` yourself. Through a proxy, honk
waits 60 seconds for a connection instead of 15, since Tor can take that long
to reach an onion.

#### A network's onion, such as Libera.Chat's

Many networks serve the certificate of their normal name on their onion, so
honk refuses the onion name with `ERR_TLS_CERT_ALTNAME_INVALID`. Don't turn
the check off: let Tor map the normal name to the onion, as the network's own
guide says. For Libera.Chat ([guide](https://libera.chat/guides/connect)), add
this line to your `torrc` and restart Tor:

```
MapAddress palladium.libera.chat libera75jm6of4wxpxt4aynol3xjmbtxgfyjpu34ss4d7r7q2v5zrpyd.onion
```

Then connect to that name. With `socks5h://`, Tor sees the name and goes to the
onion, and the certificate matches it. Libera's onion takes only a login with a
client certificate, which you add to your account first, without Tor
([CertFP](https://libera.chat/guides/certfp)):

```json
{
  "proxy": "socks5h://127.0.0.1:9050",
  "servers": [
    { "id": "libera", "host": "palladium.libera.chat", "port": 6697, "nick": "goose",
      "authMethod": "saslExternal", "tlsCert": "~/.config/honk/libera.pem", "tlsKey": "~/.config/honk/libera.key" }
  ]
}
```

An onion with a self-signed certificate works with `tlsFingerprint`.

#### Through ssh -D

`ssh -D` turns an SSH host into a SOCKS5 proxy:

```sh
ssh -N -D 1080 myhost
```

```json
{ "proxy": "socks5h://127.0.0.1:1080" }
```

Use `socks5h://`, so the SSH host looks up the server's name. TLS still goes
end to end to the IRC server, and the certificate check sees its real name,
as it does for an `ssh -L` tunnel only with `tlsServerName`. With `socks5://`, honk looks
the name up itself, outside the tunnel.

### Over SSH

There are three ways to use IRC from a machine you reach over SSH.

The simplest is to run honk on that machine, inside tmux or screen, so it stays
connected when you log out:

```sh
ssh -t myhost tmux new -A -s irc honk
```

honk copies to your own computer's clipboard through the terminal (see
[Mouse](#mouse)), and sends notifications through it too (see
[Notifications](#notifications)).

To run honk on your own computer, use the SSH host as a SOCKS5 proxy with
`ssh -D 1080 myhost` (see [Through ssh -D](#through-ssh--d)). Keep the server's
real name in `host`: honk asks the proxy for it, so all of the certificate
checks still work.

```json
{ "proxy": "socks5h://127.0.0.1:1080",
  "servers": [{ "id": "libera", "host": "irc.libera.chat", "port": 6697, "nick": "goose" }] }
```

A bouncer that listens without TLS on the SSH host's own loopback works the
same way. Through the proxy, `localhost` is the SSH host, not your computer:

```json
{ "proxy": "socks5h://127.0.0.1:1080",
  "servers": [{ "id": "soju", "host": "localhost", "port": 6667, "tls": false,
                "nick": "goose", "password": "hunter2", "allowPlaintextPassword": true }] }
```

The password goes inside the SSH tunnel, and from there only to the bouncer on
that machine, so it never crosses the network in plain text. honk can't see
past the proxy, though: a proxy that forwards to another one in plain text
would show the password. So honk still needs `allowPlaintextPassword`, and
without it, the error says so:

```text
Not logging in to localhost:6667: without TLS, your password would go out in plain text.
Through a proxy on this machine, such as ssh -D, localhost is the far machine's own loopback, so the password stays inside the tunnel unless the proxy sends it on in plain text.
Turn TLS on, or, if it does not, add this to the server in your config, then start honk again:
  "allowPlaintextPassword": true
```

If you can't use `ssh -D`, forward one port with `ssh -L`:

```sh
ssh -N -L 6697:irc.libera.chat:6697 myhost
```

honk then connects to `127.0.0.1`, but the server's certificate is for
`irc.libera.chat`. Put that name in `tlsServerName`. honk sends it to the
server (SNI) and checks the certificate against it, with all of the other
checks too:

```json
{ "id": "libera", "host": "127.0.0.1", "port": 6697, "tls": true, "nick": "goose",
  "tlsServerName": "irc.libera.chat" }
```

`tlsServerName` must be a host name, not an IP address, and needs TLS. Without
it, on a host such as `127.0.0.1`, `::1` or `localhost`, and without a proxy,
the certificate error suggests `ssh -D` first, and then this line, with the
name from the certificate:

```text
The TLS certificate of 127.0.0.1:6697 was rejected: it is for irc.libera.chat, not 127.0.0.1.
...
Or keep the tunnel, and add this to the server in your config, then start honk again:
  "tlsServerName": "irc.libera.chat"
```

Check that name first: it must be the server at the other end of the tunnel.
When the certificate is not for `tlsServerName`, honk stops and names both:

```text
The TLS certificate of 127.0.0.1:6697 was rejected: it is for evil.example, not irc.libera.chat (tlsServerName).
```

Use `127.0.0.1` in the config, not `localhost`: without `tlsServerName`, honk
sends the name `localhost` to the server, which may then answer with another
certificate.

When no authority your computer trusts signed the server's certificate, such
as a bouncer's own one, `tlsServerName` is not enough: pin it with
`tlsFingerprint` (see [Configuration](#configuration)). honk still sends `tlsServerName` to
the server, but the pin alone decides which certificate it trusts.

### Log

honk keeps a log of your chats on disk, in one SQLite file:
`~/.local/share/honk/logs.db`, or `$XDG_DATA_HOME/honk/logs.db`. It holds the
messages, actions, notices and topic changes of your channels and DMs, the
lines you sent once the server confirmed them, and joins, parts, quits, nick
changes and kicks. It does not hold `*status`, lines that failed to send, or
anything from `--demo`. Only you can read the file (mode 0600).

Each channel and DM opens with its last 200 lines from the log, so the
scrollback is still there after a restart. Scroll to the top of a buffer, with
the mouse wheel or PageUp, to load 200 older lines at a time. A buffer keeps
the newest 500 lines as they arrive, and up to 5000 as you scroll back; search
(Ctrl+F) finds the older ones. A deleted message
shows as `[message deleted by alice]`.

After a reconnect, or when honk starts again, honk asks for the lines it
missed, if the network or bouncer keeps chat history (such as Ergo or soju).
It asks only for the lines after the last ones in the log, and adds each line
to the log and the screen once. That includes DMs sent to you while honk was
closed: each one opens with its unread count and a red name.

The first time honk connects to a network that keeps chat history, it also
copies the older history into the log, once: every channel and DM the server
has lines for, up to the newest 10,000 lines of each. This runs in the
background and shows nothing on screen. Search finds those lines, and they
show when you scroll back in a buffer. If you quit before it is done, the
next start goes on where it stopped.

The settings go at the top level of the config file. These are the defaults:

```json
{
  "logs": { "enabled": true, "retentionDays": 0, "eventRetentionDays": 30, "exclude": [] },
  "servers": [{ "id": "libera", "host": "irc.libera.chat", "nick": "you", "logExclude": [] }]
}
```

- `enabled`: `false` keeps no log.
- `retentionDays`: days to keep chat lines. `0` keeps them forever.
- `eventRetentionDays`: days to keep joins, parts, quits, nick changes and
  kicks. `0` keeps them forever.
- `exclude`: channels and nicks never logged on any server, such as
  `["nickserv"]`. A server's `logExclude` adds names for that server only,
  such as `["#secret"]`.

Only one honk writes the log. A second honk running at the same time says so
in `*status` and does not write to it.

#### Search

Ctrl+F, or `/search words`, searches the log of every channel and DM on every
server. The results show as you type, newest first:

```
14:02  #rust  alice: the borrow checker is happy
```

Every word must match. A `*` at the end of a word also matches longer words:
`check*` finds "checker". There is no OR, NOT, or "quoted phrase". Filters
narrow the search:

- `from:alice`: lines alice wrote.
- `in:#rust`: lines in #rust. A nick, such as `in:alice`, picks a DM.
- `on:libera`: lines on the server with that `id`, or that network name.
- `after:2026-09-01` and `before:2026-10-01`: lines from that day on, and
  lines before that day. Together, these two find September.

Filters work without words too: `from:alice in:#rust` lists what alice wrote
there. Enter shows the lines around a result, read-only, with the result
highlighted. Esc goes back to the results, and a second Esc goes back to where
you were. A second honk that does not write the log can still search it.

To back the log up, copy `logs.db` together with `logs.db-wal` and
`logs.db-shm` when they exist, or run
`sqlite3 ~/.local/share/honk/logs.db "VACUUM INTO 'backup.db'"`.

### Highlight words

A channel line that names your nick is a mention: honk colors the line, marks
the channel in the sidebar, and sends a notification. To get the same for
other words, list them in `highlights` at the top level of the config file. A
server's own `highlights` add words for that server only:

```json
{ "highlights": ["honk", "c++"],
  "servers": [{ "id": "work", "host": "irc.example.org", "nick": "goose",
                "highlights": ["deploy failed"] }] }
```

With this config, `<alice> anyone tried Honk?` is a mention on every server,
and `<bob> Deploy failed on web1` is one on `work`. A word matches only as a
whole word, in any case: `honk` matches `Honk!` and `[honk]`, but not
`honking`. A word can
hold spaces, and characters such as `+` and `.` match as they are. Your own
lines are never mentions. An empty word is a config error.

### Away users

The user list shows away users dimmed, and you too while you are `/away`.
honk learns who is away from a WHO it sends after it joins a channel, and then
from each AWAY the server sends when someone leaves or comes back. This needs
a server with the IRCv3 `away-notify` capability. Without it, nothing tells
honk when someone comes back, so it dims no one but you.

### Bots

A nick is a bot when its message or notice carries the IRCv3 `bot` tag, when
`/whois` says it is one, or when the WHO that honk sends after it joins a
channel has the server's bot flag for it. honk then draws a gear before the nick, on its
lines and in the user list (`[b]` in ASCII mode):

```text
14:02      ⚙ci │ build passed
14:02    alice │ nice
```

honk keeps the mark for each server until the bot quits. A nick change keeps
it on the new nick. Lines from a bot count as unread like any other line. To
leave them out of the unread count, set `countBotUnread` to false:

```json
{ "countBotUnread": false, "servers": [] }
```

A bot line that is a mention, such as one that names your nick, still marks
the buffer and notifies you.

### Ignore list

`/ignore spambot` hides the lines of `spambot` on the server you are on. They
do not show, do not count as unread, do not notify, and a DM from them opens no
buffer. An entry is a nick or a `nick!user@host` mask with `*` and `?`, and
then the types of line it hides: `msgs`, `notices`, `ctcp`, `joins` (joins,
parts, quits and nick changes) and `invites`. With no type it hides all of
them. Names match the way the server compares them, so on most servers
`Foo[` also matches `foo{`.

```text
/ignore spambot              -> hide every line of spambot
/ignore *!*@1.2.3.4 ctcp     -> drop CTCP queries from that host; honk does not answer them
/ignore                      -> list the entries
/unignore spambot
```

honk saves the list in the server's entry of the config file:

```json
{ "servers": [{ "id": "work", "host": "irc.example.org", "nick": "goose",
                "ignore": ["spambot", "*!*@1.2.3.4 ctcp"] }] }
```

For a server you added with `/connect`, the list holds until honk quits; `/save`
writes the server to the config file with its list. The [log](#log) still
keeps ignored lines, so `/unignore` loses nothing: they show again the next time
the buffer loads from the log. The log keeps only the nick of a line, so there
an entry for a host hides nothing. When the server offers `SILENCE`,
`/ignore -server spambot` also asks it to drop their messages, until you
disconnect.

### Notifications

When someone mentions your nick or one of your [highlight
words](#highlight-words), or sends you a DM, honk shows a desktop
notification. It does not notify for the buffer on screen while you are at the
terminal: its window has focus, and in the last 2 minutes you pressed a key,
clicked, scrolled, or came back to the window. In a terminal that does not report focus, such as tmux
without `set -g focus-events on`, only the input counts. honk sends at most one
notification per buffer every 10 seconds.

honk asks your terminal to show the notification, so it works over SSH too: the
notification appears on the computer you are sitting at. Terminals that support
it include iTerm2, Ghostty, WezTerm, kitty, foot, GNOME Terminal and other VTE
terminals, and Windows Terminal. In other terminals, honk shows no notification.

Inside tmux, let the notification through to the outer terminal:

```sh
# ~/.tmux.conf
set -g allow-passthrough all
```

With `on` instead of `all`, tmux passes notifications only while honk's window
is on screen, so a mention that arrives while you are in another window shows
nothing. Either value lets any program in a pane send escape sequences
straight to your terminal.

honk then asks tmux which terminal it runs in, and sends the notification that
terminal shows. If tmux blocks notifications, or honk does not know the
terminal, honk says so in `*status`.

Inside zellij, notifications work with no setup, also from a hidden tab.

Where honk can't find out the terminal, name the kind of notification in the
config file: `"osc777"` for Ghostty, WezTerm and VTE terminals, `"osc9"` for
iTerm2, or `"osc99"` for kitty and foot. You need this inside GNU screen, and
when you run honk on an SSH host from inside a tmux on your own computer:

```json
{ "notifications": "osc777", "servers": [] }
```

mosh does not pass notifications through, so honk can't show them over mosh.

To turn notifications off, add this to the top level of the config file:

```json
{ "notifications": false, "servers": [] }
```

### Terminal bell

honk can also ring the terminal bell for a mention or a DM you did not see. It
rings for the same lines as a desktop notification, at most once per buffer in
10 seconds. It is off by default. To turn it on, add this to the top level of
the config file:

```json
{ "bell": true, "servers": [] }
```

The terminal decides what the bell does. Ghostty bounces the Dock icon and puts
a bell in front of the tab's title until you look at it. kitty can mark the tab
with `bell_on_tab`. tmux marks the window with `!`. Windows Terminal plays a
sound, unless you set `bellStyle` to `taskbar` or `none`.

### Terminal title

honk puts the buffer on screen in the terminal's title, so the tab or window
shows it. When buffers have a mention or a DM you have not read, the number of
them comes first, so a narrow tab still shows it:

```
#rust - honk
(2) #rust - honk
```

When you quit, the terminal gets back the title it had before honk started.
Terminals that keep a title stack do this, such as kitty, Ghostty, WezTerm,
iTerm2 and xterm. In others the title is left empty, and many shells set it
again at the next prompt.

To keep honk's names out of the title, add this to the top level of the config
file. honk still gives back the title you had when it quits:

```json
{ "title": false, "servers": [] }
```

### Program status

While a mention or a DM waits unread, honk tells the terminal with the
[Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status)
(OSC 7501): the state is "blocked", and the message names the buffers, such as
`waiting in #rust, @bob`. When you have read them, or when honk quits,
honk clears it. Rex keeps it as the tab's program status, and it marks the tab
when its program status tab indicators are on in its Settings. Terminals that
don't know OSC 7501 ignore it.

To turn it off, add this to the top level of the config file:

```json
{ "programStatus": false, "servers": [] }
```

### Themes

To choose a color theme, press Ctrl+K and type `theme`, or pick
"Preferences: Color Theme..." from the `>` actions. Up and Down show each theme
on the whole screen, Enter keeps it, and Esc goes back to the theme you had.
honk saves the theme in the config file it read, or creates
`~/.config/honk/config.json` if there was none. It changes only the `theme`
line and leaves the rest of the file as it was.

You can also set the theme yourself at the top level of the config file, or for
one run with `--theme`:

```json
{ "theme": "catppuccin-mocha", "servers": [] }
```

The default is `tokyo-night`. honk also has more than 60 built-in themes from
[Tinted Theming](https://github.com/tinted-theming/schemes), such as `nord`,
`dracula` and `gruvbox-dark`.
[src/themes/SOURCE.md](src/themes/SOURCE.md) lists all of them, with their
authors. If you write a name honk does not know, it uses `tokyo-night` and lists
the valid names in `*status`.

To add a theme, put any Base16 or Base24 scheme file from that collection in
`~/.config/honk/themes/`. The file name is the theme's name, so
`~/.config/honk/themes/kanagawa.yaml` is `"theme": "kanagawa"`. honk skips a
file whose text would be hard to read on its background, and says why in
`*status`. A theme whose accent colors or muted text stay hard to read on some
background, or whose text is hard to read on a row such as the selected one,
still loads, with one warning in `*status` that names that background and the
slot to change.

### Timestamps

Each chat line starts with the time it was sent, as `HH:mm` on a 24-hour
clock. To show it another way, set `timestamps` at the top level of the config
file, or use `--timestamps` for one run:

```json
{ "timestamps": "HH:mm:ss", "servers": [] }
```

| Value | Example |
|---|---|
| `"HH:mm"` (default) | `09:05` |
| `"HH:mm:ss"` | `09:05:42` |
| `"h:mm a"` | ` 9:05 AM` |
| `"none"` | no time, so the messages get 6 more columns |

If you write a format honk does not know, it uses `HH:mm` and lists the valid
formats in `*status`. Log search (Ctrl+F) always shows `HH:mm`.

### Nick column

The nick column in the chat is as wide as the longest nick in the buffer, from
8 columns up to 16, and never more than half of the chat. A longer nick is cut and ends with `…`. The column only
grows while you look at a buffer, so the lines do not move when people leave.
To let it grow wider, up to 32, or keep it narrower:

```json
{ "nickColumnMax": 20, "servers": [] }
```

The sidebar and the user list fit the names in them too. On a narrow terminal
they get smaller, so the chat keeps at least 40 columns, and they hide when
even that is not enough.

### Names in messages

The nicks and channel names in a message are drawn in their colors. A nick has
the same color as in the user list, and a channel name has the channel color,
so in `bob: ask in #bun` you see at once who the line is for. Only nicks of
people in the channel count, and text the sender colored keeps its own colors.
To draw messages in one color:

```json
{ "colorNamesInText": false, "servers": [] }
```

### Short terminals

The headers above the sidebar, the chat and the user list, the input line, and
the status bar each have a row of padding above and below their text. On a
terminal with fewer than 30 rows, such as 80x24, they drop it and the chat gets
6 more rows.
The switch follows a resize. To choose yourself:

```json
{ "density": "compact", "servers": [] }
```

| Value | Padding |
|---|---|
| `"auto"` | only with 30 rows or more (the default) |
| `"comfortable"` | always |
| `"compact"` | never |

### Join and part lines

Three or more joins, parts and quits in a row show as one line, such as
`carol, dave joined ← frank quit`. To also hide the lines of people who are not
talking:

```json
{ "joinPart": "smart", "servers": [] }
```

| Value | Shows |
|---|---|
| `"all"` | every join, part and quit line (the default) |
| `"smart"` | a line only if that person sent a message, an action or a notice in the channel within 10 minutes before or after it |
| `"none"` | no join, part or quit lines |

So with `"smart"`, someone who joins and then talks keeps their join line.
Your own joins, kicks and nick changes always show. The lines are only hidden:
change the setting, in `/settings` or with `/reload`, to see them again.

### Pasting

A paste with line breaks goes out at once if it has 5 lines or fewer. A bigger
paste asks first, in a dialog over the chat, because everyone in the channel
sees it and it can't be taken back:

```text
Paste 40 lines to #honk?
It goes out as 3 messages. Everyone in #honk will see it.

fn main() {
    let names = ["goose", "duck", "swan"];
    ...
... and 34 more lines

                                   Enter Send 40 lines   Esc Cancel
```

The first lines are there so you notice a wrong clipboard. Esc gives back what
you had typed before the paste. On a server with draft/multiline, a paste goes
out as one message, or as several when it is bigger than the server allows in
one, up to 100 lines. Without it, each line is its own message, up to 10 lines.
A bigger paste is refused, with no question.
To ask from another number of lines, or never (`0`):

```json
{ "pasteConfirmLines": 20, "servers": [] }
```

### Lag

Every 30 seconds honk sends the server a PING and times how long the PONG takes
to come back. When that lag is above 1 second, the status bar shows it after
your nick, such as `nick: goose  lag 1.4s`. Above 5 seconds it turns yellow.
While a PONG is late, the number keeps growing each second, so a link that
stopped working shows it. Through a bouncer such as soju or ZNC, this is the
lag to the bouncer, not to the network behind it.

To show the lag only above another number of seconds:

```json
{ "lagThreshold": 3, "servers": [] }
```

`0` shows it all the time, and `false` never. honk measures the lag either way.
A change applies at once in `/settings`, or after `/reload`.

### Mouse

honk uses the mouse: you can click a channel, a nick, a link or an omnibox
row, and scroll the chat with the wheel. A sidebar row under the mouse shows a
close mark at its end (`×`, or `x` with `--ascii`): click it, or middle-click
the row, to close it as `/close` does. The `*status` of a connected server has no close mark, so a stray
click never drops all of its channels. A channel or DM also shows a pin mark
(see Pinned buffers). A click on a server's name opens its
`*status`, and connects the server if it is disconnected or honk stopped
retrying it (`⊘`, or `!` with `--ascii`). Such a server shows `↻` (`r` with
`--ascii`) in place of its status under the mouse.

A right-click on a nick, in the user list, as the sender of someone else's
message, or inside a message (`ask alice`, `* alice waves`), opens the omnibox
with that nick's actions: Message (open the DM), Whois, Search their messages
in the log (`from:alice on:libera`, when the log is on), Send a File (when DCC
is on; you type the path next), and Ignore or Unignore.

In a channel where you are an operator (`@` or above), it also offers Op or
Deop, Halfop or Dehalfop (on servers with halfops), Voice or Devoice, Kick, Ban
and Kickban. Each rank shows the one that applies: "Deop alice" when she is an
operator, "Op alice" when she is not. A halfop (`%`) gets Voice or Devoice and
Kick. None of these show for someone above you, such as an owner (`~`) when you
are `@`, or another halfop when you are `%`.

Type to narrow the list; Esc closes it. On your own row in the user list it
offers only Whois. A left-click on a nick still opens the DM.

A right-click on a sidebar row opens the omnibox with that row's actions, and
each one works on that row, without switching to it:

- A channel: Set Topic (you type the topic next), Ban List, Close (or Rejoin
  after a kick), Pin or Unpin, Load Older Messages, Search it in the log
  (`in:#go on:libera`), and Clear Buffer.
- A DM: the nick's actions above, without Message, plus Close, Pin or Unpin,
  Load Older Messages and Clear Buffer.
- A server's name: List Channels, Join a Channel (the `#` list, with that
  server's "+ Join" row first), Reconnect and Disconnect, and Close. When the
  server is down: Connect and Close.

A right-click on a channel name inside a message (`try #go`) opens the same
actions when you are in that channel on that server. When you are not, it
offers to join it, on each connected server that is not in it, and to search
the log for it. A left-click on a row or a channel name still opens it, and a
middle click on a row still closes it.

The `>` list builds its rows for the buffer on screen the same way, with a
group in front: "Channel: Ban List", "Chat: Clear Buffer".

To copy text, select it with the mouse: a drag, a double-click for a word, or
a triple-click for a whole message. honk copies it when you let go of the
button, and the status line says how much, such as
"copied 18 chars to clipboard". You get the text as the screen
shows it, with wrapped lines joined. A drag that starts on the time also
copies the time and the nick of each message:

```
14:02 kai 0.9.8 adds renderer-wide selection colors
14:04 * fern waves
```

honk writes to the system clipboard and also sends the text to the terminal
(OSC 52). Over SSH it only sends it to the terminal, and the status line says
"sent 18 chars to the terminal clipboard"; iTerm2 ignores that by default, and tmux
passes it on only with `set -g allow-passthrough on`. Shift+Up and
Shift+Down move the end of the selection one line up or down and copy it again,
so after a triple-click each press adds or removes a whole line. At the top or
bottom of the chat they scroll it, and at the very top honk loads older lines
from the Log, as when you scroll up. Shift+Left and Shift+Right move the end one
character on its line, or one word after a double-click; once you type in the
input, they select text there instead. Esc clears the
selection, and any other key clears it and then does its normal job. Ctrl+C
with text selected clears it and does not quit. In the input, text you select
with Shift and the arrow keys is copied by Ctrl+C.

To use the terminal's own selection instead, hold a key while you drag: Shift
in most terminals, Option in iTerm2, or Fn in Terminal.app.

To leave the mouse to the terminal, add this to the top level of the config
file, or run `honk --no-mouse` for one run:

```json
{ "mouse": false, "servers": [] }
```

Then a plain drag selects text, the terminal's copy and search work, and tmux
copy mode works on honk's pane. These stop working:

- Clicking a channel in the sidebar, a nick in the user list, a row in the
  omnibox, a nick, channel or link in the chat or the topic, and the "new
  messages below" bar.
- The hand pointer over things you can click.
- Scrolling the chat with the wheel. Use PageUp and PageDown, or Shift+Up and
  Shift+Down. Some terminals turn the wheel into Up and Down keys in
  full-screen programs, so the wheel walks through the lines you sent instead.
  Scroll back down to get your unsent text back.

### Clicked links

A click on a link in the chat or the topic opens it in your browser, with
`open` on macOS and `xdg-open` on Linux. Over SSH, and on Linux without a
display, honk opens nothing, and leaves the link to your terminal's own
Cmd+click or Ctrl+click.

To open links with another program, set `linkCommand` at the top level of the
config file. honk adds the URL as one more word and runs the command without a
shell, so the URL can't add options or commands of its own:

```json
{ "linkCommand": ["/usr/bin/open", "-a", "Safari"], "servers": [] }
```

A click on `https://example.com/café` then runs:

```
/usr/bin/open -a Safari https://example.com/caf%C3%A9
```

If the command can't start, or exits with an error, honk says so in the chat
where you clicked:

```
could not open the link: "linkCommand" ["/usr/bin/open","-a","Safarii"] exited with code 1
```

honk runs `linkCommand` everywhere, also over SSH, where it runs on the remote
machine. Only http and https links open, never one with a user name, such as
`https://github.com@evil.example/`.

`"linkCommand": false` makes a click open nothing. honk still marks links for
the terminal, so its own Cmd+click or Ctrl+click can still open them in your
normal browser. A change to `linkCommand` applies at once in `/settings`, or
after `/reload`.

### CTCP replies

When someone sends you a CTCP VERSION, honk answers with its version and its
website, and nothing more. It does not tell your OS, your CPU or your time:

```
-> NOTICE alice :\x01VERSION honk v0.2.0 - https://agustingianni.github.io/honk/\x01
```

CLIENTINFO gets the list of requests honk understands:
`CLIENTINFO ACTION CLIENTINFO PING TIME VERSION`. PING gets back the text it
sent, so the other person can measure the round trip:

```
-> NOTICE alice :\x01PING 1733061802123\x01
```

TIME gets the time in UTC, which tells nothing about where you are:

```
-> NOTICE alice :\x01TIME 2026-12-01T14:03:22Z\x01
```

To send your local time with its offset instead, such as
`2026-12-01T15:03:22+01:00`, add `"ctcpTime": "local"` to the top level of the
config file. This tells others your time zone, so it is off unless you set it.
Nothing shows on your screen when someone asks.

honk answers only a request sent to you, not one sent to a channel. It answers
at most one request every 2 seconds on each server, so a flood of requests
can't make the server disconnect honk for flooding. To answer none at all, add
this to the top level of the config file:

```json
{ "ctcpReplies": false, "servers": [] }
```

To ask someone yourself, use `/ctcp` or `/ping`. The reply shows in the buffer
you are in:

```
/ctcp bob version     -> bob: VERSION WeeChat 4.1
/ping bob             -> bob: 184 ms
```

A CTCP reply that you did not ask for shows in *status, at most one every 2
seconds on each server.

### DCC

DCC lets another person send you a file, or chat with you, straight from
their computer, not through the server, and lets you send a file the same way.
It is off by default: accepting an offer connects to the sender, and sending
a file tells the receiver, who then sees your IP address. With DCC off, an
offer only shows a line:

```
bob offered the file notes.txt (1.2 KB) over DCC. DCC is off: accepting would show bob your IP address.
```

To turn it on, add `dcc` to the top level of the config file. Only `enabled`
is needed; the other keys show their defaults:

```json
"dcc": { "enabled": true, "downloads": "~/Downloads/honk", "maxSizeMB": 100, "allowLan": false,
         "ports": [5000, 5010], "passive": "auto" }
```

`publicAddress`, `ports` and `passive` are for files you send (see "Send a
file" below).

Even then, honk asks for each offer, and nothing connects until you accept it:

```
bob (b@93.184.216.34) offers the file notes.txt (1.2 KB) from 93.184.216.34. Accepting connects to bob, who then sees your IP address. Type /dcc accept 1 to save it in ~/Downloads/honk, or /dcc decline 1.
/dcc accept 1              -> saves ~/Downloads/honk/notes.txt
/dcc accept 1 todo.txt     -> saves it as todo.txt
/dcc                       -> lists the offers, and how far each file is
/dcc close 2               -> stops a transfer or a chat
```

The user and host in parentheses come from the server, so they tell you who
sent the offer, while anyone can take the nick bob. When the host is an IP
address other than the one in the offer, the line adds ", not bob's host".
That is common behind NAT or a bouncer, so honk does not refuse the offer.

A chat opens a buffer named `=bob`. What you type there goes straight to bob.
It is not in the log, and it ends when either of you closes it.

honk protects you from a sender who means harm:

- The file name is cleaned: honk keeps only the part after the last `/` or
  `\`, and removes control characters, a dot at the start, and `:`. A file goes
  only into the `downloads` folder (created so that only you can open it), and
  never over another file: a second `notes.txt` becomes `notes (1).txt`.
- An offer bigger than `maxSizeMB`, or with no size, is refused. honk writes
  at most the size the offer gave, and gives up after 60 seconds with no data.
  A file that does not arrive whole is deleted.
- honk refuses offers that point to your own network or computer
  (`192.168.x.x`, `10.x.x.x`, `127.0.0.1` and the like), so a stranger can't use
  honk to reach a machine only you can reach. That includes this computer's
  own global IPv6 address and the devices next to it, such as `2a02:1:2:3::5`.
  Set `"allowLan": true` to accept DCC from people on your LAN. Link-local
  addresses (`169.254.x.x`, where a cloud server hands out its keys, and
  `fe80::`), multicast and reserved addresses, and ports below 1024, are always
  refused.
- At most 3 offers show on each server in 30 seconds, and an offer you don't
  answer is gone after 10 minutes.
- An offer that a bouncer plays back, or that comes in history, can't be
  accepted.
- An offer from someone you ignore with `/ignore` (all types, or `ctcp`)
  shows nothing.

#### Send a file

```
/dcc send bob ~/notes.txt
Offering notes.txt (1.2 KB) to bob from 203.0.113.5 port 5000. The offer shows bob your IP address. honk waits 5 minutes for bob to connect. /dcc close 3 cancels it.
bob connected from 203.0.113.5: sending notes.txt.
Sent notes.txt to bob (1.2 KB).
```

`/dcc` lists the files you send with how far each one is and its speed, and
`/dcc close 3` stops one. A file of less than 64 KB shows no speed: its time is
mostly the connect. Closing an offer that still waits sends bob `DCC REJECT`,
so a client that knows it, such as irssi or mIRC, stops showing the offer.
HexChat and WeeChat ignore it. honk listens on the first free port from
`ports`, takes only the first connection, and stops listening after it or after
5 minutes. A folder, a missing or unreadable file, or anything that is not a
regular file (a device, a pipe) is refused before any offer goes out. A symlink
is followed, as `cat` would, and the offer gives the name you typed. The offer
gives only the file's name, never its folder.

The offer holds your IP address. honk takes it from, in order:

1. `"publicAddress": "203.0.113.5"` in `dcc`: your router's address, with
   `ports` forwarded to this computer. An IP address, not a host name.
2. The address of your connection to the server. When that is a private
   address (`192.168.x.x`, `10.x.x.x` and so on), nobody outside your network
   can reach it, so honk uses passive DCC and says so. It does the same for an
   IPv6 address: many clients can't do DCC over IPv6, and most home routers
   drop a connection to it.

honk listens only on the address of your connection to the server. With
`publicAddress`, when that address is `127.0.0.1` (a bouncer or SSH tunnel on
this computer) or of the other IP version, it listens on every address.

A path with spaces needs no quotes, but may have them:
`/dcc send bob "~/my notes.txt"`.

With passive DCC, honk offers port 0, and the receiver listens instead and
answers with its address. honk connects to that address only when the answer
comes live from the nick you sent to, on the same server, with the number
(token) honk put in the offer, and only to an address honk would accept an
offer from (see above: no LAN address without `allowLan`, no port below 1024).
`"passive": "always"` uses passive DCC for every file, and `"never"` for none,
for example to send to someone on your LAN.

When honk knows the receiver's host, and the connection comes from another IP
address, the line says so (", not bob's host"). As with offers, honk does not
refuse it: NAT, a bouncer or IPv6 make that normal, and a cloak such as
`user/bob` is no address at all.

honk does not support DCC RESUME, receiving with passive DCC (an offer with
port 0), or encrypted DCC (SSEND, SCHAT).

### Typing

When someone in a channel or DM types, and their client sends typing notices
(Goguma, gamja and senpai do), honk shows it at the right end of the input
line, dimmed:

```
  libera/#honk > hello wor_              alice is typing
```

The text you type comes first: when it reaches the notice, the notice hides
until there is room again. A notice shows for 6 seconds after the last
"typing" from that person, or 30 seconds after "paused", and goes away at once
when they send their message, stop, leave or quit.

honk sends no typing notices of its own unless you add this to the top level
of the config file:

```json
{ "sendTyping": true, "servers": [] }
```

Then honk tells the channel or DM you type in that you are typing, at most
once every 3 seconds, and that you stopped when you clear the input without
sending. It tells nothing while you type a slash command other than `/me`.
Changing the key needs a restart of honk.

honk sends typing notices only to a server with the `message-tags` and
`labeled-response` capabilities whose `CLIENTTAGDENY` does not block `+typing`,
such as Ergo, InspIRCd, UnrealIRCd and soju. Libera.Chat blocks them. The
label tells honk which error answers a notice: a server refuses one as it
refuses a message (alice left, or you have no voice in a `+m` channel). honk
shows no such error, and sends that channel or DM no more notices until you
send it a message.

### What honk tells other people

A feature that tells other people something about you is off by default, and
one key turns it on ([ADR 0007](docs/adr/0007-features-that-tell-others-about-you-are-off-by-default.md)):

| What       | What others learn                                        | The key that changes it                     |
|------------|----------------------------------------------------------|---------------------------------------------|
| VERSION    | honk's version and website, nothing about your OS        | `"ctcpReplies": false` turns all CTCP replies off |
| PING       | your own text back                                       | `"ctcpReplies": false`                      |
| TIME       | the time in UTC; your local time only with the key       | `"ctcpTime": "local"`                       |
| Typing     | nothing; with the key, that you are typing in a channel or DM, and when you stop | `"sendTyping": true`         |
| DCC        | nothing: offers are ignored and you can't send, unless the key is set; then your IP address to whoever you accept from or send to | `"dcc": { "enabled": true }` |
| Realname   | `realname` from your config, or your nick                | `realname` on each server                   |
| Images     | nothing until you click an image link or type /preview; then the image's server sees your IP address | `"images": { "preview": "off" }`, at the top level or on one server |
| Links      | nothing until you click a link; then the site sees your IP address, also with a `proxy` set | `linkCommand`: another command, or `false` |

### Image previews

Under a message with an image link, honk shows one dim line. Nothing is
downloaded yet:

```
12:04 olaf | look at this https://i.example.com/cat.png
           | [image] cat.png  (click to view)
```

A click on that line, or `/preview <url>`, downloads the image and shows it in
a box over the chat. The caption names the host that sent the image, and the
link's host too when a redirect led elsewhere: `from evil.example via
trusted.example`. Any key or click closes the box. A link counts as an image
when its path ends in `.png`, `.jpg`, `.jpeg`, `.gif` or `.webp`.

Ctrl+O, or `/preview` alone, picks the newest image link in the buffer. Anyone
can post the newest link, so the box first shows its name and host, such as
`Load photo.webp from github.com?`, and loads it only when you press Enter. Any
other key closes the box without a request.

Loading an image tells its host your IP address and when you looked, so honk
loads one only when you ask. To turn previews off, with no placeholder line and
no request at all, add this to the top level of the config file:

```json
{ "images": { "preview": "off" }, "servers": [] }
```

With a `proxy` set (see [Proxy and Tor](#proxy-and-tor)), a preview loads
through the proxy of the server whose buffer is on screen, so the image host
sees the proxy's address, not yours. Through Tor, previews use a circuit of
their own, apart from the IRC connection's, so the image host can't match your
click to it. With `socks5h://`, `http://` or `https://`, the proxy looks up the image host's name, and
honk can't check where that name points: it still refuses an address in the
link and local names such as `localhost` or `router.lan`, but the rest is up to
the proxy. Tor refuses private addresses by itself; an `ssh -D` proxy reaches
the network of the machine it runs on. If an `https://` proxy's certificate is
rejected, the preview says "The image did not load: the proxy's certificate was
rejected." For a `.onion` server, previews are
always off, and the placeholder line says so: you did not choose to load
anything from the open web.

Behind a bouncer, honk sees only the bouncer's host, not the server it
connects on to, which may be an onion. To turn previews off on one server
only, give that server its own `"images"`:

```json
{
  "servers": [
    { "id": "libera", "host": "irc.libera.chat", "nick": "goose" },
    { "id": "hidden", "host": "bnc.home.example", "nick": "goose", "images": { "preview": "off" } }
  ]
}
```

Previews work on libera. On hidden, the placeholder lines say previews are off
for this server, and `/preview` and Ctrl+O make no request. A server can only
turn previews off: its `"click"` changes nothing when the top level says
`"off"`, and a `.onion` server stays off. `/reload` applies a changed server
value without a new connection. `"protocol"` is top-level only, since it
depends on the terminal, not on the server.

`"protocol"` picks how the image is drawn: `"auto"` (the default) uses Kitty
graphics or Sixel when the terminal has them, and Unicode half blocks
otherwise. `"blocks"` always draws half blocks and never sends a graphics
sequence to the terminal, for a terminal whose graphics code you do not trust.
Inside tmux, `"auto"` uses Kitty graphics or Sixel only when tmux has
`allow-passthrough` on and honk knows the outer terminal; otherwise it draws
half blocks. `"kitty"` and `"sixel"` force that protocol, also inside tmux,
where they need `allow-passthrough` to reach the terminal. `"sixel"` still
falls back to half blocks when the terminal does not report its size in
pixels, which is common inside tmux.

A link comes from anyone in the channel, so honk checks every download:

- Only http and https, and never to a private, loopback or link-local address
  such as `192.168.1.1`, `127.0.0.1` or `169.254.169.254`. honk checks the
  address it connects to, after DNS, and again after each redirect. On an
  IPv6-only network with NAT64, an address such as `64:ff9b::8.8.8.8` is checked
  by the IPv4 address in it.
- At most 3 redirects, 10 MB and 10 seconds, or 30 seconds through a proxy. A redirect from https to http is
  refused.
- Only PNG, JPEG, GIF and WebP, by the type the server declares and by the
  file's first bytes. A compressed answer (gzip) is refused.
- At most 8000 pixels on a side and 16 million pixels in all, read from the
  file's header before anything decodes it.
- No cookies, no Referer, and a generic User-Agent.

### Symbols that show as boxes or break the layout

honk draws a few Unicode symbols, such as the connection dot and the arrows on
join and part lines. If your font has no glyph for them, or your terminal draws
them 2 columns wide (iTerm2 does with "Treat ambiguous-width characters as
double width"), draw plain ASCII instead, in the config file or for one run
with `--ascii`:

```json
{ "ascii": true, "servers": [] }
```

honk turns this on by itself when `TERM` is `dumb` or `linux`. `--no-ascii`
turns it off for one run.

### Emoji that break the layout

Terminals do not agree on how many columns some emoji take. A family emoji
such as 👨‍👩‍👧‍👦 takes 2 columns in Ghostty and 8 in Terminal.app. honk asks
the terminal at startup and measures text the same way. If emoji still leave
marks on the screen or push text out of line, tell honk to count each code
point on its own:

```sh
OPENTUI_FORCE_WCWIDTH=1 honk
```

`OPENTUI_FORCE_UNICODE=1` does the opposite, for a terminal that keeps an
emoji sequence together but that honk does not recognize.

## Community

Ask questions and talk about honk in `#honk` on Libera.Chat. honk can take you
there:

```sh
honk --nick yournick ircs://irc.libera.chat/#honk
```

Answers may take a few hours. For a bug, open an
[issue](https://github.com/agustingianni/honk/issues) so it is not lost.
Everyone follows the [code of conduct](CODE_OF_CONDUCT.md).

## Website

The website is the plain HTML in `site/`. A push to `main` that changes
`site/` publishes it to https://agustingianni.github.io/honk/ through the
`pages` workflow. `site/install.sh` is the install script above.

The recording on the website comes from `scripts/demo.tape`. To record it
again after a UI change, install [VHS](https://github.com/charmbracelet/vhs)
and run `bun run record-demo`. It writes `site/demo.mp4`, `site/demo.webm`
and `site/demo.png`.

## Development

```sh
bun install
bun run dev         # run with hot reload
bun run demo        # run the offline demo
bun run typecheck
bun run build       # binary for this machine in dist/honk
bun run release     # binaries for every platform in dist/
```

The built-in themes are listed in `src/themes/catalog.json`. To choose them by
looking at each one in the demo, run `bun run review-themes` (y keeps a theme, n
leaves it out). After you edit `catalog.json` by hand, run
`bun run fetch-themes`. Both commands rewrite `src/themes/schemes/`,
`bundled.ts` and `SOURCE.md`; commit those files.

## Testing on Linux

`scripts/test-linux.sh` runs the Linux binaries and `install.sh` in Docker, on
Alpine, Debian, Ubuntu, Fedora and Arch Linux, for x64 and arm64 (Arch Linux
on x64 only). In each
container it installs honk with `install.sh` and runs `honk --demo`.

```sh
bun run release
sh scripts/test-linux.sh               # every distro
sh scripts/test-linux.sh alpine:3.20   # one image
```

`scripts/test-docker-image.sh` runs `honk --demo` in the Docker image with the
hardening flags from [Run with Docker](#run-with-docker), and checks that it
draws the demo, writes no file, and stops cleanly. To build the image for this
machine's CPU and test it:

```sh
bun run build
arch=$(docker version -f '{{.Server.Arch}}')   # amd64 or arm64
cpu=$([ "$arch" = amd64 ] && echo x64 || echo arm64)
mkdir -p "dist/docker/$arch"
cp dist/honk "node_modules/@opentui/core-linux-$cpu/libopentui.so" "dist/docker/$arch/"
docker build -t honk-test .
sh scripts/test-docker-image.sh honk-test
```

This needs a Linux `dist/honk`. On a Mac, `bun run release` builds the Linux
binaries: copy `dist/honk-linux-arm64` to `dist/docker/arm64/honk` instead.

## Releasing

[release-please](https://github.com/googleapis/release-please) keeps a pull
request open, such as "chore(main): release 0.3.0", that sets the next version in
`package.json` and adds its section to `CHANGELOG.md`. It writes both from the
commit messages, which follow [Conventional Commits](https://www.conventionalcommits.org):
`feat:` bumps the minor version, `fix:` the patch version. See AGENTS.md.

To release, edit the changelog in that pull request if you like, and merge it.
The release-please workflow then tags the merge commit, builds the binaries,
runs `scripts/test-linux.sh` on an x64 and an arm64 runner, and only if every
distro passes, signs the binaries, attaches them to the GitHub release, and
publishes it. Until then the release is a draft, so `install.sh` and the update
check don't see it.

Next to that, the workflow puts the same binaries into the Docker image, runs
`scripts/test-docker-image.sh` on both runners, and pushes the image to
`ghcr.io` under its version tag. Once the release is public, it moves the tag
of its minor version (`0.3` for 0.3.1) and `latest` too, if this is the newest release. A problem with the
image never holds back the binaries.

The first push creates the package as private. Make it public once: on GitHub,
open the package from the repository's Packages, then Package settings, then
Change visibility.

## License

[MIT](LICENSE)
