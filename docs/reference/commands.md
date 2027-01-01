# lif command reference

Run `lif --help` to list commands or `lif move --help` for one command’s
options. `lif --version` prints which version you have. To follow a complete
example, [start your first project](../getting-started.md).

## init

```sh
lif init --prefix app
```

Creates the [board config](../guides/storage.md). An ID prefix starts with a
lowercase letter and contains 1 to 10 lowercase letters and digits. Without
`--prefix`, lif offers a prefix based on the folder name at a terminal.
With `--no-input` or no terminal, it uses that default.

If `.lif/.gitignore` is already a regular file, lif keeps it. When there is
no config yet and those rules would let Git see the board, `lif init` stops
in a Git repository and names the line to add. Outside Git, it creates the
board and warns. In a Git repository with no config yet, `lif init` also stops
when `.lif` is a symbolic link that Git can see, or when Git tracks the config
or the ignore file and it is missing. See [storage](../guides/storage.md) for the details.

With a [separate Git directory](../guides/storage.md#separate-git-directories),
`lif init` can stop before it creates anything and name the Git setting that
lets linked worktrees find the board.

If there is already a board
[below the repository's top folder](../guides/storage.md#a-board-is-below-the-repositorys-top-folder),
`lif init` run from inside that folder stops and says how to go on. Run from
the top folder, it creates a new board or finds the one that is there.

Running `lif init` again preserves the config. It can also
[relocate a database](../guides/storage.md#a-folder-becomes-a-git-repository).

When `lif init` creates a board, and Claude Code or Codex on this machine
lacks the [session-start hook](#hooks), lif also deals with the hook:

- At a terminal, it asks `Teach new agent sessions this project's rules?`
  The default is yes, which runs [`lif hooks install`](#hooks) and prints what
  it did. No changes no agent settings.
- With `--no-input` or no terminal, it changes no agent settings and prints:
  ``New agent sessions are not taught this project's rules yet. Run `lif hooks
  install` to teach them.``

lif says nothing about hooks when no agent is missing the hook, when it finds
no agent, on Windows, or when the board was already there. If lif cannot read
the hook's state or add the hook, it warns, keeps the board, and names
`lif hooks install`.

## hooks

```sh
lif hooks install
lif hooks status
lif hooks uninstall --agent codex
```

These commands manage one hook in your user-level settings for Claude Code
(`~/.claude/settings.json`) and Codex (`~/.codex/hooks.json`), or under
`CLAUDE_CONFIG_DIR` and `CODEX_HOME` when they are set. The hook runs
[`lif guide --hook`](#guide) when an agent session starts, is cleared, or is
compacted, so the agent begins with the project's rules. In a project without
a board it prints nothing. It does not run when a session is resumed or
forked: that session keeps the earlier guide, so after a config change, have
the agent run `lif guide`. The hook starts lif without the project's
`bunfig.toml`, `.env`, and `tsconfig.json`, so those files cannot make it run
the project's code.

Like every lif command, the hook never runs a `git` that belongs to the
project. lif runs the first `git` on your PATH that is outside it, and passes
over a relative or empty PATH entry and a symbolic link that leads into or
through the project. So lif does not use a `git` wrapper that you keep inside
a project. The project is the nearest folder at or above the working directory
that holds `.git`. In a linked worktree, it is the primary checkout too, unless
the Git directory is a separate folder. Without a `.git`, it is the folder that
holds the board, or else the working directory. Your home folder never counts
as a project. When no `git` is left, lif fails as it does without git
installed, and the hook prints nothing.

`install` adds the hook to every agent it finds, leaves your other hooks as
they are, and changes nothing the second time. `status` reports each agent's
hook as `current`, `missing`, `stale`, or `modified`. `uninstall` removes only
what `install` added. All three take `--agent claude` or `--agent codex`, and
`--format json`. They work on Linux and macOS.

Codex runs a new or changed hook only after you approve it once: start `codex`
and open `/hooks`. lif cannot tell whether you have.

Before you delete lif from your machine, run `lif hooks uninstall`. The hook
would otherwise keep looking for it.

## add and edit

```sh
lif add "Make reset links single-use" --body "Try the same link twice." --tag bug
lif edit app-1 --title "Reject reused reset links"
```

`add` creates a task in the initial state and prints its ID. Pass `--tag`
once per tag. Wherever a command takes a task ID, you can give the
number alone. The examples use the first task on a board with prefix `app`.

`edit` takes at least one of `--title`, `--body`, `--group`, and
`--no-group`. Use a single line for the title.

`add --group g3` and `edit --group g3` put the task in a [group](#group),
and `edit --no-group` takes it out. A task is in at most one group.

## show and list

```sh
lif show app-1
lif list --kind active --state todo
lif list --all --tag bug --tag area:cli
```

`show` prints the task, its group when it has one, its
[dependencies](#depend-and-undepend) with the unmet ones marked, and its log,
with the oldest entry first.

`list` prints tasks in order. By default, it omits tasks whose state has
kind `done` or `dropped`.

| Option | Which tasks appear |
| --- | --- |
| `--all` | Include finished tasks. Cannot be combined with `--state` or `--kind`. |
| `--state NAME` or `--kind KIND` | Match **any** named state or kind. Both options can repeat. |
| `--tag TAG` | Keep only tasks with **every** requested tag. Can repeat and works with the other filters. |

For example, the first filtered list includes both active tasks and tasks
in `todo`. The second includes finished tasks if they carry both tags.

## next and order

```sh
lif next
lif order app-7 --top
lif order app-7 --before app-12
```

`next` lists what is ready: every task whose state has kind `open` and whose
[dependencies](#depend-and-undepend) are all done, in the order of the
board, with the name of its group. When the project has a
[direction](#direction), its first line with text is printed above, after
`>`.

```text
> Ship billing by the end of the month.

Ready
  app-7   Invoice email       Billing
  app-12  Fix typo in footer
Waiting
  app-8   Refund button       waits on app-9
Needs a move to a valid state
  app-6   Rename the logo     review is not in the config
```

An open task with an unmet dependency is listed under `Waiting`, with the
tasks it waits on. A task whose state the config no longer defines is never
ready. It is listed under `Needs a move to a valid state`, and
[`move`](#move-and-note) takes it to any defined state. A section with no
task is left out, and with no section `next` prints `No task is ready.`

The board has one order for all its tasks. A new task goes to the end.
`order` puts one task elsewhere, and the others keep their order among
themselves. It takes exactly one of these options.

| Option | Where the task goes |
| --- | --- |
| `--top` | Before every other task. |
| `--bottom` | After every other task. |
| `--before TASK` | Just before that task. |
| `--after TASK` | Just after that task. |

Only `order` changes the order. A task keeps its place through every move, so
a reopened task is where it was. Finished tasks have a place too, and can be
ordered or named. A task cannot go beside itself. The log records nothing
about order.

## depend and undepend

```sh
lif depend app-5 app-9
lif undepend app-5 app-9
```

`depend` makes the first task wait on the second: here `app-5` waits on
`app-9`. A task can depend on any number of tasks, in any group. A task cannot
depend on itself, and a dependency that would close a cycle is refused with the
chain of tasks in it. `undepend` takes a dependency away. Adding one that is
there, or removing one that is not, changes nothing and succeeds. The log
records nothing about dependencies.

A dependency is met only when the other task's state has kind `done`. A dropped
task does not meet it, and neither does a task whose state the config no longer
defines.

lif checks dependencies when work starts: a [move](#move-and-note) into a
state of kind `active` from a state of kind `open`, `done`, or `dropped`.
While a dependency is unmet, that move is refused and nothing is written.
Moves between active states are not checked, and neither is a move from an
open state straight to a done one. So you can add a dependency to a task
already under way. A task in a state the config no longer defines can move
to any defined state without this check. [Try the
refusal](../guides/lifecycle.md#make-a-task-wait-on-another).

## group

```sh
lif group add "Launch" --level initiative
lif group add "Billing" --level phase --in g1
lif group show g1
lif group edit g2 --name "Payments"
lif group remove g2
```

These commands use the [levels the config defines](../guides/groups.md).
A group ID is written `app-g3`, or `g3`. A number alone is not a group ID,
and a group ID is never used again.

`add` needs `--level`. A group of the outermost level has no parent. A
group of any other level needs `--in` with a group of the level directly
above.

`show` prints the group, its progress, its [direction](#direction) when it
has one, and the groups and tasks directly in it, finished ones included.

`edit` takes at least one of `--name`, `--in`, and `--level`. With `--in` or
`--level`, the result must fit the config, and no group under this one may
stop fitting. An edit to the outermost level without `--in` clears the
parent.

`remove` refuses a group that holds tasks, finished ones included. With
`--force`, it puts those tasks in the parent group, or in no group, and
prints where each one is. A group that holds groups is refused even with
`--force`.

## tree

```sh
lif tree
lif tree --all
```

Prints each group with its progress, the groups and tasks in it, and then
the tasks in no group under `No group`. The line of an unfinished task with
an unmet [dependency](#depend-and-undepend) ends with what it waits on, such
as `(waits on app-9 dropped, app-12)`. A task in a state the config no
longer defines is marked `not in the config` there. `group show` marks its
tasks the same way. Progress counts the tasks beneath a group by kind,
nested groups included, and counts a task whose state the config no longer
defines as `not in the config`.

A group with a [direction](#direction) shows its first line with text under
the group line, after `>`.

Without `--all`, finished tasks and [finished groups](../glossary.md) are
left out. A finished group stays when it holds a group that is not finished,
such as one with no tasks yet. Groups under one parent are sorted by their
first unfinished task in the order of the board, so
[`lif order`](#next-and-order) changes their order too. Groups with no
unfinished task come last, in order of creation.

## direction

```sh
lif direction "Ship account recovery before anything else."
lif direction g2 "Refunds block the launch; email can slip."
lif direction g2
lif direction g2 --clear
```

A direction is a short text that says where the project, or one
[group](#group), is headed. Each has at most one.

With no group ID, the command works on the project's direction. A single
argument written as a group ID, such as `app-g2` or `g2`, names a group. One
with another prefix is refused, so a group ID from before you edited the
prefix cannot replace the project's text. A task ID, such as `app-1` or `1`, is
refused too, because a task has no direction. Any other single argument is
the project's new text. To store a text that is written as an ID, pipe it in
with `-`. With two arguments, the first is the group and the second its new
text.

Without a text, `direction` prints what is there, or says that there is none.
A new text replaces the whole of the old one and is kept exactly as written,
line breaks included. Use `-` to read it from a pipe. A text that is empty or
only whitespace is refused. `--clear` removes the direction and takes no text.

`lif tree` shows the first line of a group's direction under the group, and
`lif group show` prints the whole text. Removing a group removes its
direction.

## guide

```sh
lif guide
lif guide --hook
```

Prints the project's rules as Markdown for a coding agent, rendered from the
config and the database each time it runs: how to work with the board, the
[states and their moves](../guides/lifecycle.md), the rule about
dependencies, the group levels, the known tags, example commands, and the
project's [direction](#direction) in full. It lists no tasks and no group
directions. A section with nothing in it is left out.

`--hook` is for a session-start hook. It prints the same text, with these
differences:

- The output stays within 8,000 characters. lif shortens only the direction,
  and then says that `lif direction` prints all of it. Rules are never cut,
  and that line is never left out, so long rules can pass the limit.
- When there is a board that lif cannot use, such as one with a config that is
  not valid, a database that cannot be opened,
  [two databases](../guides/storage.md#a-board-has-two-databases),
  [a log without its database](../guides/storage.md#a-log-without-its-database),
  [an emptied database](../guides/storage.md#an-emptied-database), or a board
  [below the repository's top folder](../guides/storage.md#a-board-is-below-the-repositorys-top-folder),
  it prints what is wrong in place of the guide and exits 0.
- It prints nothing and exits 0 when there is no board, when git is missing,
  and when lif cannot name a primary checkout, as in a bare repository.
- It never asks a question, warns, or relocates a database. It uses a
  database that is left in `.lif/` where it is.

Without `--hook`, a fault fails the command as it fails any other.

## move and note

```sh
lif move 1 doing
lif note 1 "The second request still succeeds."
lif move 1 review --note "Tested reuse."
```

`move` checks the [lifecycle](../guides/lifecycle.md) and records the move
and optional note together. If the config disallows the move, the task
and log stay unchanged. If the config no longer defines the current state,
the task can move to any defined state.

`note` adds a log entry without changing the state. Notes must contain
more than whitespace.

## tag, untag, and tags

```sh
lif tag 1 bug area:cli
lif tags
lif untag 1 area:cli
```

`tag` and `untag` take one or more tags. A tag contains 1 to 64 characters.
Whitespace, commas, and control characters are excluded. Case matters,
so `Bug` and `bug` are different tags.

To explain known tags, replace the empty `tags: {}` in `.lif/config.yaml`
with a mapping like this one.

```yaml
tags:
  bug: { means: "Something that worked and no longer does." }
  p1: { means: "Do before anything unmarked." }
```

`lif tags` lists known tags and tags in use, the number of tasks carrying
each, and any configured explanation. You can still use tags the config
does not mention.

## doctor

```sh
lif doctor
```

Reports what disagrees with the config and what is wrong with the board's
setup, and says how to fix each thing. It changes nothing on the board or in
your agents' settings. SQLite can still tidy its own files, such as when it
moves what a killed command left in `lif.db-wal` into `lif.db`. The findings
are in two lists.
A list with nothing in it is left out, and with no finding `doctor` prints
`Nothing to fix.`

```text
Problems
  app-6 is in state review, which the config does not define. Run `lif move app-6 STATE` with a state it defines.
Advice
  Claude Code has no lif hook, so new sessions are not taught this project's rules. Run `lif hooks install`.
```

**Problems** stop work or let the board go wrong.

| Code | What is wrong |
| --- | --- |
| `config-fault` | The config has a fault. There is one finding for each, with its line. |
| `config-unreadable` | There is no config, or lif cannot read it. |
| `database-unusable` | The database cannot be opened or written from this worktree, is damaged, was written by a newer lif, has [a damaged log](../guides/storage.md#a-damaged-log), or is missing while [its log is still there](../guides/storage.md#a-log-without-its-database). A board with no database yet is not a problem, as long as lif can make one. |
| `two-databases` | There is a database [in `.lif/` and another](../guides/storage.md#a-board-has-two-databases) under the shared Git directory, and the one in `.lif/` holds a task, a group, or a direction, or lif cannot tell. The other findings are about the one under the shared Git directory. If a relocation emptied that one, the code is `database-emptied`. |
| `log-without-database` | There is a database under the shared Git directory, and [a log without its database](../guides/storage.md#a-log-without-its-database) in `.lif/`, or where a link there leads. Or `lif.db` is a link to a database, and beside the link itself there is a log that holds something and is not a link to the log of that database. `lif doctor` does not open the database then, so it reports nothing about the tasks. |
| `database-emptied` | The database that lif would use is one that [a relocation emptied](../guides/storage.md#an-emptied-database), so the tasks are in another one. `lif doctor` does not open it, so it reports nothing about the tasks. |
| `unknown-state` | A task is in a state the config does not define. |
| `group-misfit` | A group's level or parent does not fit the config. |
| `waits-on-dropped` | An unfinished task waits on a dropped task. |
| `visible-to-git` | Git's ignore rules do not cover the board's files, or a symbolic link at `.lif`. |
| `tracked-by-git` | Git already tracks files of the board. The fix keeps them on disk, and Git refuses it when it would drop a staged version that is nowhere else. |

**Advice** is worth acting on, and nothing is broken without it.

| Code | What it says |
| --- | --- |
| `hook-missing`, `hook-outdated`, `hook-modified` | An agent on this machine lacks the [session-start hook](#hooks), has an old one, or has one that was edited by hand. |
| `hook-unknown` | The hook's state cannot be read. |
| `database-left-behind` | The database is still [in `.lif/`](../guides/storage.md#a-folder-becomes-a-git-repository). This is reported even after you chose to leave it there. |
| `direction-shortened` | The hook's output shortens the [direction](#direction). This is not reported beside `rules-too-long`. |
| `rules-too-long` | The rules alone pass 8,000 characters. |
| `hook-approval` | Codex has the hook. It runs it only after you approve it once, which lif cannot check. |
| `leftover-ignore-file` | A killed `lif init` set an ignore file aside as `.lif/.gitignore.<uuid>`. |

A broken config or an unusable database does not stop the checks that need
neither. There are no hook findings on Windows.

| Exit code | Meaning |
| --- | --- |
| 0 | Nothing to report, or advice alone. |
| 1 | There is a problem. The lists are on stdout, and stderr says how many problems there are. |

With no board, or where lif would stop any command, such as for a board
[below the repository's top folder](../guides/storage.md#a-board-is-below-the-repositorys-top-folder),
`doctor` fails as other commands do, with exit code 1 and no list. Two
databases, [a log without its database](../guides/storage.md#a-log-without-its-database),
and [an emptied database](../guides/storage.md#an-emptied-database) are the exceptions: `doctor` lists them first, and another reason to stop
shows once they are settled. It also fails with no list when Git cannot read
the repository, such as when its index is damaged.

`--format json` prints `problems` and `advice`. Each finding has a `code`, a
`message` that says what is wrong, and a `fix`.

## self-update

```sh
lif self-update --check
lif self-update
lif self-update 1.4.0
```

Replaces lif with the newest release, or with the version you name, newer or
older. It checks the download against the release’s checksums first. `--check`
says what an update would do and changes nothing. `--channel next` also
considers releases published as `next`, and installs the newest of those and
the stable ones.

It replaces only a binary that `install.sh` put there and that has not changed
since. A copy you built from source is left alone, and lif says so. The
[session-start hook](#hooks) keeps working.

Going back to an older version can lock you out of a board. A newer lif may
upgrade the board's database when you use it, and an older lif refuses a
database it does not know.

This is the one command that uses the network. lif never looks for updates by
itself.

## JSON and standard input

Add `--format json` to any task command but [`guide`](#guide), which prints
only Markdown. For example,
`lif show 1 --format json` includes the task’s `dependencies` and `log`.
A dependency has the other task's `id`, `title`, `state`, and `kind`, and `unmet`, which is null
when it is met and otherwise `not-done`, `dropped`, or `unknown-state`.
`depend` and `undepend` return the task that waits, with its `dependencies`.
Each log entry has a timestamp (`at`), the states (`from` and `to`), and a
`note`. A note alone has null values for both states. A move without a note
has a null `note`.

A task's `group` holds the group's `id` and `name`, or is null. `group add`,
`group edit`, and `group show` return a group with its `progress`, `groups`,
and `tasks`. Its `fit` is `fits`, `unknown-level`, or `wrong-parent`, and
`parentLevel` names the level the config wants of its parent. Its
`direction` is the whole text, or null. `direction` returns the `group` ID,
null for the project, and the `direction`, or null. `next` returns the whole
`direction`, or null, and three lists of tasks in the form `list` uses:
`ready`, `waiting`, and `needsMove`. Each task in `waiting` also has
`waitsOn`, its unmet dependencies. `order` returns the task it placed.
`tree` returns `groups`, nested in the same form, and the `tasks` in no
group. Each task in a group or in `tree` also has `waitsOn`, which is empty
when it waits on nothing or is finished.

On a task command, `--fields id,state` beside `--format json` keeps only the
top-level fields you name.

When a command takes `--format json` and then fails, its error is one line of
JSON, the last line on standard error. Warnings can come before it. A mistake
in `--format` itself is reported as text.

Use `-` to read UTF-8 text from a pipe with `add --body`, `edit --body`,
`move --note`, or in place of the text for `note` and `direction`.

```sh
printf '%s\n' 'Test the same link in two tabs.' | lif edit 1 --body -
printf '%s\n' 'The second tab now fails.' | lif note 1 -
```
