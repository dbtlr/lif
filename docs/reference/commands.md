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
once per tag. Wherever a command takes an ID, you can give the number
alone. The examples use the first task on a board with prefix `app`.

`edit` takes `--title`, `--body`, or both. Use a single line for the title.

## show and list

```sh
lif show app-1
lif list --kind active --state todo
lif list --all --tag bug --tag area:cli
```

`show` prints the task and its log, with the oldest entry first.

`list` prints tasks in order. By default, it omits tasks whose state has
kind `done` or `dropped`.

| Option | Which tasks appear |
| --- | --- |
| `--all` | Include finished tasks. Cannot be combined with `--state` or `--kind`. |
| `--state NAME` or `--kind KIND` | Match **any** named state or kind. Both options can repeat. |
| `--tag TAG` | Keep only tasks with **every** requested tag. Can repeat and works with the other filters. |

For example, the first filtered list includes both active tasks and tasks
in `todo`. The second includes finished tasks if they carry both tags.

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

Use `-` to read UTF-8 text from a pipe with `add --body`, `edit --body`,
`move --note`, or in place of the text for `note`.

```sh
printf '%s\n' 'Test the same link in two tabs.' | lif edit 1 --body -
printf '%s\n' 'The second tab now fails.' | lif note 1 -
```
