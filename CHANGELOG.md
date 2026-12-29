# Changelog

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
