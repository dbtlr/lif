import { describe, expect, test } from 'bun:test';
import { cp, mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  boardBelowRepository,
  boardWithWorktree,
  runGit,
  runLif,
  runPrinted,
  separateGitDirectory,
  snapshot,
  temporaryDirectory,
} from './testing';

const titles = async (cwd: string): Promise<string[]> => {
  const mock = await runLif(cwd, ['list', '--format', 'json']);
  return JSON.parse(mock.stdout.text).map((task: { title: string }) => task.title);
};

describe('a board below the top folder of a repository that has none', () => {
  test.each([{ argv: ['list'] }, { argv: ['add', 'New'] }, { argv: ['init', '--prefix', 'app'] }])(
    'stops lif $argv, changes nothing, and gives the command that moves the board',
    async ({ argv }) => {
      const { inner, root } = await boardBelowRepository();
      const deep = join(inner, 'a', 'b');
      await mkdir(deep, { recursive: true });
      const before = await snapshot(root);

      const mock = await runLif(deep, [...argv]);

      expect(mock.exitCode).toBe(1);
      expect(mock.stderr.text).toContain(`mv ${join(inner, '.lif')} ${join(root, '.lif')}`);
      expect(await snapshot(root)).toEqual(before);
    },
  );

  test('keeps its tasks when that command is run', async () => {
    const { inner, root } = await boardBelowRepository();

    await rename(join(inner, '.lif'), join(root, '.lif'));

    expect(await titles(inner)).toEqual(['Made outside git']);
  });

  test('says that the repository has a database of its own, and what brings it back', async () => {
    const { inner, root } = await boardBelowRepository();
    await mkdir(join(root, '.lif'));
    await mkdir(join(root, '.git', 'lif'));
    await Bun.write(join(root, '.git', 'lif', 'lif.db'), '');

    const mock = await runLif(inner, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(
      `a database at ${join(root, '.git', 'lif', 'lif.db')}, which can hold tasks`,
    );
    expect(mock.stderr.text).toContain(`run \`lif init\` in ${root}`);
    expect(mock.stderr.text).toContain(
      `move ${join(root, '.lif')} and ${join(root, '.git', 'lif')} out of the way`,
    );
  });

  test('says so too when that database is still in the board directory', async () => {
    const { inner, root } = await boardBelowRepository();
    await runLif(root, ['init', '--prefix', 'top']);
    await rename(join(root, '.lif', 'config.yaml'), join(root, 'config-aside.yaml'));
    await writeFile(join(root, '.lif', 'lif.db'), '');

    const mock = await runLif(inner, ['list']);

    expect(mock.stderr.text).toContain(
      `a database at ${join(root, '.lif', 'lif.db')}, which can hold tasks`,
    );
    expect(mock.stderr.text).toContain(`move ${join(root, '.lif')} out of the way`);
    expect(mock.stderr.text).not.toContain('start another board');
  });

  test('does not stop lif init in the top folder, which starts another board', async () => {
    const { root } = await boardBelowRepository();

    const mock = await runLif(root, ['init', '--prefix', 'top']);

    expect(mock.exitCode).toBe(0);
  });
});

describe('a board below the top folder of a repository that has its own', () => {
  test.each([{ argv: ['list'] }, { argv: ['add', 'New'] }, { argv: ['init'] }])(
    'stops lif $argv, changes nothing, and names both boards',
    async ({ argv }) => {
      const { inner, root } = await boardBelowRepository();
      await runLif(root, ['init', '--prefix', 'top']);
      const before = await snapshot(root);

      const mock = await runLif(inner, [...argv]);

      expect(mock.exitCode).toBe(1);
      expect(mock.stderr.text).toContain(join(root, '.lif'));
      expect(mock.stderr.text).toContain(`mv ${join(inner, '.lif')} ${join(inner, '.lif-unused')}`);
      expect(await snapshot(root)).toEqual(before);
    },
  );

  test('gives the code hidden-board, as it does when the repository has no board', async () => {
    const { inner, root } = await boardBelowRepository();
    const codeIn = async () => {
      const mock = await runLif(inner, ['list', '--format', 'json']);
      return JSON.parse(mock.stderr.text).error.code;
    };

    expect(await codeIn()).toBe('hidden-board');

    await runLif(root, ['init', '--prefix', 'top']);

    expect(await codeIn()).toBe('hidden-board');
  });

  test('stops nothing outside the folder that holds it, or once it is set aside', async () => {
    const { inner, root } = await boardBelowRepository();
    await runLif(root, ['init', '--prefix', 'top']);
    await runLif(root, ['add', 'For the repository']);

    expect(await titles(root)).toEqual(['For the repository']);

    const stopped = await runLif(inner, ['list']);
    await runPrinted(inner, stopped.stderr.text, 'mv');

    expect(await titles(inner)).toEqual(['For the repository']);
    expect(await runGit(root, 'status', '--porcelain')).toBe('');
  });
});

test('a copy of the board in the top folder of a linked worktree is passed over', async () => {
  const { linked, primary } = await boardWithWorktree();
  await runLif(primary, ['add', 'Shared']);
  await cp(join(primary, '.lif'), join(linked, '.lif'), { recursive: true });

  const mock = await runLif(linked, ['list']);

  expect(mock.stdout.text).toContain('Shared');
  expect(mock.stderr.text).toBe('');
});

test('a board in a repository of its own is used from there', async () => {
  const { inner, root } = await boardBelowRepository();
  await runLif(root, ['init', '--prefix', 'top']);
  await runGit(inner, 'init', '-q');

  expect(await titles(inner)).toEqual(['Made outside git']);
});

test('a board outside the checkout that core.worktree names is not looked for', async () => {
  const outer = await temporaryDirectory();
  await runLif(outer, ['init', '--prefix', 'out']);
  const repository = join(outer, 'repository');
  const checkout = await temporaryDirectory();
  await runGit(outer, 'init', '-q', repository);
  await runGit(repository, 'config', 'core.worktree', checkout);

  const mock = await runLif(repository, ['list']);

  expect(mock.stderr.text).toContain('No board here');
});

test('a board above a repository is not looked for', async () => {
  const outer = await temporaryDirectory();
  await runLif(outer, ['init', '--prefix', 'out']);
  const repository = join(outer, 'repository');
  await runGit(outer, 'init', '-q', repository);

  const mock = await runLif(repository, ['list']);

  expect(mock.stderr.text).toContain('No board here');
});

/** Below the top folder of a repository without a board. */
const below = async () => {
  const { inner, root } = await boardBelowRepository();
  await mkdir(join(root, '.lif'));
  return { cwd: inner, primary: root };
};
/** Below the top folder of a repository that has its own config. */
const belowConfigured = async () => {
  const { inner, root } = await boardBelowRepository();
  await runLif(root, ['init', '--prefix', 'top']);
  return { cwd: inner, primary: root };
};
/** Beside a separate git directory, where a linked worktree once made it. */
const besideGit = async () => {
  const { gitDirectory, primary } = await separateGitDirectory();
  await runGit(primary, 'config', 'core.worktree', primary);
  await runLif(primary, ['init', '--prefix', 'app']);
  await mkdir(join(dirname(gitDirectory), '.lif'));
  await rename(
    join(primary, '.lif', 'config.yaml'),
    join(dirname(gitDirectory), '.lif', 'config.yaml'),
  );
  return { cwd: primary, primary };
};

describe('a log left alone in the primary checkout, with another board in the repository', () => {
  test.each([
    ['below it', 'list', below],
    ['below it', 'init', below],
    ['below it', 'doctor', below],
    ['below it, and its own config', 'list', belowConfigured],
    ['below it, and its own config', 'init', belowConfigured],
    ['below it, and its own config', 'doctor', belowConfigured],
    ['beside the git directory', 'list', besideGit],
    ['beside the git directory', 'init', besideGit],
    ['beside the git directory', 'doctor', besideGit],
  ])('%s, is the first thing that lif %s names', async (_, command, layout) => {
    const { cwd, primary } = await layout();
    const database = join(primary, '.lif', 'lif.db');
    await writeFile(`${database}-wal`, 'recent tasks');
    const before = await snapshot(primary);

    const mock = await runLif(cwd, [command]);
    const said = mock.stdout.text + mock.stderr.text;

    expect(mock.exitCode).toBe(1);
    expect(said).toContain(`The database at ${database} is missing, but its log is still there`);
    // No advice sets the folder aside.
    expect(said).not.toContain('mv ');
    expect(said).not.toContain('out of the way');
    expect(await snapshot(primary)).toEqual(before);
  });
});
