# lif command reference

Run `lif --help` to list commands or `lif move --help` for one command’s
options. To follow a complete example, [start your first project](../getting-started.md).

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
board and warns. See [storage](../guides/storage.md) for the details.

Running `lif init` again preserves the config. It can also
[relocate a database](../guides/storage.md#a-folder-becomes-a-git-repository).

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

`show` prints the task, its group when it has one, and its log, with the
oldest entry first.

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

`next` lists what is ready: every task whose state has kind `open`, in the
order of the board, with the name of its group. When the project has a
[direction](#direction), its first line with text is printed above, after `>`.

```text
> Ship billing by the end of the month.

Ready
  app-7   Invoice email       Billing
  app-12  Fix typo in footer
Needs a move to a valid state
  app-6   Rename the logo     review is not in the config
```

A task whose state the config no longer defines is never ready. It is listed
under `Needs a move to a valid state`, and [`move`](#move-and-note) takes it
to any defined state. A section with no task is left out, and with neither
section `next` prints `No task is ready.`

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
the tasks in no group under `No group`. Progress counts the tasks beneath a
group by kind, nested groups included, and counts a task whose state the
config no longer defines as `not in the config`.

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
with another prefix is refused, so an ID from before you edited the prefix
cannot replace the project's text. Any other single argument is the
project's new text. To store a text that is written as a group ID, pipe it
in with `-`. With two arguments, the first is the group and the second its
new text.

Without a text, `direction` prints what is there, or says that there is none.
A new text replaces the whole of the old one and is kept exactly as written,
line breaks included. Use `-` to read it from a pipe. A text that is empty or
only whitespace is refused. `--clear` removes the direction and takes no text.

`lif tree` shows the first line of a group's direction under the group, and
`lif group show` prints the whole text. Removing a group removes its
direction.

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

## JSON and standard input

Add `--format json` to any task command. For example, `lif show 1 --format json`
includes the task’s `log`. Each entry has a timestamp (`at`), the states
(`from` and `to`), and a `note`. A note alone has null values for both states.
A move without a note has a null `note`.

A task's `group` holds the group's `id` and `name`, or is null. `group add`,
`group edit`, and `group show` return a group with its `progress`, `groups`,
and `tasks`. Its `fit` is `fits`, `unknown-level`, or `wrong-parent`, and
`parentLevel` names the level the config wants of its parent. Its `direction`
is the whole text, or null. `direction` returns the `group` ID, null for the
project, and the `direction`, or null. `next` returns the whole `direction`,
or null, and two lists of tasks in the form `list` uses: `ready` and
`needsMove`. `order` returns the task it placed. `tree` returns
`groups`, nested in the same form, and the `tasks` in no group.

Use `-` to read UTF-8 text from a pipe with `add --body`, `edit --body`,
`move --note`, or in place of the text for `note` and `direction`.

```sh
printf '%s\n' 'Test the same link in two tabs.' | lif edit 1 --body -
printf '%s\n' 'The second tab now fails.' | lif note 1 -
```
