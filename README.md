# ![lif](docs/assets/lif-banner.svg)

**You define how work moves. lif enforces those rules for your coding agents.**

lif is a local task board. If an agent tries to skip a step, lif keeps the task
where it is and shows which moves are allowed.

Every Git worktree in the same clone shares one board. The tasks and rules stay
on your machine, out of version control.

[First project](docs/getting-started.md) · [Documentation](docs/README.md) · [Commands](docs/reference/commands.md)

## Install

**lif has no release yet, so this command does not work today.** Until the
first one, [build lif from source](docs/getting-started.md#build-lif-from-source).

```sh
curl -fsSL https://raw.githubusercontent.com/dbtlr/lif/main/install.sh | sh
```

It puts one binary in `~/.local/bin`, for macOS and Linux. After that,
`lif self-update` installs the newest release.

## What happens if an agent skips review?

Try this in a fresh project outside the lif checkout. Start a board, add a
task, and move it into `doing`.

```sh
lif init --prefix app
```

`lif init` may ask whether to teach new agent sessions this project's rules.
Answer before you go on. No is fine for a try.

```sh
lif add "Make reset links single-use"
lif move 1 doing
```

Suppose your agent fixes the bug, runs the tests, and tries `lif move 1 done`.
With the default rules, lif refuses the move.

```text
app-1 cannot move from doing to done.
From doing, move it to one of:
review, todo, dropped.
```

The agent can move the task to `review` and leave a note.

```sh
lif move 1 review --note "Tested reuse."
```

After you accept the fix, run `lif move 1 done`. Run `lif show 1` to see
each move and the agent’s note.

If your project allows a direct move from `doing` to `done`,
[change that rule in the board’s config](docs/guides/lifecycle.md).

## How does an agent learn the rules?

`lif hooks install` adds one [hook](docs/reference/commands.md#hooks) to Claude
Code and Codex. When a session starts in a project with a board, the hook gives
the agent [`lif guide`](docs/reference/commands.md#guide), which lif writes
from that project’s config. In every other project it is silent.

## License

[MIT](LICENSE). The binary also holds code from
[other projects](THIRD_PARTY_NOTICES.txt), under their own licenses.
