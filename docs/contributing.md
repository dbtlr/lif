# Work on lif

**Keep board commands out of the lif clone.** Never run `lif init` or a
task command in this checkout, its linked worktrees, or their subdirectories.
This includes `list`, `show`, and `tags`, whether you use the build or
`bun src/main.ts`. They can change the real board or upgrade its database
so an older lif can no longer open it.

For manual checks, use an [independent temporary repository](getting-started.md#start-a-board),
and run lif through [`scripts/sandboxed.sh`](../scripts/sandboxed.sh) on macOS.
It lets lif write only in the temp directories, so `lif init` and `lif hooks`
cannot change your own Claude Code and Codex settings.
For tests, use the [test helpers](../src/testing.ts).

## Requirements

Use Git, the Bun version in [package.json](../package.json), and Node.js on
your PATH. Vite+ and `loom build` run on Node.js. Use 22.23.2 or later in
22.x, 24.11 or later in 24.x, or 26 and later.

## Checks

From the root of the lif checkout, run the same checks as [CI](../.github/workflows/ci.yml).

```sh
bun install --frozen-lockfile
bun run check
bun test
bun run build
```

Installing runs `vp config`, which sets the clone’s `core.hooksPath` to
`.vite-hooks/_`. The pre-commit hook checks staged files without fixing them.

`bun run check` checks formatting, lint, and types. Run `bun test` from the
root so Bun loads the cleanup hook in [bunfig.toml](../bunfig.toml).
The build writes the CLI and its supporting files to `dist/`.

`bun run compile` writes `dist/lif`, a binary that runs without Bun. The tests
compile it too, and run the commands in the [README](../README.md) against it.

## Before making a change

Read the [principles](principles.md), [architecture constraints](architecture.md),
and [glossary](glossary.md), in that order. Keep the [documentation](writing.md)
and command help consistent with the behavior you verify.
