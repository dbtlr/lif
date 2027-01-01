# Storage and worktrees

In a standard Git clone, all worktrees share one board. You can create a task
in the primary checkout and read its log from a linked worktree. A separate
clone has its own board. If you used `--separate-git-dir`, see
[Separate Git directories](#separate-git-directories).

| What | Where |
| --- | --- |
| Config | `.lif/config.yaml` in the primary checkout |
| Task database | `lif/lif.db` under the shared Git directory, normally `.git/lif/lif.db` |

When it creates a board, `lif init` writes a `.lif/.gitignore` that holds
`*`, so Git ignores the whole directory. If a regular file is already there,
lif keeps it and checks its rules. When they would let Git see the board,
`lif init` stops before it creates the config. Add a last line that holds
only `*` to the file, then run `lif init` again. Outside Git, lif creates
the board and prints a warning instead. A symbolic link at that path is
replaced, and the file it points to stays unchanged. If lif cannot read what
is there, it stops and names the file. Once there is a config, `lif init`
does not check the ignore file.

An ignore file inside `.lif/` cannot hide everything. In a Git repository
where the checkout has no config yet, `lif init` also stops, and changes
nothing, in two more cases. Once there is a config, `lif doctor` reports a
link that Git can see.

- **`.lif` is a symbolic link that Git can see.** Add a line that holds only
  `/.lif` to `info/exclude` in the shared Git directory. A rule that ends with
  a slash, such as `.lif/`, covers folders and not a link. If a `.gitignore`
  of the project still shows the link, put a folder there in its place.
- **Git tracks the config or the ignore file, and it is missing from the
  checkout.** A new one would show up as a change. The message gives two
  commands: one brings back the file, and the other makes Git stop tracking it.
  The second stages the removal, which reaches others once you commit it.

On a file system without hard links, such as exFAT, a `lif init` that is
killed can leave part of a file. Delete that file from `.lif/`, then run
`lif init` again.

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

Run [`lif doctor`](../reference/commands.md#doctor) in the worktree where the
agent works. It says whether lif can write the database from there.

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
warning unless you already declined. `lif guide --hook` neither asks nor warns.

To relocate it later, run `lif init` from a shell that can write both
locations. With no interaction, `lif init` takes the default and relocates
the database.

## A board is below the repository's top folder

A repository has one board, in the primary checkout. A board you made outside
Git can end up below that, when you run `git init` in a parent folder or move
the project into a repository. lif does not use it there, because other
worktrees could not find it. In the folder that holds that board, and in the
folders below it, every task command and `lif init` stop and change nothing.
`lif guide --hook` prints the reason in place of the guide.

- **If the repository has no board,** the message gives the command that
  brings the `.lif/` folder to the primary checkout. The tasks come with it,
  and lif then treats the database as in
  [A folder becomes a Git repository](#a-folder-becomes-a-git-repository).
  Run no other lif command while you move it. If the message also names a
  database of the repository, only its config is missing. Run `lif init` in
  the top folder to use those tasks.
- **If the repository has its own board,** choose one, because lif cannot
  merge them. To use the repository's board, set the other aside with the `mv`
  command in the message. To use the other one, move its project folder out of
  the repository.

Elsewhere in the repository nothing stops. You can still start a new board
with `lif init` in the top folder of the primary checkout.

## A damaged database

If a command says that the database is damaged, lif cannot read some or all
of the board. First move `lif.db`, and every file beside it whose name starts
with `lif.db`, to another folder. Then put a copy of `lif.db` back, if you
have one. Without one, the next task command starts an empty database. The
config is a separate file and stays as it is.

**Do not put a copy beside the old files.** `lif.db-wal` is the log of the old
database, and SQLite would write it into the copy, which can damage it too.
Keep the files that you moved. The log can hold the only copy of recent tasks.

When the write-ahead log of the database, `lif.db-wal`, holds something, lif
first checks the two together. If `lif.db` is a link, that log is beside the
file that it leads to. If the two do not make a whole database, lif stops and
leaves both as they are.

A whole database without any tables is damaged too when its log holds
changes, because lif records nothing in a log before the tables are there.

An empty `lif.db`, a file of zero bytes or of one, is damaged too. It is not a
new board: on a file system with hard links, lif gives a new database its name
only when it is complete. Task commands and `lif doctor` say so and change
nothing, and `lif init` does not relocate such a database.

A relocation that was killed can leave a `lif.db` in `.lif/` that it had
already emptied. While the folder is in its Git repository, lif does not use
that file, so you can leave it there. In any other place, see
[An emptied database](#an-emptied-database).

## A damaged log

If a command says that the database log is damaged, SQLite cannot read every
change in `lif.db-wal`. It would leave those changes out without a word and
then write over them, so lif stops and leaves both files as they are.

- **If the message gives a command,** run it first. It copies the log to another
  name or folder, such as `lif.db-wal-unused`, puts a copy of `lif.db` in its
  place, and removes the damaged log. Then close every other program that has
  the board open, and run lif again. In the other order, a program that closes
  can empty the log before you have a copy, or write the damage into `lif.db`.
  The board can now lack recent tasks. Keep the copy of the log, which can be
  the only one that holds them.
- **If the message says that the database is not whole without the log,**
  follow [A damaged database](#a-damaged-database).

Do not put the log back after you have used the board. It can damage what you
recorded since.

lif does not notice all damage. It goes on without the changes that are
missing when:

- the log was cut short, or is damaged in certain places in its last change
- the last change is damaged, after a power cut, in a copy of the files that
  was made while the board was in use, or when another program had locked the
  board for itself
- a change is damaged, and another program or an older lif used the board before
  this lif looked, and wrote over the lost changes or emptied the log

In a rare case lif stops although nothing is lost: a command was killed just
before its change was counted, and the file that shows this, `lif.db-shm`, is
missing or was made again by another process. The advice is the same. The copy
of the log can hold recent tasks.

## A log without its database

`lif.db-wal` is the log of a database. It can hold the only copy of recent
tasks, so lif stops when `lif.db` is missing and its log is still there and
holds something. Task commands and `lif init` say so and change nothing, and
`lif doctor` lists it as a problem. This covers `.lif/` and the shared Git
directory. If you move or delete a `lif.db`, take the files beside it along.

- **If you moved the database and have not used lif since,** put it back beside
  its log.
- **If there is a database under the shared Git directory too,** the message
  names both. Move that database back only if it is the one that you moved
  from beside the log, and you have not used lif since. The message gives the
  command, or says what to move when a path has characters that a message
  cannot show. lif tries the two together on copies in the temporary folder,
  and leaves that step out when they do not make a working board, when the
  database holds a task or an entry of a task's log that the two together
  lack, when it has a log of its own that holds something, or when something
  else has the name. lif cannot see every later use, such as a changed title,
  and it does not compare the tasks of a database that is damaged by itself.
  If it cannot make the copies, it can still offer the step. A database that
  `lif init` put there is a copy, and the log does not belong to it.
- **Otherwise,** move the log elsewhere and keep it. Do not put it beside a
  database that was used since, because it can damage that one.

If you keep the database elsewhere and `lif.db` is a symbolic link to it, its
log is beside the file that the link leads to. When that file is missing and
the log holds something, lif stops in the same way and names both.

lif also stops when the database is there and a log beside the link itself
holds something, unless it is itself a link to the log of that database.
SQLite does not use that log, so its tasks would be missing
from the board. This happens when you move `lif.db` without its log and put a
link in its place.

- **If the link leads to the database that you moved from beside this log, you
  have not used lif since, and that database has no log of its own that holds
  something,** move the log beside it. Give the log the name of that database
  and keep its ending, such as `board.db-wal` for `board.db`, or
  `board.db-journal` for a log that ends with `-journal`. The message gives the
  command when lif has tried the two together on copies in the temporary
  folder, and they make a working board that keeps every task and every entry
  of a task's log. If the database is damaged by itself, lif checks only that
  the two make a working board. It cannot tell more than that, so be sure that
  the link leads to that database and that you have not used lif since.
- **Otherwise,** move the log elsewhere and keep it. Beside another database,
  or one that was used since, it can cost you the tasks in that database.

## An emptied database

A relocation copies the tasks to another database, then empties the old one
and marks it. When such a file is the one that lif would use, task commands
and `lif init` stop and change nothing, and `lif doctor` lists it as a
problem. An empty board there would hide that your tasks are somewhere else.

- **Outside Git,** the folder probably lost its `.git`, which holds the
  database with your tasks at `lif/lif.db`. If you moved the `.git`, put it
  back.
- **In a repository,** an earlier Git directory can hold your tasks. If you
  moved it, put it back.
- **Otherwise,** move `lif.db`, and every file beside it whose name starts with
  `lif.db`, to another folder. Then put the database that has your tasks, or a
  copy of it, where `lif.db` was. If it has a log, put that there too and keep
  its ending: `lif.db-wal` or `lif.db-journal`. The log can hold the only copy
  of recent tasks, and under the other ending it can damage the database.
  Without a database, lif starts an empty one.

When there is also a database in `.lif/` that holds something, or that lif
cannot read, the message names it and gives the command that sets the emptied
one aside.

## A board has two databases

A board can end up with one database in `.lif/` and another under the shared
Git directory. A linked worktree that Git told the wrong checkout can start
the second one. A relocation that was killed can leave the same tasks in both.

lif uses the database under the shared Git directory. When the one in `.lif/`
holds a task, a group, or a direction, every task command and `lif init` stop,
even if the one under the shared Git directory holds nothing. `lif guide --hook` prints the reason in place
of the guide, and `lif doctor` lists it as a problem. The message names both
files, and says how many tasks each holds or why lif cannot tell. It gives the
commands for keeping either one, unless you must first correct which folder is
the checkout. lif cannot merge the two, and it does not choose for you.

Close every other lif command, then run the commands that the message gives.
They move the other database out of the way with the files beside it, to
`lif-unused/` in the shared Git directory. Nothing is deleted, so you can go
back. If `lif-unused/` is there already, the message gives another name.

lif also stops when it cannot tell what the database in `.lif/` holds. The
file or its log can be damaged, and the file can be written by a newer lif or
closed to a sandboxed agent. When the database has a log, lif reads both through a copy in
the temporary folder, so it must be able to write there.

## Separate Git directories

If you used `--separate-git-dir`, Git does not record where the primary
checkout is, so a linked worktree cannot find the board there. Record it
once, in the top folder of the primary checkout. First ask Git whether
worktrees have their own config, which `git sparse-checkout` turns on.

```sh
git config --type=bool --get extensions.worktreeConfig
```

If the answer is `true`, run this command.

```sh
git config --worktree core.worktree "$(pwd)"
```

**Do not leave out `--worktree` in that case.** Git in every linked worktree
would act on the primary checkout, and could overwrite your work there.

If there is no answer, or it is `false`, run this one.

```sh
git config core.worktree "$(pwd)"
```

lif follows `core.worktree` from every worktree. Without it, what happens
depends on the name of the Git directory.

- If the directory is named `.git`, such as `storage/.git`, `lif init` in the
  primary checkout stops and gives you the command. A board that is already
  there keeps working in that checkout.
- With any other name, a command in a linked worktree stops and says that Git
  cannot name the primary checkout.

**Record the checkout before you run `lif init` in a linked worktree.** When
the directory is `storage/.git`, Git tells linked worktrees that `storage/`
is the primary checkout, and lif cannot tell that it is not. `lif init` there
creates a config in `storage/.lif/`, even if the primary checkout has a board.
If that happened, record the checkout. If it has no config, lif then stops
and gives the command that brings that one over. If the checkout's `.lif/`
holds a database, the message names it, because it can hold tasks. To keep
them, move only the config there, with the command that the message gives
first. If the checkout has its own config, lif uses it. You can then delete
`storage/.lif/`, unless it holds a `lif.db`. That file can hold tasks that
are nowhere else.

If a task command ran in the linked worktree too, there is also a database
under the shared Git directory. When the primary checkout then has one in its
`.lif/`, a command in it stops, because
[the board has two databases](#a-board-has-two-databases). The message starts
with the command that records the checkout, and says what to do about the
second config.

## Git does not find the repository from the checkout

`core.worktree` can name a folder that has no `.git` entry, such as a home
folder whose dotfiles are in a repository below it. Inside that folder Git
finds no repository, so lif treats it as a folder outside Git and keeps the
database in its `.lif/`. The rest of the clone cannot share a new database
with it, so what lif does there depends on what is already recorded.

- **No board:** `lif init` run from elsewhere in the clone stops and gives the
  command that adds the `.git` file. Task commands only say that there is no
  board, unless lif finds one that it does not use. Then they give the command
  too.
- **A board without a database:** every command run from elsewhere stops and
  gives that command.
- **A database in the checkout's `.lif/`:** commands run from elsewhere use it
  and print a warning. `lif init` does not relocate it.
- **A database under the shared Git directory:** commands run from elsewhere
  use it. lif run in the checkout does not see it, and starts another.

`lif guide --hook` is the exception. For a board without a database, it
prints the reason in place of the guide and exits 0. With one in `.lif/`, it
uses it without a warning.

A `.git` file makes that folder a checkout for every Git command run in it.

In the last case, tasks can be in both places. Once the checkout's `.lif/`
has a database that holds something, commands run from elsewhere stop, because
[the board has two databases](#a-board-has-two-databases). The message gives
the command that adds the `.git` file, and then the commands for keeping
either database. In the checkout itself nothing stops until the `.git` file is
there. To add the file yourself, run this command in the checkout, with the
path of the shared Git directory.

```sh
printf 'gitdir: %s\n' /path/to/project/.git > .git
```

A bare repository has no primary checkout. Use a non-bare clone to run lif.
