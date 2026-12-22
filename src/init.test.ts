import { describe, expect, test } from 'bun:test';
import { lstat, mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { lif } from './application';
import {
  boardLeftBehind,
  mockIn,
  onTerminal,
  repositoryWithWorktree,
  runGit,
  runLif,
  snapshot,
  temporaryDirectory,
} from './testing';

const DEFAULT_CONFIG = `# lif board config. Edit the lifecycle, group levels, and known tags for this project.
prefix: demo

lifecycle:
  initial: todo
  states:
    todo: { kind: open, means: "Defined and not started." }
    doing: { kind: active, means: "Someone is working on it now." }
    review: { kind: active, means: "Finished and waiting for a check." }
    done: { kind: done, means: "Accepted." }
    dropped: { kind: dropped, means: "Will not be done." }
  moves:
    todo: [doing, dropped]
    doing: [review, todo, dropped]
    review: [done, doing]

# Group levels, outermost first. Leave empty for a flat board.
groups: []

# Known tags. Any other tag is still accepted.
tags: {}
`;

const init = async (cwd: string, ...args: string[]) => {
  const mock = mockIn(cwd, { argv: ['init', ...args] });
  await lif.run({ process: mock });
  return mock;
};

const configIn = (root: string): Promise<string> =>
  readFile(join(root, '.lif', 'config.yaml'), 'utf8');

describe('lif init in a repository', () => {
  test.each(['primary', 'linked'] as const)(
    'run in the %s checkout creates the board in the primary checkout only',
    async (where) => {
      const checkouts = await repositoryWithWorktree();

      const mock = await init(checkouts[where], '--prefix', 'demo');

      expect(mock.exitCode).toBe(0);
      expect(mock.stdout.text).toContain(join(checkouts.primary, '.lif', 'config.yaml'));
      expect(await configIn(checkouts.primary)).toBe(DEFAULT_CONFIG);
      expect(await readdir(checkouts.linked)).not.toContain('.lif');
    },
  );

  test('keeps the board out of git in every worktree', async () => {
    const { linked, primary } = await repositoryWithWorktree();

    await init(linked);

    expect(await runGit(primary, 'status', '--porcelain')).toBe('');
    expect(await runGit(linked, 'status', '--porcelain')).toBe('');
  });

  // Each of these re-includes something that an ignore rule outside `.lif/` cannot hide.
  test.each(['*\n!*/\n!*.md\n!*.yaml\n!.gitignore\n', '/*\n!.*\n', '*\n!*/\n!*.*\n'])(
    'keeps the board out of git under the allowlist %j',
    async (allowlist) => {
      const { primary } = await repositoryWithWorktree();
      await writeFile(join(primary, '.gitignore'), allowlist);
      await runGit(primary, 'add', '--force', '.gitignore');
      await runGit(primary, 'commit', '-q', '-m', 'allowlist');

      await init(primary);

      expect(await runGit(primary, 'status', '--porcelain', '--untracked-files=all')).toBe('');
    },
  );
});

describe('lif init outside git', () => {
  test('creates the board in the working directory', async () => {
    const root = await temporaryDirectory();

    const mock = await init(root, '--prefix', 'demo');

    expect(mock.exitCode).toBe(0);
    expect(await configIn(root)).toBe(DEFAULT_CONFIG);
  });

  test('keeps a board made before git init out of git', async () => {
    const root = await temporaryDirectory();

    await init(root);
    await runGit(root, 'init', '-q');

    expect(await runGit(root, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });
});

describe('lif init after one that failed partway', () => {
  test('completes a board directory that has no config, leaving no temporary file', async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, '.lif'));

    const mock = await init(root, '--prefix', 'demo');

    expect(mock.exitCode).toBe(0);
    expect(await configIn(root)).toBe(DEFAULT_CONFIG);
    expect(await readFile(join(root, '.lif', '.gitignore'), 'utf8')).toBe('*\n');
    expect((await readdir(join(root, '.lif'))).toSorted()).toEqual(['.gitignore', 'config.yaml']);
  });
});

describe('lif init where .lif/.gitignore is a symbolic link', () => {
  test('replaces the link and leaves the file it names untouched', async () => {
    const directory = await temporaryDirectory();
    const named = join(directory, 'named-by-the-link');
    await writeFile(named, 'kept\n');
    await mkdir(join(directory, '.lif'));
    await symlink(named, join(directory, '.lif', '.gitignore'));

    const mock = await init(directory, '--prefix', 'demo');
    const ignore = await lstat(join(directory, '.lif', '.gitignore'));

    expect(mock.exitCode).toBe(0);
    expect(await readFile(named, 'utf8')).toBe('kept\n');
    expect(ignore.isSymbolicLink()).toBe(false);
    expect(await readFile(join(directory, '.lif', '.gitignore'), 'utf8')).toBe('*\n');
    expect((await readdir(join(directory, '.lif'))).toSorted()).toEqual([
      '.gitignore',
      'config.yaml',
    ]);
  });
});

describe('a second lif init', () => {
  test('changes no file, says where the board is, and exits 0', async () => {
    const { linked, primary, root } = await repositoryWithWorktree();
    await init(primary, '--prefix', 'demo');
    const before = await snapshot(root);

    const mock = await init(linked, '--prefix', 'other');

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toBe(
      `A board already exists at ${join(primary, '.lif')}. Nothing changed.\n`,
    );
    expect(await snapshot(root)).toEqual(before);
  });
});

describe('lif init where the database is left behind', () => {
  test('relocates it off a terminal, for every checkout of the clone', async () => {
    const { from, marker, root, to } = await boardLeftBehind();
    await writeFile(marker, '');

    const mock = await init(root);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toBe(`Relocated the board's database to ${to}\n`);
    await expect(lstat(from)).rejects.toThrow();
    await expect(lstat(marker)).rejects.toThrow();

    await runGit(root, 'commit', '-q', '--allow-empty', '-m', 'init');
    const linked = join(await temporaryDirectory(), 'linked');
    await runGit(root, 'worktree', 'add', '-q', linked);
    const listings = await Promise.all([root, linked].map((cwd) => runLif(cwd, ['list'])));

    for (const listed of listings) {
      expect(listed.stdout.text).toContain('Made outside git');
      expect(listed.stderr.text).toBe('');
    }
  });

  test('asks at a terminal, even after a no, and relocates on yes', async () => {
    const { marker, root, to } = await boardLeftBehind();
    await writeFile(marker, '');

    const mock = await runLif(root, ['init'], onTerminal('\r'));

    expect(mock.stderr.text).toContain('Relocate the database now?');
    expect(mock.stdout.text).toContain(`Relocated the board's database to ${to}`);
    expect((await lstat(to)).isFile()).toBe(true);
    await expect(lstat(marker)).rejects.toThrow();
  });

  test('leaves it on no, and says so', async () => {
    const { from, marker, root, to } = await boardLeftBehind();

    const mock = await runLif(root, ['init'], onTerminal('n\r'));

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toContain(`Left the board's database at ${from}`);
    expect((await lstat(marker)).isFile()).toBe(true);
    await expect(lstat(to)).rejects.toThrow();
  });
});

describe('two lif init runs at once', () => {
  test('both exit 0, and the config holds the prefix of the one that created it', async () => {
    const { linked, primary, root } = await repositoryWithWorktree();
    // Two linked worktrees ask git the same questions, so the two runs overlap.
    const other = join(root, 'other');
    await runGit(primary, 'worktree', 'add', '-q', other);

    const runs = await Promise.all([
      init(linked, '--prefix', 'first'),
      init(other, '--prefix', 'second'),
    ]);

    expect(runs.map((mock) => mock.exitCode)).toEqual([0, 0]);

    const created = runs.map((mock) => mock.stdout.text.startsWith('Created'));

    expect(created.filter(Boolean)).toHaveLength(1);
    expect(await configIn(primary)).toContain(`\nprefix: ${created[0] ? 'first' : 'second'}\n`);
    expect(runs[created.indexOf(false)]?.stdout.text).toContain('A board already exists');
  });
});

const named = async (name: string): Promise<string> => {
  const directory = join(await temporaryDirectory(), name);
  await mkdir(directory);
  return directory;
};

const ask = async (argv: string[], keys: (string | string[])[]) => {
  const directory = await named('Engine');
  const mock = mockIn(directory, { argv, terminal: { columns: 80, keys, rows: 24 } });
  await lif.run({ process: mock });
  return { directory, mock };
};

describe('the ID prefix', () => {
  test.each([
    ['My-App.v2', 'myappv2'],
    ['42 Widgets!', 'widgets'],
    ['A-Very-Long-Folder-Name', 'averylongf'],
    ['2026', 'task'],
    ['___', 'task'],
  ])('defaults, without a terminal, from the folder %j to %j', async (folder, prefix) => {
    const directory = await named(folder);

    await init(directory);

    expect(await configIn(directory)).toContain(`\nprefix: ${prefix}\n`);
  });

  test('defaults from the primary checkout when init runs in a linked worktree', async () => {
    const { linked, primary } = await repositoryWithWorktree('Engine');

    await init(linked);

    expect(await configIn(primary)).toContain('\nprefix: engine\n');
  });

  test.each(['true', 'false', 'null'])(
    'quotes %j, which YAML would not read as text',
    async (prefix) => {
      const root = await temporaryDirectory();

      await init(root, '--prefix', prefix);

      expect(Bun.YAML.parse(await configIn(root))).toMatchObject({ prefix });
    },
  );

  test.each(['', 'Demo', '1abc', 'a-b', 'abcdefghijk'])(
    'refuses --prefix %j with the rule, creating nothing',
    async (prefix) => {
      const root = await temporaryDirectory();

      const mock = await init(root, `--prefix=${prefix}`);

      expect(mock.exitCode).toBe(2);
      expect(mock.stderr.text).toContain(
        '1 to 10 characters, lowercase letters and digits, starting with a letter',
      );
      expect(await readdir(root)).not.toContain('.lif');
    },
  );

  test('asks at a terminal, and Enter takes the default', async () => {
    const { directory, mock } = await ask(['init'], ['\r']);

    expect(mock.stderr.text).toContain('ID prefix');
    expect(await configIn(directory)).toContain('\nprefix: engine\n');
  });

  test('asks at a terminal, and takes a typed prefix once it is valid', async () => {
    const { directory, mock } = await ask(['init'], [['No\r', '\u007f\u007fyes\r']]);

    expect(mock.stderr.text).toContain('starting with a letter');
    expect(await configIn(directory)).toContain('\nprefix: yes\n');
  });

  test('takes the default at a terminal with --no-input', async () => {
    const { directory, mock } = await ask(['init', '--no-input'], []);

    expect(mock.stderr.text).not.toContain('ID prefix');
    expect(await configIn(directory)).toContain('\nprefix: engine\n');
  });
});
