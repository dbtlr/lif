# Group tasks under levels

A board is flat until its project defines levels. Levels let you organize
tasks into larger pieces of work and see how far along each one is. Suppose
your project plans in initiatives, each made of phases.

## Define the levels

Continue in the temporary repository from [your first project](../getting-started.md).
Open `.lif/config.yaml` in the [primary checkout](storage.md) and replace
`groups: []` with this list, outermost level first.

```yaml
groups:
  - { level: initiative, means: "An outcome worth announcing." }
  - { level: phase, means: "A step toward it that can ship alone." }
```

Each entry has a `level` and a sentence of explanation in `means`. A level
name follows the same rule as a state name. An empty or missing list keeps
the board flat.

## Build a tree

```sh
lif group add "Account recovery" --level initiative
lif group add "Reset links" --level phase --in g1
lif add "Expire reset links after an hour" --group g2
lif tree
```

The first two commands print `Created app-g1` and `Created app-g2`. The tree
shows each group with the count of tasks beneath it, then the tasks that are
in no group.

A phase has to sit in an initiative. Try
`lif group add "Audit" --level phase` to see the refusal. It names the level
the parent must have, and nothing is written.

Put a task you already have in a group with `lif edit app-1 --group g2`.

## Say where a group is headed

The [order of tasks](../reference/commands.md#next-and-order) says what comes
first. It cannot say why, or what may give
way. A direction holds that.

```sh
lif direction g2 "Ship single-use links first. The email copy can slip."
lif tree
```

The tree shows the first line under the group, after `>`, and
`lif group show g2` prints the whole text. Without a group, `lif direction`
prints or sets the direction of the project, which the tree does not show.
See the [command reference](../reference/commands.md#direction).

## Finish a group

A group has no state of its own. It is finished when it holds at least one
task and every task beneath it has kind `done` or `dropped`. `lif tree`
leaves finished groups and finished tasks out, and `lif tree --all` shows
them. A new group with no tasks is not finished, so it stays in the tree,
and so does the group it sits in.

## Change the levels

If you edit the levels, groups stay where they are. `lif tree --all` flags
every group whose level is gone, or whose parent is no longer of the level
directly above. `lif tree` flags those it shows. Repair one with
`lif group edit`, using `--level`, `--in`, or both.
[`lif doctor`](../reference/commands.md#doctor) says how to repair each one.
The [command reference](../reference/commands.md#group) covers editing and
removing groups.
