# Start your first project

Install lif, give a coding agent a task, and check what happened after it
finishes. You can run both sides of this example in one terminal.

## Install lif

```sh
curl -fsSL https://raw.githubusercontent.com/dbtlr/lif/main/install.sh | sh
```

You need Git, and macOS on Apple silicon or Linux on arm64 or x64. There is no
binary for Intel Macs or Alpine Linux yet. The script checks the download
against the release’s checksums and puts lif in `~/.local/bin`. If that folder
is not on your PATH, it prints the line that adds it. To update later, run
[`lif self-update`](reference/commands.md#self-update).

### Verify where lif was built

Each release has a signed attestation that this repository’s release workflow
built the binary. Neither the script nor `lif self-update` checks it. To check
it yourself, use the [GitHub CLI](https://cli.github.com), signed in:

```sh
gh attestation verify ~/.local/bin/lif --repo dbtlr/lif
```

It exits with an error if the file is not one that the repository’s workflows
built and attested.

### Build lif from source

Use Git, Bun 1.5.0, and [a supported Node.js version](contributing.md#requirements)
in a Bash or Zsh terminal. Start with a fresh checkout of lif.

```sh
git clone https://github.com/dbtlr/lif.git
cd lif
bun install --frozen-lockfile
bun run compile
export PATH="$PWD/dist:$PATH"
lif --version
```

If you already have a checkout, start at `bun install` in its root. Installing
also sets up the [commit hook](contributing.md#checks). `dist/lif` is one
binary that runs without Bun or Node.js. The PATH change makes it available in
this terminal. Check that `command -v lif` points to this checkout’s `dist/lif`.

## Start a board

**Leave the lif checkout before running board commands.** Even a command
that lists tasks can create or upgrade a database. Use a new, temporary
Git repository for this walkthrough.

```sh
example=$(mktemp -d) && cd "$example" && git init
git rev-parse --show-toplevel
```

Check that Git printed the new temporary directory. Stop if it printed a
different repository or reported an error.

```sh
lif init --prefix app
```

If you have Claude Code or Codex, `lif init` may ask `Teach new agent sessions
this project's rules?` Yes adds a [hook](reference/commands.md#hooks) to your
own agent settings, which covers every project on your machine that has a
board. This one is for practice, so No is a fine answer. If you built lif from
source, the hook would run the binary in that checkout. You can run
`lif hooks install` later.

```sh
lif add "Make reset links single-use"
```

lif writes the rules to `.lif/config.yaml` and prints `Created app-1` for the
first task. Its initial state is `todo`. The board stays out of Git. Run
`git status --short` to check that the example has no files to commit.

## Give the task to an agent

An agent working in this clone can use the same commands from any of its
[worktrees](guides/storage.md). Give it the task ID and ask it to read
the task, start work, and leave a note when the fix is ready for review.
Without an ID, it can ask [`lif next`](reference/commands.md#next-and-order)
what is ready. That command lists the tasks in the order you set.

```sh
lif show app-1
lif move app-1 doing
lif move app-1 review --note "Tested reuse."
```

The last command prints `Moved app-1 from doing to review`. On a new board,
trying to skip `review` [leaves the task in `doing`](../README.md#what-happens-if-an-agent-skips-review).

## Check the result

Read the note and review the fix. If it needs another pass, move the task
back to `doing`. For this example, accept it.

```sh
lif show 1
lif move 1 done
lif list --all
```

The number `1` is short for `app-1`. The first command shows the moves to
`doing` and `review` and the agent’s note. After you move the task to `done`,
run `lif show 1` again to see the final move in the log.

`lif list --all` includes the finished task. Plain `lif list` leaves it out.

lif checks the sequence of states. It cannot tell who reviewed the code or
whether the tests passed.

Continue in this example repository to [change the review rule](guides/lifecycle.md).
To start a board in an existing project, run `lif init` from the primary
checkout and choose an ID prefix.
