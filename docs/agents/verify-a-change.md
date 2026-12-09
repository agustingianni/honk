# Verify a change before its pull request

Passing CI is not a review, and unit tests are not a live check. Every change
goes through these steps, in this order, before its pull request opens.

1. Commit the change.
2. Run `/code-review` and fix what it finds. Do this for work another agent
   wrote too, before you vouch for it.
3. Run `/simplify` and apply its cleanups.
4. Drive the change live, on this final code (see below). The step is done
   when each item of the checklist has an observed result.
5. When the change shows on screen, make before and after images (see below).
6. Open the pull request. Its "Checks" section lists what you drove live, and
   names anything you did not drive, and why.

## Drive the change live

Make a checklist from the diff. Each setting, command, key, or code path that
the change adds or alters gets one live step, with a result you observed:
text on the screen, pixels, a BEL byte, a line in the server log. Add a step
for each way the change meets another feature, such as a theme picked in the
picker and then `/reload`.

Run honk in tmux against fakeircd. Use fakeircd to make the other side act:

```
bun run fakeircd --port 17530
curl -d '{"from":"alice","target":"#honk","text":"hi goose"}' localhost:17531/say
```

For two servers, give each its own port and `--network`. Without it both show
as FakeNet:

```
bun run fakeircd --port 17530 --network alpha
bun run fakeircd --port 17540 --network beta
```

Connect one honk to each fakeircd. A second honk on the same fakeircd gets the
nick `goose_`, so mentions of `goose` reach only the first one.
`dev/fakeircd/README.md` lists every control route and flag, such as
`--without-cap` for a server that lacks a cap.

`bun run src/index.tsx --demo` gives three servers and a full sidebar with no
fakeircd, but it keeps no Log, so search needs fakeircd.

### Keep honk away from the user's real files

The user's own honk reads `~/.config/honk/config.json`, which holds their
real servers. It keeps its Log in `$XDG_DATA_HOME/honk/logs.db`, its state in
`$XDG_STATE_HOME/honk/state.json`, and the update check in
`$XDG_CACHE_HOME/honk/update-check.json`. A live run that leaves out any of
these connects to the user's servers as the user, or writes test lines into
their Log. Give every instance its own scratch folder for all four:

```
S=$SCRATCH/run1
XDG_DATA_HOME=$S/data XDG_STATE_HOME=$S/state XDG_CACHE_HOME=$S/cache \
  bun run src/index.tsx --config $S/config.json
```

Check that it talks only to 127.0.0.1:

```
lsof -nP -iTCP -sTCP:ESTABLISHED | grep bun
```

Stop it by closing the tmux session you started it in.

### fakeircd restarts

fakeircd numbers its msgids from `m1` each time it starts. After a restart,
honk still holds the old msgids, so it drops the first new lines as Replays,
including the "You joined" line. This is not a honk bug. Send a few throwaway
lines with `/say` until the new msgids pass the old ones.

### Update features

From source the version is `dev`, and the update check refuses to run. Set a
version at run time with the bare `bun -d` form (`bun run --define` does not
work):

```
bun -d '__HONK_VERSION__:"v0.2.0"' src/index.tsx --config $S/config.json
```

Set `XDG_CACHE_HOME` as above. To make GitHub unreachable, also set
`HTTPS_PROXY=http://127.0.0.1:1`.

### Public IRC networks

Test against fakeircd first. A public network treats bot-like nicks and quick
repeated connections as abuse: on 2026-11-30, Libera banned the user's IP
address after a few test connections with the nick `honkprobe<n>`. When a
public server is really needed, ask the user first, then make one connection
with a normal nick. Even a one-line probe counts as a connection.

## Before and after images

A pull request that changes how something looks gets a before and an after
image in its description. An issue about something visual gets an image of
the problem.

1. Run honk from main and from the branch side by side, each with its own
   scratch folder. Changing the theme in honk rewrites that config.
2. Capture each pane with its colors: `rex capture -b BLOCK --format=html`, or
   `tmux capture-pane -e -p` and a small ANSI-to-HTML script. A capture holds
   only the visible rows, so hide the sidebar (Ctrl+B) and the user list
   (Alt+U), and send short lines.
3. Put both captures in one HTML page and screenshot it:
   ```
   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
     --screenshot=out.png --window-size=W,H file://$PWD/page.html
   ```
   Give each new screenshot a new file name: reading a PNG again at the same
   path can show the old image. Look at the PNG before you post it. When
   colors matter, check the `rgb()` values in the capture, not only the image.
4. `gh` cannot upload images. Push the PNG to the orphan branch `pr-images`,
   in a folder named after the pull request or issue number, and link it as
   `https://github.com/agustingianni/honk/raw/pr-images/<number>/<file>.png`.
   For an issue, open it first to get its number, then add the link with
   `gh issue edit <number> --body-file`.

## Changed tests

A refactor may change a test, for example when the refactor removes a private
field the test reached into. The changed test must check the same behavior as
before. Put the test change in its own commit, before the refactor. Show that
it still catches its bug: it passes on the old code, and it fails when you put
the bug back. Say in the pull request what changed and why it tests the same
thing.

## Measuring speed

`bun run src/index.tsx` runs React's development build. Its performance
tracking takes about 75% of the CPU, so measure with `NODE_ENV=production`,
as release builds do (`scripts/build.ts`). Other traps:

- In production React, a `<Profiler>`'s `onRender` is never called.
- `bun --cpu-prof` charges idle time to the last function that ran. Count
  samples, not times.
- Bun's `performance.eventLoopUtilization()` returns zeros. Measure loop lag
  with the delay of a 100 ms `setInterval`, and CPU with
  `process.cpuUsage()`.

## Key and input design

A decision about keys, key config, or terminal input is checked against
opentui (`node_modules/@opentui/*`, including `@opentui/keymap`) and opencode
(github.com/sst/opencode, `packages/tui`). Shallow-clone opencode into a
scratch folder and read it. Test input parsing with opentui's own
`parseKeypress`, not with key objects built by hand. The pull request says
which decisions match theirs and which differ.
