---
name: simplify-module
description: Pick one module of honk and remove code that does not earn its place, with proof for each removal.
disable-model-invocation: true
---

# Simplify one module

A module is one file in `src/` plus its test file, if it has one.

## 1. Pick the module

Choose a file between 100 and 600 lines that has had no simplification in its
last 20 commits (`git log --oneline -20 -- <file>`). If the user named a file,
use that one. Say which file you picked and why, in one sentence.

## 2. Look for extra code

Read the whole module, its callers, and its tests. Look for four kinds of
extra code:

1. **Checks that cannot fail.** The value was already checked earlier, or the
   type system already rules the case out. Example: `if (!nick) return` inside
   a function whose only caller already returns early on an empty nick.
2. **Checks whose failure is fine without them.** Without the check, the code
   still fails in a clear way: an error message or a rejected command. A
   crash, a hang, a silent wrong result, or bad data written to disk is not
   clear, so a check that prevents one of those stays.
3. **Helpers that do not earn their place.** A function with one caller that
   is short enough to read inline, or a general function (options, type
   parameters, callbacks) with only one real use.
4. **Tests that add nothing.** A test that checks the same behavior as another
   test, or one that checks how the code is built inside instead of what it
   does.

Keep these, even when they look extra:

- Checks on input from outside honk: IRC server lines, user commands, config
  files, the network, the web UI. These are trust boundaries.
- Tests added for a bug fix. Check with `git log -S '<test name>'`.
- Readable code. Each change must leave the code as easy to read as before, or
  easier. Fewer lines through dense one-liners is not a simplification.

The step is done when every function and every test in the module has been
checked against the four kinds.

## 3. Prove each change

For every change, write down:

- `file:line`
- what goes away, and the net line count, such as "-12 lines"
- the proof:
  - kind 1: the `file:line` of the earlier check, or the type that rules the
    case out
  - kind 2: what the user sees without the check
  - kind 3: the caller count
  - kind 4: the name of the test that already covers the behavior

A change without proof is dropped.

## 4. Report or change

If no change survived step 3, say so and stop. That is a good result. List
the functions and tests you checked, so the user can see the module was
looked at.

If changes survived, follow AGENTS.md: make them in a new worktree, run the
typecheck and the tests, and open one pull request. Behavior stays the same,
so the title uses `refactor:`, or `test:` if only tests change. Put the list
from step 3 in the pull request description.
