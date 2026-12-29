# lif

A local task board that enforces project rules for coding agents.

## Rules that bind every change

Read these three documents before you plan, write, or review a change. Check the change against them in this order.

1. [Principles](docs/principles.md) decide between options. They rank above everything else in the repository.
2. [Architecture constraints](docs/architecture.md) are rules the code must keep. Breaking one is a defect.
3. [Glossary](docs/glossary.md) defines the terms. Use them in code, commands, and documents. Do not use a word that an entry lists under Avoid as a name for what that entry defines.

When a plan or a piece of code conflicts with one of these documents, the document governs. Raise the conflict instead of working around it.

## Building on Loom

lif is a [Loom](https://github.com/dbtlr/loomcli) application. Load the `loom-typescript` skill before you change a command, its output, its errors, its tests, or the build.

- This repository governs where it differs from the skill. The three documents above come first, and each command is a module directly in `src/`, not in `src/commands/`.
- A change that a user of lif can see adds a fragment in `.changes/`. The `loom-changelog` skill says how. [Cut a release](docs/contributing.md#cut-a-release) says how a version ships. Never push a `v*` tag without the owner's go-ahead, because the tag publishes the release.
- After you update a dependency or the Bun version, run `bun run notices` and commit what it changes.
- Loom writes both skills in `.agents/skills/`, and `.claude/skills/` links to them. Loom writes `install.sh` and `.changes/README.md` too. After you update `@loomcli/loom`, run `bun run refresh:loom` and commit what it changes. It refreshes only files that nobody edited, so leave both as they are and put lif's own rules here.

## Running lif while you develop it

lif finds the board through the primary checkout of the clone it runs in: the config in `.lif/` there, and the database under the clone's shared git directory. This clone is its primary checkout and every linked worktree of it, wherever that worktree is on disk. In any of them, or in a directory under one that is not a git repository of its own, a command that writes the board acts on the real primary checkout or the real shared git directory, not on a copy.

- Do not run `lif init` or any task command in the primary checkout, in a linked worktree, or in a directory under either. `list`, `show`, and `tags` count too: every task command creates the database when it is absent and upgrades it to the schema of the code it runs, and an older lif then refuses that database. This covers the built binary and `bun src/main.ts`.
- Build test repositories in the system temp directory. The helpers in `src/testing.ts` do this.
- Outside `bun test`, run lif only through `scripts/sandboxed.sh`, which lets it write only in the temp directories. `lif init` and `lif hooks` change the real settings of Claude Code and Codex, and setting `HOME` does not prevent it: when `HOME` is unset or relative, lif uses the account's real home. The script needs macOS and a shell that is not already in a sandbox. On another system, use a disposable container.
- In that sandbox, set `HOME` to an absolute path in the temp directory, and start Bun by its real path (`bun -e 'console.log(process.execPath)'`), because a version manager's `bun` can fail under another `HOME`.
- When unsure where a command will act, run `git rev-parse --show-toplevel` in that directory first. It must not name the primary checkout or a linked worktree of this clone.
