# ![lif](docs/assets/lif-banner.svg)

**You define how work moves. lif enforces those rules for your coding agents.**

lif is a local task board. If an agent tries to skip a step, lif keeps the task
where it is and shows which moves are allowed.

Every Git worktree in the same clone shares one board. The tasks and rules stay
on your machine, out of version control.

[First project](docs/getting-started.md) · [Documentation](docs/README.md) · [Commands](docs/reference/commands.md)

## What happens if an agent skips review?

[Build lif](docs/getting-started.md#build-lif) and try this in a fresh project
outside the lif checkout. Start a board, add a task, and move it into `doing`.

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
