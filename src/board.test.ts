import { describe, expect, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { Application } from '@loomcli/core';

import { requireBoard, resolveBoard } from './board';
import {
  mockIn,
  repositoryWithWorktree,
  runGit,
  separateGitDirectory,
  temporaryDirectory,
} from './testing';

/** What the resolver answers in `cwd`, asked from an action as a command asks it. */
const resolveIn = async (cwd: string, env: Record<string, string> = {}) => {
  const probe = new Application('probe', { description: 'Runs the resolver.' }).action(
    async ({ host, out }) => {
      await out.print(JSON.stringify(await resolveBoard(host)));
    },
  );
  const mock = mockIn(cwd, { env });
  await probe.run({ process: mock });
  return mock.exitCode === 0 ? JSON.parse(mock.stdout.text) : mock.stderr.text;
};

/** What a repository whose primary checkout is `primary` resolves to before it has a board. */
const inRepository = (primary: string) => ({
  configured: false,
  database: join(primary, '.git', 'lif', 'lif.db'),
  databaseHome: join(primary, '.git', 'lif', 'lif.db'),
  directory: join(primary, '.lif'),
  exists: false,
});

/** Outside git, the board directory holds the database too. */
const beside = (root: string, exists: boolean) => ({
  configured: false,
  database: join(root, '.lif', 'lif.db'),
  databaseHome: join(root, '.lif', 'lif.db'),
  directory: join(root, '.lif'),
  exists,
});

const subdirectory = async (parent: string): Promise<string> => {
  const directory = join(parent, 'a', 'b');
  await mkdir(directory, { recursive: true });
  return directory;
};

describe('the resolver', () => {
  test('finds the same config and database from every worktree and subdirectory', async () => {
    const { linked, primary } = await repositoryWithWorktree();
    const places = [primary, await subdirectory(primary), linked, await subdirectory(linked)];
    const directory = join(primary, '.lif');
    const database = join(primary, '.git', 'lif', 'lif.db');

    const before = await Promise.all(places.map((place) => resolveIn(place)));

    expect(before).toEqual(
      places.map(() => ({
        configured: false,
        database,
        databaseHome: database,
        directory,
        exists: false,
      })),
    );

    await mkdir(directory);
    // A stray board in a linked worktree is not the clone's board.
    await mkdir(join(linked, '.lif'));
    const after = await Promise.all(places.map((place) => resolveIn(place)));

    expect(after).toEqual(
      places.map(() => ({
        configured: false,
        database,
        databaseHome: database,
        directory,
        exists: true,
      })),
    );
  });

  test('uses a database left in the board directory until one is where it belongs', async () => {
    const root = await temporaryDirectory();
    const directory = join(root, '.lif');
    await mkdir(directory);
    await writeFile(join(directory, 'lif.db'), '');
    await runGit(root, 'init', '-q');
    const left = join(directory, 'lif.db');
    const home = join(root, '.git', 'lif', 'lif.db');

    expect(await resolveIn(root)).toMatchObject({ database: left, databaseHome: home });

    await mkdir(join(root, '.git', 'lif'));
    await writeFile(home, '');

    expect(await resolveIn(root)).toMatchObject({ database: home, databaseHome: home });
  });

  test('ignores the git variables that a git hook sets', async () => {
    const { primary } = await repositoryWithWorktree();

    const answer = await resolveIn(await subdirectory(primary), { GIT_DIR: join(primary, '.git') });

    expect(answer).toEqual(inRepository(primary));
  });

  test('finds the primary checkout from inside the git directory', async () => {
    const { primary } = await repositoryWithWorktree();

    const answer = await resolveIn(join(primary, '.git'));

    expect(answer).toEqual(inRepository(primary));
  });

  test('keeps a submodule board in the submodule, from its worktrees too', async () => {
    const { primary, root } = await repositoryWithWorktree();
    const parent = join(root, 'parent');
    await runGit(root, 'init', '-q', parent);
    await runGit(
      parent,
      '-c',
      'protocol.file.allow=always',
      'submodule',
      'add',
      '-q',
      primary,
      'sub',
    );
    const submodule = join(parent, 'sub');
    const linked = join(root, 'sub-linked');
    await runGit(submodule, 'worktree', 'add', '-q', linked);
    const expected = {
      configured: false,
      database: join(parent, '.git', 'modules', 'sub', 'lif', 'lif.db'),
      databaseHome: join(parent, '.git', 'modules', 'sub', 'lif', 'lif.db'),
      directory: join(submodule, '.lif'),
      exists: false,
    };

    expect(await resolveIn(submodule)).toEqual(expected);
    expect(await resolveIn(linked)).toEqual(expected);
  });

  test('keeps one board when the path holds a line break', async () => {
    const { linked, primary } = await repositoryWithWorktree('line\nbreak');

    expect(await resolveIn(primary)).toEqual(inRepository(primary));
    expect(await resolveIn(linked)).toEqual(inRepository(primary));
  });

  test('follows core.worktree, from a linked worktree too', async () => {
    const { linked, primary, root } = await repositoryWithWorktree();
    const checkout = join(root, 'checkout');
    await mkdir(checkout);
    await runGit(primary, 'config', 'core.worktree', checkout);
    await writeFile(join(checkout, '.git'), `gitdir: ${join(primary, '.git')}\n`);
    const expected = { ...inRepository(primary), directory: join(checkout, '.lif') };

    expect(await resolveIn(primary)).toEqual(expected);
    expect(await resolveIn(checkout)).toEqual(expected);
    expect(await resolveIn(linked)).toEqual(expected);
  });

  test('finds one board with a separate git directory once core.worktree is set', async () => {
    const { gitDirectory, linked, primary } = await separateGitDirectory();
    await runGit(primary, 'config', 'core.worktree', primary);

    const answer = await resolveIn(primary);

    expect(answer).toMatchObject({
      database: join(gitDirectory, 'lif', 'lif.db'),
      directory: join(primary, '.lif'),
    });
    expect(await resolveIn(linked)).toEqual(answer);
  });

  test('refuses a linked worktree when git cannot name the primary checkout', async () => {
    const root = await temporaryDirectory();
    const primary = join(root, 'primary');
    const linked = join(root, 'linked');
    await runGit(root, 'init', '-q', `--separate-git-dir=${join(root, 'store')}`, primary);
    await runGit(primary, 'commit', '-q', '--allow-empty', '-m', 'init');
    await runGit(primary, 'worktree', 'add', '-q', linked);

    expect(await resolveIn(primary)).toEqual({
      configured: false,
      database: join(root, 'store', 'lif', 'lif.db'),
      databaseHome: join(root, 'store', 'lif', 'lif.db'),
      directory: join(primary, '.lif'),
      exists: false,
    });

    const refusal = await resolveIn(linked);

    expect(refusal).toContain('no primary checkout');
    expect(refusal).toContain('git config core.worktree');
  });

  test('refuses a bare repository, which has no primary checkout', async () => {
    const { primary, root } = await repositoryWithWorktree();
    const bare = join(root, 'bare.git');
    await runGit(root, 'clone', '-q', '--bare', primary, bare);
    const linked = join(root, 'bare-linked');
    await runGit(bare, 'worktree', 'add', '-q', linked);

    expect(await resolveIn(bare)).toContain('no primary checkout');
    expect(await resolveIn(bare)).not.toContain('core.worktree');
    expect(await resolveIn(linked)).toContain('no primary checkout');
  });

  test('escapes control characters in the path of a repository it refuses', async () => {
    const { primary, root } = await repositoryWithWorktree();
    const bare = join(root, 'bare-\u001b[31mred\u202exyz.git');
    await runGit(root, 'clone', '-q', '--bare', primary, bare);

    const refused = await resolveIn(bare);

    expect(refused).toContain('no primary checkout');
    expect(refused).not.toContain('\u001b');
    expect(refused).not.toContain('\u202e');
  });

  test('walks up to the nearest board outside git', async () => {
    const root = await temporaryDirectory();
    const inner = join(root, 'inner');
    const deep = await subdirectory(inner);

    expect(await resolveIn(deep)).toEqual(beside(deep, false));

    await mkdir(join(root, '.lif'));

    expect(await resolveIn(deep)).toEqual(beside(root, true));

    await mkdir(join(inner, '.lif'));

    expect(await resolveIn(deep)).toEqual(beside(inner, true));
  });
});

describe('a command that needs a board', () => {
  const needy = new Application('probe', { description: 'Runs the resolver.' }).action(
    async ({ host }) => {
      await requireBoard(host);
    },
  );

  test('fails with a message that names lif init when there is none', async () => {
    const mock = mockIn(await temporaryDirectory());

    await needy.run({ process: mock });

    expect(mock.stderr.text).toContain('`lif init`');
    expect(mock.exitCode).toBe(1);
  });

  test('carries on when there is one', async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, '.lif'));
    const mock = mockIn(root);

    await needy.run({ process: mock });

    expect(mock.stderr.text).toBe('');
    expect(mock.exitCode).toBe(0);
  });
});
