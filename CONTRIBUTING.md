# Contributing to honk

Thanks for helping with honk. This page explains how to report a problem, how
to set up the code, and what a pull request needs before it can merge.

Everyone who takes part follows the [code of conduct](CODE_OF_CONDUCT.md). In
short: be excellent to each other.

## Ask a question

Ask in `#honk` on Libera.Chat: `honk --nick yournick ircs://irc.libera.chat/#honk`.

## Report a bug or ask for a feature

Open an issue on [GitHub Issues](https://github.com/agustingianni/honk/issues).
The bug form asks for what happened, the steps to reproduce it, and your honk
version (`honk --version`).

For a security problem, do not open a public issue. Report it privately, as
[SECURITY.md](SECURITY.md) explains.

Before you start on a large change, open an issue first, so we can agree on the
design before you write the code.

## Set up

honk runs on [Bun](https://bun.sh).

```sh
git clone https://github.com/agustingianni/honk.git
cd honk
bun install
git config core.hooksPath scripts/hooks
```

The last line turns on the pre-push hook. It runs the typecheck and the tests
before every push.

The commands you need most:

```sh
bun run dev         # run honk with hot reload
bun run demo        # run the offline demo, no server needed
bun run typecheck
bun run test
```

The tests start fakeircd, a small IRC server for tests, on a free port. To try
honk against it by hand, run `bun run fakeircd --port 6667`. It also uses the
next port, 6668.

[Development](#development) below lists the other commands, such as the
build and the theme tools. [GLOSSARY.md](GLOSSARY.md)
explains the words the code uses, and [docs/adr/](docs/adr/) records the larger
design decisions.

## Website and docs

The website has two parts, and the `pages` workflow publishes both to
https://agustingianni.github.io/honk/ after a push to `main` that changes
either one:

- The landing page is the plain HTML in `site/`. `site/install.sh` is the
  install script.
- The docs are a [Starlight](https://starlight.astro.build) site in `docs-site/`,
  published under `/honk/docs/`. Each page is a Markdown file in
  `docs-site/src/content/docs/`, and the sidebar is in `docs-site/astro.config.mjs`.

A change that users can see updates its docs page in the same pull request.
Tests read the pages: they check that the Keys page names every key, that each
JSON example is a valid config, and that every link honk prints (`docsUrl` in
`src/docsUrl.ts`) names a page and a heading that exist.

To see the docs as you edit them:

```sh
cd docs-site
bun install
bun run dev         # http://localhost:4321/honk/docs/
```

The recording on the website comes from `scripts/demo.tape`. To record it
again after a UI change, install [VHS](https://github.com/charmbracelet/vhs)
and run `bun run record-demo`. It writes `site/demo.mp4`, `site/demo.webm`
and `site/demo.png`.

The short feature clips on the website and in the docs come from
`scripts/tapes/`, one tape per clip. `bun run record-clips` records them all,
and `bun run record-clips themes pins` records only those. It also needs
`cwebp` (`brew install webp`), which turns each clip's still image into WebP.
Each clip starts `honk --demo` with a fresh, empty HOME, so it never touches
your own config. VHS can't send Alt with an arrow or a digit, so the tapes use
the leader key instead: Ctrl+X 1 for Alt+1.
The search clip needs a log, which the demo does not keep:
`scripts/tapes/start-search.sh` fills one with made-up chat
(`scripts/tapes/seed-log.ts`) and runs honk against fakeircd on port 16967.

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
hardening flags from [Run with Docker](https://agustingianni.github.io/honk/docs/start/docker/), and checks that it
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

## Pull requests

Make one pull request per user-visible change, on its own branch:

```sh
git switch -c join-key
# work and commit
git push -u origin join-key
gh pr create
```

Commits on the branch can say anything. The pull request is squash merged into
one commit on main, and its title becomes that commit's subject.

### The title

The title follows [Conventional Commits](https://www.conventionalcommits.org).
For `feat`, `fix` and `perf`, it also becomes one line in CHANGELOG.md, so write
it for people who use honk, in the imperative, lowercase after the colon:

```
feat: connect to several servers at once
fix: /join now accepts a channel key
perf: start faster with many channels in the config
```

A title such as `feat: add ServerPool class` tells a user nothing. Put the
implementation details in the description instead.

| Type | Use it for |
|---|---|
| `feat` | something new a user can see or do |
| `fix` | a bug a user could hit |
| `perf` | faster or lighter, same behavior |
| `refactor`, `test`, `docs`, `chore`, `ci`, `build` | everything else |

A `!` after the type marks a breaking change, when a config key, a command or a
flag changes or goes away: `feat!: rename the config key theme to colors`.

[AGENTS.md](AGENTS.md) has the full rules, including how to list several
changelog lines when one pull request holds more than one change.

### The description

The pull request template asks for three things:

- What changes, for a user. Show a real command and what honk prints. For a
  change you can see, add before and after screenshots.
- The design: the files and functions that changed, and why this way.
- The tests you added or changed.

### Before it merges

A pull request merges only after the `Typecheck and build` and
`Check commit messages` checks pass. Add tests for the change: a fix gets a
test that fails without it.

## License

By contributing, you agree that your contribution is licensed under the
[MIT License](LICENSE), like the rest of honk.
