import { describe, expect, test } from 'bun:test';
import { chmod, cp, mkdir, rename, symlink, writeFile } from 'node:fs/promises';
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

  test('says so too when lif cannot look at that database', async () => {
    const { inner, root } = await boardBelowRepository();
    await runLif(root, ['init', '--prefix', 'top']);
    await rename(join(root, '.lif', 'config.yaml'), join(root, 'config-aside.yaml'));
    const database = join(root, '.lif', 'lif.db');
    await writeFile(database, '');
    const closed = await linkIntoClosedFolder(database);

    const mock = await runLif(inner, ['list']);
    await chmod(closed, 0o700);

    expect(mock.stderr.text).toContain(`a database at ${database}, which can hold tasks`);
    expect(mock.stderr.text).toContain(`run \`lif init\` in ${root}`);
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

/** Moves the database into a folder that lif cannot enter, and links to it. Answers the folder. */
const linkIntoClosedFolder = async (database: string): Promise<string> => {
  const closed = join(await temporaryDirectory(), 'closed');
  await mkdir(closed);
  await rename(database, join(closed, 'lif.db'));
  await symlink(join(closed, 'lif.db'), database);
  await chmod(closed, 0o000);
  return closed;
};

/** A database with a task in the primary checkout, whose config is beside the git directory. */
const withDatabase = async () => {
  const { gitDirectory, primary } = await separateGitDirectory();
  const outside = await temporaryDirectory();
  await runLif(outside, ['init', '--prefix', 'app']);
  await runLif(outside, ['add', 'In the checkout']);
  await rename(join(outside, '.lif'), join(primary, '.lif'));
  const other = join(dirname(gitDirectory), '.lif');
  await mkdir(other);
  await rename(join(primary, '.lif', 'config.yaml'), join(other, 'config.yaml'));
  await runGit(primary, 'config', 'core.worktree', primary);
  return { other, primary };
};

describe('a board beside the git directory, with a database in the primary checkout', () => {
  test.each([['list'], ['init'], ['doctor']])(
    'stops lif %s, says that the folder can hold tasks, and changes nothing',
    async (command) => {
      const { other, primary } = await withDatabase();
      const before = await snapshot(dirname(primary));

      const mock = await runLif(primary, [command]);

      const database = join(primary, '.lif', 'lif.db');

      expect(mock.exitCode).toBe(1);
      expect(mock.stderr.text).toContain(`a database at ${database}, which can hold tasks`);
      expect(mock.stderr.text).toContain(
        `To use the board at ${other} instead, first move ${join(primary, '.lif')} out of the way, which sets those tasks aside.`,
      );
      expect(await snapshot(dirname(primary))).toEqual(before);
    },
  );

  test('keeps its tasks when the first command that lif gives is run', async () => {
    const { primary } = await withDatabase();

    const stopped = await runLif(primary, ['list']);
    await runPrinted(primary, stopped.stderr.text, 'mv');

    expect(await titles(primary)).toEqual(['In the checkout']);
  });

  test('names the database of the other board too, which that command sets aside', async () => {
    const { other, primary } = await withDatabase();
    const outside = await temporaryDirectory();
    await runLif(outside, ['init', '--prefix', 'two']);
    await runLif(outside, ['add', 'In the other folder']);
    await rename(join(outside, '.lif', 'lif.db'), join(other, 'lif.db'));

    const mock = await runLif(primary, ['list']);

    expect(mock.stderr.text).toContain(
      `The board at ${other} has a database of its own, which can hold other tasks, and this sets those aside.`,
    );
  });

  test.each([
    ['', (path: string) => path],
    [
      ' beside the missing target of its link',
      async (path: string) => {
        const target = join(await temporaryDirectory(), 'board.db');
        await symlink(target, path);
        return target;
      },
    ],
  ])('names a log without its database in the other board%s', async (_, placeOf) => {
    const { other, primary } = await withDatabase();
    const place = await placeOf(join(other, 'lif.db'));
    await writeFile(`${place}-wal`, 'recent tasks');

    const mock = await runLif(primary, ['list']);

    expect(mock.stderr.text).toContain(
      `The board at ${other} has a database log at ${place}-wal without its database, which can hold recent tasks, and this leaves it behind.`,
    );
  });

  test('is named when lif cannot look at it', async () => {
    const { primary } = await withDatabase();
    const database = join(primary, '.lif', 'lif.db');
    const closed = await linkIntoClosedFolder(database);

    const mock = await runLif(primary, ['list']);
    await chmod(closed, 0o700);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`a database at ${database}, which can hold tasks`);
  });

  test('is only told to go first when the folder has no database', async () => {
    const { cwd, primary } = await besideGit();

    const mock = await runLif(cwd, ['list']);

    expect(mock.stderr.text).toContain(`First move ${join(primary, '.lif')} out of the way. Then`);
    expect(mock.stderr.text).not.toContain('which can hold tasks');
  });
});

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
