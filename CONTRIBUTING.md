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

The [Development](README.md#development) section of the README lists the other
commands, such as the build and the theme tools. [GLOSSARY.md](GLOSSARY.md)
explains the words the code uses, and [docs/adr/](docs/adr/) records the larger
design decisions.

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
