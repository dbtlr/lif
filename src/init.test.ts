import { describe, expect, test } from 'bun:test';
import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { lif } from './application';
import { removeLink } from './init';
import {
  boardLeftBehind,
  ignoreBoardLink,
  mockIn,
  onTerminal,
  pointingGitAt,
  repositoryWithWorktree,
  runGit,
  runLif,
  runPrinted,
  separateGitDirectory,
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

describe('lif init where the board directory cannot be written', () => {
  // Without permission to search it, the temporary file cannot even be looked for.
  test.each([
    ['written', 0o500],
    ['searched', 0o000],
  ])('names the file and the code when it cannot be %s', async (_, mode) => {
    const { primary } = await repositoryWithWorktree();
    const directory = join(primary, '.lif');
    await mkdir(directory);
    await chmod(directory, mode);

    const mock = await init(primary);
    await chmod(directory, 0o700);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toStartWith(
      `lif could not write ${join(directory, '.gitignore')} (EACCES).`,
    );
    expect(await readdir(directory)).toEqual([]);
  });

  test('names a link that it cannot replace', async () => {
    const { primary } = await repositoryWithWorktree();
    const directory = join(primary, '.lif');
    await mkdir(directory);
    await symlink('/loom-test/nowhere', join(directory, '.gitignore'));
    await chmod(directory, 0o500);

    const mock = await init(primary);
    await chmod(directory, 0o700);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toStartWith(
      `lif could not write ${join(directory, '.gitignore')} (EACCES).`,
    );
    expect(await readdir(directory)).toEqual(['.gitignore']);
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

/** A repository whose `.lif/.gitignore` holds `content` and has no config beside it. */
const repositoryWithIgnoreFile = async (content: string) => {
  const checkouts = await repositoryWithWorktree();
  const file = join(checkouts.primary, '.lif', '.gitignore');
  await mkdir(join(checkouts.primary, '.lif'));
  await writeFile(file, content);
  return { ...checkouts, file };
};

const commitIgnoreFile = async (primary: string): Promise<void> => {
  await runGit(primary, 'add', '--force', '.lif/.gitignore');
  await runGit(primary, 'commit', '-q', '-m', 'ignore file');
};

describe('lif init where .lif/.gitignore is a file', () => {
  test.each(['*\n', '# mine\n*', '*\n!.gitignore\n', 'config.yaml*\nlif.db*\nkeep-*\n'])(
    'keeps %j, which hides the board, and creates the board',
    async (content) => {
      const { file, linked, primary } = await repositoryWithIgnoreFile(content);

      const mock = await init(linked, '--prefix', 'demo');

      expect(mock.exitCode).toBe(0);
      expect(mock.stderr.text).toBe('');
      expect(await readFile(file, 'utf8')).toBe(content);
      expect(await configIn(primary)).toBe(DEFAULT_CONFIG);
      expect(await runGit(primary, 'status', '--porcelain', '--untracked-files=all')).not.toContain(
        'config.yaml',
      );
    },
  );

  test('keeps a tracked file, and git sees no change', async () => {
    const { primary } = await repositoryWithIgnoreFile('# shared\n*\n');
    await commitIgnoreFile(primary);

    const mock = await init(primary);

    expect(mock.exitCode).toBe(0);
    expect(await runGit(primary, 'status', '--porcelain', '--untracked-files=all')).toBe('');
  });

  test('keeps edits to a tracked file that are not committed', async () => {
    const { file, primary } = await repositoryWithIgnoreFile('*\n');
    await commitIgnoreFile(primary);
    await writeFile(file, '# local change\n*\n');

    const mock = await init(primary);

    expect(mock.exitCode).toBe(0);
    expect(await readFile(file, 'utf8')).toBe('# local change\n*\n');
  });

  test.each([
    '',
    'notes.md\n',
    'config.yaml\nlocal-change\n',
    '*\n!config.yaml\n',
    // Leaves out the temporary file that a killed init can leave behind.
    'config.yaml\nlif.db*\nkeep-*\n',
    // Hides some temporary names, but not one with a letter, which a random one has.
    '*\n!config.yaml.*[a-f]*\n',
  ])(
    'stops at %j, which does not hide the board, changing nothing and naming the fix',
    async (content) => {
      const { file, primary, root } = await repositoryWithIgnoreFile(content);
      const before = await snapshot(root);

      const refused = await init(primary);

      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.text).toContain(file);
      expect(refused.stderr.text).toContain('Add a last line that holds only *');
      expect(await snapshot(root)).toEqual(before);

      await writeFile(file, `${content}\n*\n`);
      const retried = await init(primary);

      expect(retried.exitCode).toBe(0);
    },
  );

  test.each(['a file without read permission', 'a directory', 'a named pipe'])(
    'stops at %s, naming it and the fix, and changes nothing',
    async (what) => {
      const { file, primary } = await repositoryWithIgnoreFile('*\n');
      if (what === 'a directory') {
        await rm(file);
        await mkdir(file);
      } else if (what === 'a named pipe') {
        await rm(file);
        await Bun.spawn(['mkfifo', file]).exited;
      } else {
        await chmod(file, 0o000);
      }

      const refused = await init(primary);

      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.text).toContain(`cannot read ${file}`);
      expect(refused.stderr.text).toContain('Make it a file you can read');
      expect(await readdir(join(primary, '.lif'))).toEqual(['.gitignore']);

      await rm(file, { recursive: true });
      await writeFile(file, '*\n');
      const retried = await init(primary);

      expect(retried.exitCode).toBe(0);
    },
  );

  test('keeps a file that hides the board outside git, without a warning', async () => {
    const root = await temporaryDirectory();
    await mkdir(join(root, '.lif'));
    await writeFile(join(root, '.lif', '.gitignore'), '# mine\n*\n');

    const mock = await init(root);

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
    expect(await readFile(join(root, '.lif', '.gitignore'), 'utf8')).toBe('# mine\n*\n');
  });

  test.each(['config.yaml\n', '*\n!config.yaml\n'])(
    'keeps %j outside git, creates the board, and warns',
    async (content) => {
      const root = await temporaryDirectory();
      const file = join(root, '.lif', '.gitignore');
      await mkdir(join(root, '.lif'));
      await writeFile(file, content);

      const mock = await init(root, '--prefix', 'demo');

      expect(mock.exitCode).toBe(0);
      expect(await configIn(root)).toBe(DEFAULT_CONFIG);
      expect(await readFile(file, 'utf8')).toBe(content);
      expect(mock.stderr.text).toContain(file);
      expect(mock.stderr.text).toContain('add a last line that holds only *');
    },
  );
});

describe('the paths lif init prints', () => {
  test.each([
    ['creates the board', 0],
    ['finds one', 1],
  ])('escape control characters when it %s', async (_, earlier) => {
    const directory = join(await temporaryDirectory(), 'head-\u001b[31mred\u202exyz');
    await mkdir(directory);
    if (earlier > 0) {
      await init(directory);
    }

    const mock = await init(directory);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toContain('head-');
    expect(mock.stdout.text).not.toContain('\u001b');
    expect(mock.stdout.text).not.toContain('\u202e');
  });
});

/** A repository whose `.lif` links to `target`, a directory with an ignore file that hides little. */
const repositoryWithLinkedBoard = async (target: string) => {
  const { primary } = await repositoryWithWorktree();
  const real = join(primary, target);
  await mkdir(real, { recursive: true });
  await writeFile(join(real, '.gitignore'), 'notes.md\n');
  await symlink(target, join(primary, '.lif'));
  await ignoreBoardLink(primary);
  return { primary, real };
};

describe('lif init where .lif is a symbolic link', () => {
  test.each(['../elsewhere', '.git/board'])(
    'creates the board in %s, where git does not look',
    async (target) => {
      const { primary, real } = await repositoryWithLinkedBoard(target);

      const mock = await init(primary, '--prefix', 'demo');

      expect(mock.exitCode).toBe(0);
      expect(await configIn(primary)).toBe(DEFAULT_CONFIG);
      expect(await readFile(join(real, '.gitignore'), 'utf8')).toBe('notes.md\n');
      expect(await runGit(primary, 'status', '--porcelain', '--untracked-files=all')).not.toContain(
        'config.yaml',
      );
    },
  );

  test('stops where git would read the name of the real path as an instruction', async () => {
    const { primary, real } = await repositoryWithLinkedBoard(':(top)board');
    // The path git would ask about if it took `:(top)` for pathspec magic.
    await writeFile(join(primary, '.gitignore'), '/board/\n');

    const mock = await init(primary);

    expect(mock.exitCode).toBe(1);
    expect(await readdir(real)).toEqual(['.gitignore']);
  });

  test('stops where git would see the board through its real path, naming the fix', async () => {
    const { primary, real } = await repositoryWithLinkedBoard('board');

    const mock = await init(primary);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('Add a last line that holds only *');
    expect(await readdir(real)).toEqual(['.gitignore']);
  });
});

describe('lif init where git sees the symbolic link at .lif', () => {
  test.each(['../elsewhere', 'board', '../missing'])(
    'stops at a link to %s, changing nothing, until the advised rule is there',
    async (target) => {
      const { linked, primary, root } = await repositoryWithWorktree();
      await symlink(target, join(primary, '.lif'));
      if (target !== '../missing') {
        await mkdir(join(primary, target));
      }
      // Git shows a link under a rule that ends with a slash, which covers folders alone.
      await writeFile(join(primary, '.gitignore'), '.lif/\n');
      const before = await snapshot(root);

      const refused = await runLif(linked, ['init'], onTerminal());

      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.text).toContain(`${join(primary, '.lif')} is a symbolic link`);
      expect(refused.stderr.text).toContain(
        `a line that holds only /.lif to ${join(primary, '.git', 'info', 'exclude')}`,
      );
      expect(await snapshot(root)).toEqual(before);

      if (target === '../missing') {
        return;
      }
      await ignoreBoardLink(primary);
      const retried = await init(linked, '--prefix', 'demo');

      expect(retried.exitCode).toBe(0);
      expect(await runGit(primary, 'status', '--porcelain', '--untracked-files=all')).toBe(
        '?? .gitignore\n',
      );
    },
  );
});

describe('lif init where the link at .lif cannot be resolved', () => {
  test.each([
    ['a loop', '.lif'],
    ['a link through a file', '../file/board'],
    ['a link into a closed folder', '../closed/board'],
  ])('gives the advice for %s, and names the link once the rule is there', async (_, target) => {
    const { primary, root } = await repositoryWithWorktree();
    const link = join(primary, '.lif');
    const closed = join(root, 'closed');
    await mkdir(join(closed, 'board'), { recursive: true });
    await writeFile(join(root, 'file'), '');
    await symlink(target, link);
    await chmod(closed, 0o000);

    const seen = await runLif(primary, ['init'], onTerminal());
    await ignoreBoardLink(primary);
    const hidden = await runLif(primary, ['init', '--prefix', 'demo'], onTerminal());
    await chmod(closed, 0o700);

    expect(seen.exitCode).toBe(1);
    expect(seen.stderr.text).toContain('a line that holds only /.lif to');
    expect(hidden.exitCode).toBe(1);
    expect(hidden.stderr.text).toStartWith(`lif cannot create ${link}: `);
    expect(hidden.stderr.text).toContain('EEXIST');
  });
});

const CONFIG = join('.lif', 'config.yaml');
const IGNORE = join('.lif', '.gitignore');

/** A repository that tracks a config and an ignore file of a board, where `missing` are not on disk. */
const repositoryMissing = async (...missing: string[]) => {
  const checkouts = await repositoryWithWorktree();
  const { primary } = checkouts;
  await mkdir(join(primary, '.lif'));
  await writeFile(join(primary, CONFIG), DEFAULT_CONFIG);
  await writeFile(join(primary, IGNORE), '# shared\n*\n');
  await runGit(primary, 'add', '--force', CONFIG, IGNORE);
  await runGit(primary, 'commit', '-q', '-m', 'board');
  await Promise.all(missing.map((file) => rm(join(primary, file), { recursive: true })));
  return checkouts;
};

describe('lif init where git tracks a file of the board that is missing', () => {
  test.each([
    ['the config', [CONFIG], [CONFIG]],
    ['the ignore file, with no config tracked', [IGNORE, CONFIG], [IGNORE]],
    ['the whole folder', ['.lif'], [CONFIG, IGNORE]],
  ])('stops for %s, changing nothing', async (what, missing, named) => {
    const { linked, primary, root } = await repositoryMissing(...missing);
    if (what.includes('no config')) {
      await runGit(primary, 'rm', '-q', '--cached', CONFIG);
    }
    const before = await snapshot(root);
    const folder = await readdir(primary);

    const refused = await runLif(linked, ['init'], onTerminal());

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.text).toStartWith(
      `lif stopped, because git tracks ${named.join(' and ')}, `,
    );
    expect(await snapshot(root)).toEqual(before);
    expect(await readdir(primary)).toEqual(folder);
  });

  test('leaves out a missing file whose path the name of the folder matches as a pattern', async () => {
    const { primary } = await repositoryWithWorktree();
    await mkdir(join(primary, '[x]'));
    await mkdir(join(primary, 'x'));
    await writeFile(join(primary, 'x', 'config.yaml'), "the project's own");
    await runGit(primary, 'add', 'x');
    await rm(join(primary, 'x', 'config.yaml'));
    await symlink('[x]', join(primary, '.lif'));
    await ignoreBoardLink(primary);

    expect((await init(primary)).exitCode).toBe(0);
  });

  test('stops for a folder whose name git spells in another Unicode form', async () => {
    const { primary } = await repositoryWithWorktree();
    // Git on macOS stores the composed form of this decomposed name.
    const folder = 'e\u0301d';
    const config = join(primary, folder, 'config.yaml');
    await mkdir(join(primary, folder));
    await writeFile(config, DEFAULT_CONFIG);
    await runGit(primary, 'config', 'core.precomposeunicode', 'true');
    await runGit(primary, 'add', '.');
    await runGit(primary, 'commit', '-q', '-m', 'board');
    await symlink(folder, join(primary, '.lif'));
    await ignoreBoardLink(primary);
    await rm(config);

    const refused = await runLif(primary, ['init'], onTerminal());

    expect(refused.exitCode).toBe(1);

    const [, back = '', start = ''] = refused.stderr.text.split('. To ');
    await runPrinted(primary, back, 'git -C ');
    const doctor = await runLif(primary, ['doctor']);

    expect(await configIn(primary)).toBe(DEFAULT_CONFIG);
    expect(doctor.stdout.text).toContain('Git already tracks these files of the board');

    await runPrinted(primary, start, 'git -C ');

    expect(await runGit(primary, 'ls-files')).toBe('');
  });

  test.each([
    ['', []],
    [', with a sparse index', ['--cone', '--sparse-index']],
  ])('gives a command that brings the file back in a sparse checkout%s', async (_, options) => {
    const { primary } = await repositoryMissing(CONFIG);
    // A sparse index folds a folder only beside one that is kept.
    await mkdir(join(primary, 'src'));
    await writeFile(join(primary, 'src', 'kept'), '');
    await runGit(primary, 'add', 'src');
    await runGit(primary, 'commit', '-q', '-m', 'src');
    await runGit(primary, 'sparse-checkout', 'set', ...options, 'src');

    const refused = await runLif(primary, ['init'], onTerminal());
    await runPrinted(primary, refused.stderr.text.split('To bring')[1] ?? '', 'git -C ');
    const retried = await init(primary);

    expect(await configIn(primary)).toBe(DEFAULT_CONFIG);
    expect(retried.stdout.text).toContain('A board already exists');
  });

  test('gives a command that untracks the file, and then creates the board', async () => {
    const { primary } = await repositoryMissing('.lif');

    const refused = await runLif(primary, ['init'], onTerminal());
    await runPrinted(primary, refused.stderr.text.split('To start')[1] ?? '', 'git -C ');
    const retried = await init(primary, '--prefix', 'other');

    expect(retried.exitCode).toBe(0);
    expect(await configIn(primary)).toContain('\nprefix: other\n');
    expect(await runGit(primary, 'ls-files')).toBe('');
  });

  test('gives commands that act here in a shell that points git elsewhere', async () => {
    const other = await repositoryMissing('.lif');
    const { primary } = await repositoryMissing('.lif');
    const env = pointingGitAt(other.primary);

    const refused = await runLif(primary, ['init'], { ...onTerminal(), env });
    const [, back = '', start = ''] = refused.stderr.text.split('. To ');
    await runPrinted(primary, back, 'env ', env);

    expect(await configIn(primary)).toBe(DEFAULT_CONFIG);

    await runPrinted(primary, start, 'env ', env);

    expect(await runGit(primary, 'ls-files')).toBe('');
    expect(await readdir(other.primary)).toEqual(['.git']);
    expect(await runGit(other.primary, 'ls-files')).toBe(`${IGNORE}\n${CONFIG}\n`);
  });
});

describe('lif init where only core.worktree names the primary checkout', () => {
  test.each([false, true])(
    'asks the repository of the board, inside another repository: %p',
    async (enclosed) => {
      const root = await temporaryDirectory();
      const primary = join(root, 'outer', 'tree');
      const store = join(root, 'store.git');
      const linked = join(root, 'linked');
      await mkdir(join(primary, '.lif'), { recursive: true });
      await writeFile(join(primary, '.git'), `gitdir: ${store}\n`);
      await writeFile(join(primary, '.lif', '.gitignore'), 'notes.md\n');
      if (enclosed) {
        await runGit(root, 'init', '-q', 'outer');
        await writeFile(join(root, 'outer', '.gitignore'), 'tree/\n');
      }
      await runGit(root, 'init', '-q', '--bare', store);
      await runGit(store, 'config', 'core.bare', 'false');
      await runGit(store, 'config', 'core.worktree', primary);
      const dot = ['--git-dir', store, '--work-tree', primary];
      await runGit(root, ...dot, 'commit', '-q', '--allow-empty', '-m', 'init');
      await runGit(root, ...dot, 'worktree', 'add', '-q', linked);

      const refused = await init(linked);

      expect(refused.exitCode).toBe(1);
      expect(refused.stderr.text).toContain('Add a last line that holds only *');
      expect(await readdir(join(primary, '.lif'))).toEqual(['.gitignore']);

      await writeFile(join(primary, '.lif', '.gitignore'), 'notes.md\n*\n');
      const retried = await init(linked);

      expect(retried.exitCode).toBe(0);
    },
  );
});

describe('lif init where git does not record the primary checkout', () => {
  test('stops, creates nothing, and gives the command that records it', async () => {
    const { linked, primary } = await separateGitDirectory();

    const refused = await init(primary, '--prefix', 'demo');

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.text).toContain(
      `git config core.worktree '${primary.replace("'", String.raw`'\''`)}'`,
    );
    expect(await readdir(primary)).toEqual(['.git']);

    await runGit(primary, 'config', 'core.worktree', primary);
    const created = await init(linked, '--prefix', 'demo');

    expect(created.exitCode).toBe(0);
    expect(await configIn(primary)).toBe(DEFAULT_CONFIG);
  });

  test.each([
    'GIT_COMMON_DIR',
    'GIT_CONFIG',
    'GIT_DIR',
    'GIT_INDEX_FILE',
    'GIT_WORK_TREE',
  ] as const)('gives a command that records it here in a shell that sets %s', async (name) => {
    const { gitDirectory, primary } = await separateGitDirectory();
    const other = await repositoryWithWorktree();
    const env = { [name]: pointingGitAt(other.primary)[name] };

    const refused = await runLif(primary, ['init'], { ...onTerminal(), env });
    await runPrinted(primary, refused.stderr.text, 'env ', env);

    expect(
      await runGit(primary, 'config', '--file', join(gitDirectory, 'config'), 'core.worktree'),
    ).toBe(`${primary}\n`);
    await expect(runGit(other.primary, 'config', 'core.worktree')).rejects.toThrow();
  });

  test('leaves a board that is already there in use', async () => {
    const { primary } = await separateGitDirectory();
    await mkdir(join(primary, '.lif'));
    await writeFile(join(primary, '.lif', 'config.yaml'), DEFAULT_CONFIG);

    const again = await init(primary);
    const added = await runLif(primary, ['add', 'Still works']);

    expect(again.stdout.text).toContain('A board already exists');
    expect(added.exitCode).toBe(0);
  });
});

describe('removing a symbolic link at .lif/.gitignore', () => {
  test('keeps a regular file that was saved over the link after lif saw it', async () => {
    const directory = await temporaryDirectory();
    const file = join(directory, '.gitignore');
    await writeFile(file, '# saved just now\n');

    await removeLink(file);

    expect(await readFile(file, 'utf8')).toBe('# saved just now\n');
    expect(await readdir(directory)).toEqual(['.gitignore']);
  });

  test('accepts that another run has removed it', async () => {
    const directory = await temporaryDirectory();

    await removeLink(join(directory, '.gitignore'));

    expect(await readdir(directory)).toEqual([]);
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
