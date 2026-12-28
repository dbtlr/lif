import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

import { Application } from '@loomcli/core';

import { requireBoard, resolveBoard } from './board';
import { findGit } from './git-program';
import {
  GIT,
  mockIn,
  PATH,
  plantGit,
  programs,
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

/** A repository, and a folder outside it that a `PATH` entry or a link can name. */
const projectAndOutside = async () => {
  const root = await temporaryDirectory();
  const project = join(root, 'project');
  const outside = join(root, 'outside');
  await runGit(root, 'init', '-q', project);
  await mkdir(outside);
  return { outside, project };
};

/** Resolves in `cwd` with `entries` before this machine's `PATH`. */
const resolveWith = (cwd: string, ...entries: string[]) =>
  resolveIn(cwd, { PATH: [...entries, PATH].join(':') });

describe('the git that lif runs', () => {
  test('is never one in the project, from its top folder or below it', async () => {
    const { project } = await projectAndOutside();
    const bin = join(project, 'node_modules', '.bin');
    await plantGit(bin);
    await plantGit(project);

    expect(await resolveWith(project, bin, project)).toEqual(inRepository(project));
    expect(await resolveWith(await subdirectory(project), bin)).toEqual(inRepository(project));
  });

  test('is never one in the working directory when nothing holds .git', async () => {
    const root = await temporaryDirectory();
    const bin = join(root, 'bin');
    await plantGit(bin);

    expect(await resolveWith(root, bin)).toEqual(beside(root, false));
  });

  test('is never one of the worktree, from below its top folder', async () => {
    const { linked, primary } = await repositoryWithWorktree();
    const bin = join(linked, 'bin');
    await plantGit(bin);

    expect(await resolveWith(await subdirectory(linked), bin)).toEqual(inRepository(primary));
  });

  test('is never one of the primary checkout, from a linked worktree', async () => {
    const { linked, primary } = await repositoryWithWorktree();
    const bin = join(primary, 'node_modules', '.bin');
    await plantGit(bin);

    expect(await resolveWith(linked, bin)).toEqual(inRepository(primary));
    expect(await resolveWith(await subdirectory(linked), bin)).toEqual(inRepository(primary));
  });

  test('is never one of the folder that holds the board outside git, from below it', async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, '.lif'));
    const bin = join(root, 'node_modules', '.bin');
    await plantGit(bin);

    expect(await resolveWith(await subdirectory(root), bin)).toEqual(beside(root, true));
  });

  test('is never one of the project when the working directory is a link into it', async () => {
    const { outside, project } = await projectAndOutside();
    const bin = join(project, 'bin');
    await plantGit(bin);
    const cwd = join(outside, 'link');
    await symlink(await subdirectory(project), cwd);

    expect(await resolveWith(cwd, bin)).toEqual(inRepository(project));
  });

  test.each([
    ['is a repository', true],
    ['is no repository', false],
  ])('can be one that a person installed in a home folder that %s', async (_, isRepository) => {
    const home = await temporaryDirectory();
    if (isRepository) {
      await runGit(home, 'init', '-q');
    }
    const bin = join(home, '.nix-profile', 'bin');
    await mkdir(bin, { recursive: true });
    const installed = join(bin, 'git');
    await symlink(GIT, installed);
    const env = { HOME: home, PATH: bin };

    expect(await findGit({ cwd: home, env })).toBe(installed);
    expect(await findGit({ cwd: dirname(home), env })).toBe(installed);
    expect(await findGit({ cwd: await subdirectory(home), env })).toBe(installed);
  });

  test('is never one of a folder in a home folder that is a repository', async () => {
    const home = await temporaryDirectory();
    await runGit(home, 'init', '-q');
    const cwd = join(home, 'unpacked');
    const bin = join(cwd, 'node_modules', '.bin');
    await plantGit(bin);

    expect(await findGit({ cwd, env: { HOME: home, PATH: bin } })).toBeUndefined();
  });

  test('is one of the system when PATH is not set', async () => {
    const { project } = await projectAndOutside();

    expect(await findGit({ cwd: project, env: {} })).toBe('/usr/bin/git');
    expect(await findGit({ cwd: project, env: { PATH: '' } })).toBeUndefined();
  });

  test('is not found through a relative entry', async () => {
    const { outside, project } = await projectAndOutside();
    await plantGit(outside);

    expect(await resolveWith(project, relative(project, outside), '.')).toEqual(
      inRepository(project),
    );
  });

  test('is not found through an empty entry', async () => {
    const { project } = await projectAndOutside();
    await plantGit(project);

    expect(await resolveWith(project, '')).toEqual(inRepository(project));
  });

  test.each([
    [
      'a folder linked into the project',
      async (project: string, outside: string) => {
        await plantGit(join(project, 'bin'));
        const entry = join(outside, 'bin');
        await symlink(join(project, 'bin'), entry);
        return entry;
      },
    ],
    [
      'a git linked into the project',
      async (project: string, outside: string) => {
        const planted = await plantGit(join(project, 'bin'));
        await symlink(planted, join(outside, 'git'));
        return outside;
      },
    ],
    [
      'a git that the project can point elsewhere',
      async (project: string, outside: string) => {
        const elsewhere = await plantGit(join(dirname(outside), 'elsewhere'));
        await symlink(elsewhere, join(project, 'tool'));
        await symlink(join(project, 'tool'), join(outside, 'git'));
        return outside;
      },
    ],
    [
      'a folder of the project that leads outside it',
      async (project: string, outside: string) => {
        await plantGit(outside);
        const entry = join(project, 'bin');
        await symlink(outside, entry);
        return entry;
      },
    ],
  ])('is not taken from %s', async (_, make) => {
    const { outside, project } = await projectAndOutside();
    const entry = await make(project, outside);

    expect(await resolveWith(project, entry)).toEqual(inRepository(project));
  });

  test('is passed over when it cannot be run', async () => {
    const { outside, project } = await projectAndOutside();
    const plain = join(outside, 'plain');
    await mkdir(join(outside, 'folder', 'git'), { recursive: true });
    await chmod(await plantGit(plain), 0o644);

    expect(await resolveWith(project, join(outside, 'folder'), plain)).toEqual(
      inRepository(project),
    );
  });

  test('can be a link outside the project, and is run by the name of the link', async () => {
    const { outside, project } = await projectAndOutside();
    const link = join(outside, 'git');
    await symlink(GIT, link);
    const mock = mockIn(project, { env: { PATH: outside }, programs: { [link]: programs[GIT]! } });
    const probe = new Application('probe', { description: 'Runs the resolver.' }).action(
      async ({ host }) => {
        await resolveBoard(host);
      },
    );

    await probe.run({ process: mock });

    expect(mock.stderr.text).toBe('');
    expect(mock.exitCode).toBe(0);
  });

  test('leaves lif failing as without git when the project has the only one', async () => {
    const { project } = await projectAndOutside();
    await plantGit(project);

    expect(await resolveIn(project, { PATH: project })).toContain(
      'lif cannot run git. Install git outside this project, then run the command again.',
    );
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
