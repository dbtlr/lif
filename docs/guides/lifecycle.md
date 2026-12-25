# Configure the lifecycle

A lifecycle defines the states a task can be in and the moves between them.
Suppose your project sometimes accepts a fix without a separate review.
You can allow a direct move to `done` and keep `review` as an option.

## Try the current rule

Continue in the temporary repository from [your first project](../getting-started.md).
The board has one finished task and still uses the default config.

```sh
lif add "Fix the reset email subject"
lif move 2 doing
```

Run `lif move 2 done` separately. Expect a refusal and exit code 1. The
message lists `review`, `todo`, and `dropped` as the allowed moves.
Run `lif show 2` to check that the task is still in `doing`. Its log contains
only the move from `todo`.

## Allow one more move

Open `.lif/config.yaml` in the [primary checkout](storage.md). Under
`lifecycle.moves`, add `done` to the list for `doing`. Leave the other
entries in place. The edited section should look like this.

```yaml
  moves:
    todo: [doing, dropped]
    doing: [review, todo, dropped, done]
    review: [done, doing]
```

Save the file and retry the same move.

```sh
lif move 2 done
lif show 2
```

lif prints `Moved app-2 from doing to done`. The log now shows the direct
move. The first task still has its original review entry. The change applies
to every worktree of this clone. Remove `done` from the `doing` list to
restore the original rule.

## Define your own states

- `initial` names the state for new tasks.
- Each entry in `states` has a `kind` and a sentence of explanation in `means`.
  A state name starts with a lowercase letter and can contain lowercase
  letters, digits, underscores, and hyphens, up to 32 characters.
- The four kinds are `open`, `active`, `done`, and `dropped`. For example,
  `doing` and `review` both have kind `active`, so `lif list --kind active`
  finds tasks in either state.
- Each key in `moves` names the current state. List each allowed destination
  once. Omit a state from `moves` if tasks cannot leave it.

If you remove a state, update any references in `initial` and `moves` too.
A task still in the old state stays readable. You can move it to any state
the config now defines. If the config itself is invalid, lif reports the
problem and stops. Correct the file and run the command again.

Next, [group tasks under levels](groups.md).
