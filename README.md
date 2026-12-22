# lif

A lightweight local task management tool built for agents.

## Start a board

```sh
lif init                # asks for the ID prefix at a terminal
lif init --prefix app   # or names it
```

`lif init` creates `.lif/config.yaml`, which defines the ID prefix, the lifecycle, group levels, and
known tags.
The ID prefix is 1 to 10 characters, lowercase letters and digits, starting with a letter. Without
`--prefix`, lif asks at a terminal and offers a prefix derived from the folder name. With
`--no-input` or no terminal, it takes that default.

In a git repository the config lives in `.lif/` in the primary checkout, and the database lives in
`lif/lif.db` under the shared git directory. A sandboxed agent in a linked worktree cannot write the
primary checkout. A sandbox that lets it write the shared git directory, as the Claude Code sandbox
does, lets it record its work, and a stricter sandbox must be granted that `lif/` folder. Every
worktree of the clone uses both. `lif init` writes a `.gitignore` inside `.lif/` that
ignores everything there, so the board stays out of version control without changing a tracked file.
Outside git, lif uses the nearest `.lif/` at or above the working directory, which holds both the
config and the database, `lif.db`. If such a folder later becomes a git repository, lif keeps using
the database in `.lif/`. It says so on each command until someone answers its question: at a terminal
it asks whether to relocate the database under the shared git directory, and after a no it stays
quiet. `lif init` relocates the database at any time.

A bare repository has no primary checkout, so lif refuses to run there. It also refuses in a linked
worktree of a repository made with `--separate-git-dir`, because git cannot name its primary checkout.
That refusal does not cover a separate git directory named `.git`.

## Work with tasks

A task ID is the board's prefix and a number, such as `app-12`. A command also takes the number
alone. Every command below prints JSON with `--format json`.

`lif add` creates a task in the config's initial state. `--body -` reads the body from stdin.

```sh
lif add "Write the parser" --body "Start with the grammar."
```

`lif show` prints one task, followed by its log: each note and move, oldest first.

```sh
lif show app-1
```

`lif list` prints tasks in order, without those whose state has kind `done` or `dropped`. `--all`
prints every task. `--state` and `--kind` pick tasks, and each may repeat.

```sh
lif list --kind active --state todo
```

`lif edit` changes the title, the body, or both.

```sh
lif edit app-1 --title "Write the config parser"
```

`lif move` moves a task to another state and records the move in its log. It is the only way to
change a state, and it refuses a move the config does not list. The one exception is a task whose
state the config no longer defines, which may move to any state the config defines. `--note`
records a note with the move, and `--note -` reads it from stdin.

```sh
lif move app-1 doing --note "Starting with the grammar."
```

`lif note` adds a note to a task's log. `-` as the text reads stdin.

```sh
lif note app-1 "The grammar needs a second pass."
```

## Tags

A task can carry tags. A tag is 1 to 64 characters with no whitespace, no comma, and no control
character, and tags are compared exactly, so `Bug` and `bug` are two tags.

```sh
lif tag app-1 bug area:cli   # add tags
lif untag app-1 area:cli     # remove tags
lif tags                     # list each tag with the number of tasks that carry it
```

`lif add` and `lif list` take `--tag`, which may repeat. `lif list` shows the tasks that carry every
named tag, and still leaves out finished ones unless `--state`, `--kind`, or `--all` asks for them.

```sh
lif add "Fix the parser" --tag bug
lif list --tag bug --tag area:cli
```

The config names and explains the known tags:

```yaml
tags:
  bug: { means: "Something that worked and no longer does." }
  p1: { means: "Do before anything unmarked." }
```

Any tag is accepted, and `lif tags` shows which ones are known.

## Develop

lif needs the Bun version named under `engines` in `package.json`, and Node.js on `PATH`, because Vite+ and `loom build` run on Node: 22.23.2 or later in 22.x, 24.11 or later in 24.x, or 26 and later.

```sh
bun install --frozen-lockfile   # install, and set up the pre-commit hook
bun run check                   # lint, format check, and type check
bun test
bun run build                   # bundle to dist/
```

Installing runs `vp config`, which points this clone's `core.hooksPath` at `.vite-hooks/_`. In a checkout or worktree where `bun install` has run, the hook checks staged files on each commit.
