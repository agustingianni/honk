# AGENTS.md

## Commit messages

Commits use [Conventional Commits](https://www.conventionalcommits.org). The
release tooling reads them: the type decides the next version, and the subject
of each `feat` and `fix` commit becomes one line in CHANGELOG.md. Write that
subject for people who use honk, in the imperative, lowercase after the colon.

| Type | Use it for | Version bump |
|---|---|---|
| `feat` | something new a user can see or do | minor |
| `fix` | a bug a user could hit | patch |
| `perf` | faster or lighter, same behavior | patch |
| `refactor`, `test`, `docs`, `chore`, `ci`, `build` | everything else | none |

A `!` after the type marks a breaking change: config keys, command names, or
flags that change or go away, such as `feat!: rename the config key theme to colors`.

Good subjects describe what the user gets:

```
feat: connect to several servers at once
fix: /join now accepts a channel key
perf: start faster with many channels in the config
```

The changelog only shows the subject, so a subject such as
`feat: add ServerPool class` tells a user nothing. Put the implementation
details in the pull request description.

Make one pull request per user-visible change, so each change gets its own
changelog line. Tests, docs, and refactors that belong to a change go in that
change's pull request.

A pull request is squash merged into one commit on main. Its title becomes the
commit subject, and the commit gets no body. When a pull request holds several
user-visible changes anyway, list every changelog line, the title's one too, in
an override block at the bottom of its description. release-please reads the
block instead of the commit, and each message in it becomes one changelog line:

```
BEGIN_COMMIT_OVERRIDE
feat: run omnibox actions on any server, not only the active one

feat: rank omnibox matches like fzf and highlight the matched letters

feat: rank the omnibox actions you used last first
END_COMMIT_OVERRIDE
```

Write each message on one line, however long. release-please reads the block of
a merged pull request too, so a wrong changelog line is fixed by editing the
description and then running release-please again: `gh run rerun` on the last
run of the release-please workflow.

A commit pushed straight to main (see below) keeps its body, and release-please
reads every body line that starts with `word: ` as one more message, even inside
a paragraph. Wrap that body so no line starts that way: "A second word picks the
server: #rust beta" must not wrap right before "server:".

CI checks the subjects, and so does the pre-push hook (see below).

## How to work

Every change starts in its own git worktree, made from the latest main. The
main checkout stays on main with no edits of its own, so no agent sees another
agent's half-done edits or stray files.

```
git fetch origin
git worktree add ../honk-join-key -b join-key origin/main
cd ../honk-join-key && bun install
```

Each change that gets a changelog line (`feat`, `fix`, `perf`) goes on its
own short-lived branch and lands through a pull request. The squash merge
turns the branch into one commit with the pull request's title, so commits on
the branch can say anything, such as `wip`.

```
# work and commit in ../honk-join-key
git push -u origin join-key
gh pr create --title "fix: /join now accepts a channel key" --body-file pr.md
```

Before a pull request opens, follow `docs/agents/verify-a-change.md`: the
reviews to run, how to drive honk live and make screenshots, how to change a
test, how to measure speed, and how to check a key design.

A pull request merges only after `Typecheck and build` and
`Check commit messages` pass. The user reviews it and then merges it, or runs
`gh pr merge <number> --squash --auto` so that GitHub merges it once the checks
pass.

main does not require a branch to be up to date before it merges, so two pull
requests that each pass can break main together. When other pull requests
merged after a branch's checks ran, run `gh pr update-branch <number>` and let
the checks pass again before it merges. This matters most for a new config
key, which also needs an entry in `src/configSchema.ts` and `bun run schema`.

After each merge, watch the `ci` run on main:

```
id=$(gh run list --branch main --workflow ci --limit 1 --json databaseId -q '.[0].databaseId')
gh run watch $id --exit-status
```

When main is red, its fix comes first, in its own small pull request. Check
the open and just-merged pull requests before you write one: another agent may
have the fix already.

For stacked pull requests, after the base squash merges, move the child onto
main:

```
git rebase --onto origin/main <old-base-branch>
gh pr edit <number> --base main
```

`docs`, `chore`, and `ci` changes may go straight to main. They still use a
worktree, and push its branch to main with `git push origin HEAD:main`.

When the pull request is merged, or the push to main is done, remove the
worktree and its branch. `-D` is needed because git does not see a squash
merged branch as merged.

```
git worktree remove ../honk-join-key
git branch -D join-key
```

Remove only the worktrees you made. Others belong to the user or to running
work; `../honk-proxylab`, for one, runs the proxy lab.

Run `git config core.hooksPath scripts/hooks` once in each clone. Every
worktree of the clone shares the setting. Then `scripts/hooks/pre-push` runs
the typecheck and the tests before every push, and checks the commit subjects
of a push to main.

The tests start fakeircd on a free port. A manual `bun run fakeircd` takes
`--port N` and also uses port N+1, so give each worktree its own port.

## Layers

Each file in `src/` belongs to one layer, and imports run in one direction:

```
app  ->  tui  ->  core  ->  protocol  ->  shared
```

`app` is `src/index.tsx` and the other wiring. `tui` is the terminal Client.
`core` owns the connections, the Log, state, and config. `protocol` is the IRC
protocol layer in `src/irc/protocol/`. `shared` holds small helpers that know
nothing of the Core or a Client. A layer may import its own layer and any layer
to its right.

`src/boundaries.test.ts` checks this. A new file needs an entry in its
`LAYERS` list. Its `KNOWN` list holds the breaks that exist today; it may only
shrink, so never add a line to it.

ADR 0008 splits honk into a Core and Clients that talk over a protocol. Then
the TUI can no longer call into the Core, though the test still allows it
today. In new TUI code, do not import state or I/O from the Core: the
manager, config, the settings file, or the Log. Take a narrow type that names
only what the code calls, as `src/ui/logSearch.ts` does, and let `App.tsx` or
`src/index.tsx` pass the real object in:

```ts
import type { Log } from "../log/log.ts";

export type LogSearch = Pick<Log, "search" | "context"> | { off: string };
```

Pure helpers from the Core, such as `sameNick` or `bufferKey`, are fine to
import. They will move to a layer that every Client can use.

## Releases

release-please owns the `version` in package.json, the git tags, and
CHANGELOG.md. It keeps a release PR open; the user merges it to release.
Changes go in commit messages, which release-please turns into the changelog.

## Agent skills

### Issue tracker

Issues live in GitHub Issues for agustingianni/honk, used through the `gh`
CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`,
`ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See
`docs/agents/domain.md`.
