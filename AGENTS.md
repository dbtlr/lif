# lif

A lightweight local task management tool built for agents.

## Rules that bind every change

Read these three documents before you plan, write, or review a change. Check the change against them in this order.

1. [Principles](docs/principles.md) decide between options. They rank above everything else in the repository.
2. [Architecture constraints](docs/architecture.md) are rules the code must keep. Breaking one is a defect.
3. [Glossary](docs/glossary.md) defines the terms. Use them in code, commands, and documents. Do not use a word that an entry lists under Avoid as a name for what that entry defines.

When a plan or a piece of code conflicts with one of these documents, the document governs. Raise the conflict instead of working around it.

## Running lif while you develop it

lif finds the board through the primary checkout of the clone it runs in: the config in `.lif/` there, and the database under the clone's shared git directory. This clone is its primary checkout and every linked worktree of it, wherever that worktree is on disk. In any of them, or in a directory under one that is not a git repository of its own, a command that writes the board acts on the real primary checkout or the real shared git directory, not on a copy.

- Do not run `lif init` or any task command in the primary checkout, in a linked worktree, or in a directory under either. `list`, `show`, and `tags` count too: every task command creates the database when it is absent and upgrades it to the schema of the code it runs, and an older lif then refuses that database. This covers the built binary and `bun src/main.ts`.
- Build test repositories in the system temp directory. The helpers in `src/testing.ts` do this.
- When unsure where a command will act, run `git rev-parse --show-toplevel` in that directory first. It must not name the primary checkout or a linked worktree of this clone.
