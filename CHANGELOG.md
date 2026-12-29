# Changelog

## v0.1.1 - 2026-12-29

### Fixes

- Stop `lif init` when Git tracks the board's config or ignore file and it is missing from the checkout. A new one would have shown up as a change. The message says how to bring the file back or stop tracking it.
- Report a symbolic link at `.lif` that Git can see, in `lif init` and `lif doctor`, with the rule that hides it.
- Clear `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_COMMON_DIR`, and `GIT_CONFIG` in the Git commands that lif prints, when any of them is set, so they act on the repository that lif names.

- Fix `lif init` on a file system without hard links, such as exFAT, where it stopped with only "Something went wrong."
- Name the file and the system's error code when `lif init` cannot write a file of the board.

- Refuse a group ID whose number is too large in `lif direction`, such as `g99999999999999999999999`. It replaced the project's direction with that text.

- Stop when `.lif/lif.db` is missing, its log still holds something, and there is no database under the shared Git directory. lif started a new, empty database there, and `lif doctor` found nothing to fix.
- Fix every task command and `lif doctor` failing after a relocation was killed and the database under the shared Git directory was then moved away. lif passes over the emptied `.lif/lif.db`, and `lif init` no longer relocates it.
- Report a database of one byte as damaged, and keep its log. lif took it for a new database, and the log was deleted.

## v0.1.0 - 2026-12-29

### Features

- Add a local task board for one project. `lif init` starts it, every Git worktree of a clone shares it, and it stays out of version control.
- Enforce the project's own lifecycle. The board's config names the states and the moves between them, and `lif move` refuses any other move and lists the ones that are allowed.
- Add `lif add`, `lif edit`, `lif note`, `lif show`, and `lif list` to record tasks and find them, with a log of every note and move.
- Add groups under levels that the project names, dependencies, tags, one manual order, and a direction for the project and each group. `lif next` lists what is ready.
- Add `lif guide`, which explains the project's rules to an agent, and `lif hooks`, which loads that guide when a Claude Code or Codex session starts.
- Add `lif doctor`, which lists the problems of a board and its setup, with a fix for each.
- Add `--format json` to the task commands, for scripts and agents.
- Add `install.sh` and `lif self-update`, which install one binary and check it against the release's checksums.
