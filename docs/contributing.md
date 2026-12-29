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
bun run loom changelog check
bun test
bun run build
```

`bun run check:all` runs these checks side by side after the install, which
takes less time. It gives each test file a process of its own and prints the
output of what failed. When you change a check in CI, change it in
[scripts/check-all.ts](../scripts/check-all.ts) too.

Installing runs `vp config`, which sets the clone’s `core.hooksPath` to
`.vite-hooks/_`. The pre-commit hook checks staged files without fixing them.

`bun run check` checks formatting, lint, and types. Run `bun test` from the
root so Bun loads the cleanup hook in [bunfig.toml](../bunfig.toml).
`bun run loom changelog check` checks the [change fragments](#before-making-a-change).
The build writes the CLI and its supporting files to `dist/`.

`bun run compile` writes `dist/lif`, a binary that runs without Bun. The tests
compile it too, and run the example in the [README](../README.md) against it.
To run that example against a binary you already have, set `LIF_TEST_BINARY` to
its absolute path.

[THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt) holds the licenses of the
code compiled into lif. A test fails when it is out of date. After you change a
dependency or the Bun version, run `bun run notices` and commit the result.

## Before making a change

Read the [principles](principles.md), [architecture constraints](architecture.md),
and [glossary](glossary.md), in that order. Keep the [documentation](writing.md)
and command help consistent with the behavior you verify.

When someone who uses lif can see your change, add a
[change fragment](../.changes/README.md). The changelog is cut from them.

## Cut a release

A pushed `v*` tag publishes a release that anyone can install, so push one only
with the owner’s go-ahead.

1. On a branch, run `bun run loom changelog write`. It sets the version in
   `package.json`, moves the fragments into [CHANGELOG.md](../CHANGELOG.md), and
   dates the section. Add `--date YYYY-MM-DD` to date it another day.
2. Open a pull request. It runs the [release workflow](../.github/workflows/release.yml),
   which builds and tests the binary of each platform and publishes nothing.
3. After the merge, tag the merged commit and push the tag. For 0.1.0:

   ```sh
   git tag v0.1.0 <commit>
   git push origin v0.1.0
   ```

The workflow stops when the tag is not the version in `package.json`. It tests
each binary on its own platform, attests all of them, and publishes the release
only when every platform passed. If a job fails before the release is public,
run the failed jobs again. If the code is at fault, or the release is already
public, fix it in a new version, and never move a tag.
