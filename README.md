# lif

A lightweight local task management tool built for agents.

## Start a board

```sh
lif init                # asks for the ID prefix at a terminal
lif init --prefix app   # or names it
```

`lif init` creates `.lif/config.yaml`, which defines the ID prefix, the lifecycle, group levels, and
known tags.
The ID prefix is 1 to 10 characters, lowercase letters and digits, starting with a letter. Without
`--prefix`, lif asks at a terminal and offers a prefix derived from the folder name. With
`--no-input` or no terminal, it takes that default.

In a git repository the board lives in `.lif/` in the primary checkout, and every worktree of the
clone uses it. `lif init` writes a `.gitignore` inside `.lif/` that ignores everything there, so the
board stays out of version control without changing a tracked file. Outside git, lif uses the
nearest `.lif/` at or above the working directory.

A bare repository has no primary checkout, so lif refuses to run there. It also refuses in a linked
worktree of a repository made with `--separate-git-dir`, because git cannot name its primary checkout.
That refusal does not cover a separate git directory named `.git`.

## Develop

lif needs the Bun version named under `engines` in `package.json`, and Node.js on `PATH`, because Vite+ and `loom build` run on Node: 22.23.2 or later in 22.x, 24.11 or later in 24.x, or 26 and later.

```sh
bun install --frozen-lockfile   # install, and set up the pre-commit hook
bun run check                   # lint, format check, and type check
bun test
bun run build                   # bundle to dist/
```

Installing runs `vp config`, which points this clone's `core.hooksPath` at `.vite-hooks/_`. In a checkout or worktree where `bun install` has run, the hook checks staged files on each commit.
