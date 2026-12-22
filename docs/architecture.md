# Architecture constraints

Start with the [principles](principles.md). These constraints are the rules that keep lif working as intended where the code alone does not show the rule. Breaking one is a defect. The [glossary](glossary.md) defines the terms.

## The board

**One resolver finds the board.** Every command reaches the board through one resolver. From any worktree of a clone, the resolver finds the board in the primary checkout. Outside git, it finds the nearest `.lif/` at or above the working directory. Nothing else opens `.lif/`, the directory that holds the board, relative to the current directory.

A second lookup would give a worktree its own empty board, and two agents in one clone would stop seeing each other's work. `src/board.test.ts` proves that the resolver finds the primary checkout's board from its worktrees and subdirectories.

## The lifecycle

**Derived answers read a state's kind, never its name.** State names belong to the project and differ between projects. Code that asks what is ready, what is in flight, or how far along a group is reads the kind.

A comparison against a state name works for the default config and fails for every project that renames a state.

**A state changes only through the move path.** The move path checks the move against the config and writes the log entry in the same transaction as the new state. When the config no longer defines the task's current state, the move path accepts a move to any state the config defines.

A state written any other way skips the check and leaves no record of how the task got there.

## Derived facts

**Readiness and group progress are computed when read and never stored.** Both depend on other records and on the config.

A stored copy goes stale when a dependency changes state, a task moves between groups, or the config changes a state's kind.

## The session hook

**With no board, the hook path prints nothing and exits 0.** The hook runs at the start of every agent session on the machine, including sessions in projects that do not use lif.

Any output there enters an unrelated session, and a failure there interrupts it. This is how [principle 6](principles.md#6-teaching-follows-presence) holds for the hook.
