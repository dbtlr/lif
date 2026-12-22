# lif

A lightweight local task management tool built for agents.

## Develop

lif needs the Bun version named under `engines` in `package.json`, and Node.js on `PATH`, because Vite+ and `loom build` run on Node: 22.23.2 or later in 22.x, 24.11 or later in 24.x, or 26 and later.

```sh
bun install --frozen-lockfile   # install, and set up the pre-commit hook
bun run check                   # lint, format check, and type check
bun test
bun run build                   # bundle to dist/
```

Installing runs `vp config`, which points this clone's `core.hooksPath` at `.vite-hooks/_`. In a checkout or worktree where `bun install` has run, the hook checks staged files on each commit.
