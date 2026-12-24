# Storage and worktrees

In a standard Git clone, all worktrees share one board. You can create a task
in the primary checkout and read its log from a linked worktree. A separate
clone has its own board. If you used `--separate-git-dir`, see
[Separate Git directories](#separate-git-directories).

| What | Where |
| --- | --- |
| Config | `.lif/config.yaml` in the primary checkout |
| Task database | `lif/lif.db` under the shared Git directory, normally `.git/lif/lif.db` |

**Before running `lif init`, save any existing `.lif/.gitignore` outside
`.lif/`.** If `.lif/config.yaml` is missing, lif replaces `.lif/.gitignore`
with `*` to ignore everything in that directory. This discards local edits
even if Git tracks the file.

Task commands create the database on first use and can upgrade its schema,
even when you only ask to list tasks.

## Find the board from a worktree

Run these commands inside the project.

```sh
git worktree list
git rev-parse --path-format=absolute --git-common-dir
```

In a standard clone, the first checkout in the list holds the config.
The second command prints the shared Git directory. Look for the database
in the `lif/` directory under that path.

## An agent cannot write the database

Check which path the error names. A sandbox may let an agent write its own
worktree while restricting access to the rest of the clone.

- Create the board from a shell that can write the primary checkout.
- The agent needs to read the config and write the directory that holds the
  database. If the sandbox restricts writes to the worktree, grant access to
  the shared Git directory’s `lif/` subdirectory. Run a task command from a
  writable shell first if that subdirectory does not exist yet.
- If the error names `.lif/lif.db`, check whether the board predates Git.

## A folder becomes a Git repository

Outside Git, lif looks for the nearest `.lif/` at or above the current
directory. It keeps both `config.yaml` and `lif.db` there. Git must still
be on your PATH.

If you later run `git init` in that project folder, lif keeps using the
existing database until it relocates it. At a terminal, a task command asks
whether to move the database. Decline to keep it there and stop the prompts.
Without interaction, a task command keeps using the old path. It prints a
warning unless you already declined.

To relocate it later, run `lif init` from a shell that can write both
locations. With no interaction, `lif init` takes the default and relocates
the database.

## Separate Git directories

If you used `--separate-git-dir`, run lif from the primary checkout.
From a linked worktree, lif may fail to find that checkout or look for
the board in the wrong directory.

For example, if the checkout is `project/` and the Git directory is
`storage/.git`, Git can list `storage/` as the first worktree. lif then
looks for `storage/.lif/` and can report that there is no board. Do not
run `lif init` in that linked worktree. It can create a second config
for the same database, giving the same task two different IDs.

A bare repository has no primary checkout. Use a non-bare clone to run lif.
