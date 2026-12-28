/** One board per clone in the git layouts where git does not tell every worktree the same thing. */
import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  chmod,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

import {
  age,
  boardLeftBehind,
  repositoryWithWorktree,
  runGit,
  runLif,
  runPrinted,
  secondDatabase,
  separateGitDirectory,
  snapshot,
  temporaryDirectory,
  titles,
} from './testing';

/** A repository whose `core.worktree` names a folder that git does not see it from. */
const unlinkedCheckout = async () => {
  const { linked, primary, root } = await repositoryWithWorktree();
  const checkout = join(root, 'the checkout');
  await mkdir(checkout);
  await runGit(primary, 'config', 'core.worktree', checkout);
  return { checkout, linked, primary };
};

/** The config that lif writes for the prefix `old`, for a board that an earlier lif made. */
const oldConfig = async (): Promise<string> => {
  const root = await temporaryDirectory();
  await runLif(root, ['init', '--prefix', 'old']);
  return readFile(join(root, '.lif', 'config.yaml'), 'utf8');
};

describe('a checkout that git does not see its repository from', () => {
  test('gets no board until the printed command links it, and then one database', async () => {
    const { checkout, linked, primary } = await unlinkedCheckout();

    const refused = await runLif(linked, ['init', '--prefix', 'one']);

    expect(refused.exitCode).toBe(1);
    expect(await readdir(checkout)).toEqual([]);

    await runPrinted(linked, refused.stderr.text, 'printf');
    await runLif(linked, ['init', '--prefix', 'one']);
    await runLif(linked, ['add', 'From the worktree']);
    await runLif(checkout, ['add', 'From the checkout']);

    const both = ['From the worktree', 'From the checkout'];

    expect(await titles(checkout)).toEqual(both);
    expect(await titles(linked)).toEqual(both);
    expect(await titles(primary)).toEqual(both);
  });

  test('keeps the tasks recorded in it where it lists them', async () => {
    const { checkout, linked } = await unlinkedCheckout();
    await runLif(checkout, ['init', '--prefix', 'one']);
    await runLif(checkout, ['add', 'Recorded there']);

    const listed = await runLif(linked, ['list']);
    const init = await runLif(linked, ['init']);

    expect(listed.stdout.text).toContain('Recorded there');
    expect(listed.stderr.text).toContain('printf');
    expect(listed.stderr.text).not.toContain('lif init');
    expect(init.exitCode).toBe(1);
    expect(await titles(checkout)).toEqual(['Recorded there']);
  });

  test('records no task from elsewhere before it has a database', async () => {
    const { checkout, linked } = await unlinkedCheckout();
    await runLif(checkout, ['init', '--prefix', 'one']);

    const refused = await runLif(linked, ['add', 'From the worktree']);

    expect(refused.exitCode).toBe(1);

    await runPrinted(linked, refused.stderr.text, 'printf');
    await runLif(linked, ['add', 'From the worktree']);
    await runLif(checkout, ['add', 'From the checkout']);

    expect(await titles(checkout)).toEqual(['From the worktree', 'From the checkout']);
    expect(await titles(linked)).toEqual(['From the worktree', 'From the checkout']);
  });

  test('is treated alike from the folder that holds .git, when that is below it', async () => {
    const home = await temporaryDirectory();
    const dotfiles = join(home, 'dotfiles');
    await runGit(home, 'init', '-q', dotfiles);
    await runGit(dotfiles, 'config', 'core.worktree', '../..');

    const early = await runLif(dotfiles, ['init']);

    expect(early.exitCode).toBe(1);

    await runLif(home, ['init', '--prefix', 'one']);
    await runLif(home, ['add', 'Recorded there']);
    const listed = await runLif(dotfiles, ['list']);
    const init = await runLif(dotfiles, ['init']);

    expect(listed.stdout.text).toContain('Recorded there');
    expect(listed.stderr.text).not.toContain('lif init');
    expect(init.exitCode).toBe(1);
    expect(await titles(home)).toEqual(['Recorded there']);
  });

  test('is not told to relocate its database when that cannot be written', async () => {
    const { checkout, linked } = await unlinkedCheckout();
    await runLif(checkout, ['init', '--prefix', 'one']);
    await runLif(checkout, ['add', 'Recorded there']);
    await chmod(join(checkout, '.lif', 'lif.db'), 0o400);

    const refused = await runLif(linked, ['add', 'Second']);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.text).toContain('cannot open or write the database');
    expect(refused.stderr.text).not.toContain('lif init');
  });

  test('is not told to overwrite the link of another repository', async () => {
    const { checkout, linked, primary } = await unlinkedCheckout();
    await runGit(checkout, 'init', '-q');

    const refused = await runLif(linked, ['init']);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.text).not.toContain('printf');
    expect(refused.stderr.text).toContain('it is out of date');
    expect(refused.stderr.text).toContain(`core.worktree in ${join(primary, '.git', 'config')} `);

    await runGit(primary, 'config', 'extensions.worktreeConfig', 'true');
    await runGit(primary, 'config', '--unset', 'core.worktree');
    await runGit(
      linked,
      '--git-dir',
      join(primary, '.git'),
      'config',
      '--worktree',
      'core.worktree',
      checkout,
    );
    const own = await runLif(linked, ['init']);

    expect(own.stderr.text).toContain(join(primary, '.git', 'config.worktree'));
  });
});

describe('the command that records a checkout', () => {
  test('leaves git in a linked worktree alone when worktrees have their own config', async () => {
    const { linked, primary } = await separateGitDirectory();
    await runGit(primary, 'config', 'extensions.worktreeConfig', 'true');

    const refused = await runLif(primary, ['init', '--prefix', 'one']);
    await runPrinted(primary, refused.stderr.text, 'git config');

    expect(await runGit(linked, 'rev-parse', '--show-toplevel')).toBe(`${linked}\n`);

    await runLif(primary, ['init', '--prefix', 'one']);
    await runLif(primary, ['add', 'Shared']);

    expect(await titles(linked)).toEqual(['Shared']);
  });

  test('names the real path when it holds a line break', async () => {
    const { linked, primary } = await separateGitDirectory('line\nbreak');

    const refused = await runLif(primary, ['init', '--prefix', 'one']);
    await runPrinted(primary, refused.stderr.text, 'git config');

    expect(await runGit(linked, 'config', 'core.worktree')).toBe(`${primary}\n`);

    await runLif(primary, ['init', '--prefix', 'one']);
    await runLif(primary, ['add', 'Shared']);

    expect(await titles(linked)).toEqual(['Shared']);
  });

  test('comes before the move of a board below the top folder', async () => {
    const { linked, primary } = await separateGitDirectory();
    const outside = await temporaryDirectory();
    await runLif(outside, ['init', '--prefix', 'one']);
    await runLif(outside, ['add', 'Earlier']);
    const inner = join(primary, 'inner');
    await rename(outside, inner);
    await mkdir(outside);

    const first = await runLif(inner, ['list']);
    await runPrinted(primary, first.stderr.text, 'git config');
    const second = await runLif(inner, ['list']);
    await runPrinted(primary, second.stderr.text, 'mv');

    expect(first.stderr.text).not.toContain('`mv');
    expect(first.stderr.text).toContain(join(inner, '.lif'));
    expect(await titles(linked)).toEqual(['Earlier']);
  });
});

describe('the primary checkout, asked for from a linked worktree', () => {
  test('is the one git reports when core.worktree goes through a symbolic link', async () => {
    const { linked, primary, root } = await repositoryWithWorktree();
    await runLif(primary, ['init', '--prefix', 'one']);
    await runLif(primary, ['add', 'Shared']);
    await mkdir(join(primary, 'child'));
    await symlink(join(primary, 'child'), join(root, 'alias'));
    await runGit(primary, 'config', 'core.worktree', `${root}/alias/..`);

    expect(await titles(linked)).toEqual(['Shared']);
  });

  test('does not follow GIT_CONFIG', async () => {
    const { linked, primary, root } = await repositoryWithWorktree();
    await runLif(primary, ['init', '--prefix', 'one']);
    await runLif(primary, ['add', 'Shared']);
    const other = join(root, 'other-config');
    await writeFile(other, `[core]\n\tworktree = ${await temporaryDirectory()}\n`);

    const mock = await runLif(linked, ['list'], { env: { GIT_CONFIG: other } });

    expect(mock.stdout.text).toContain('Shared');
  });
});

describe('core.worktree that git cannot use, or does not', () => {
  test('is to be corrected when the checkout was renamed', async () => {
    const { linked, primary } = await separateGitDirectory();
    await runGit(primary, 'config', 'core.worktree', primary);
    await rename(primary, `${primary} now`);

    const refused = await runLif(linked, ['init']);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.text).not.toContain('printf');
    expect(refused.stderr.text).toContain('Correct it');
  });

  test('stops lif init when it is relative and the checkout was renamed', async () => {
    const { gitDirectory, linked, primary } = await separateGitDirectory();
    await runGit(primary, 'config', 'core.worktree', "../../it's here");
    await rename(primary, `${primary} now`);

    const refused = await runLif(linked, ['init']);

    expect(refused.exitCode).toBe(1);
    expect(refused.stderr.text).toContain('git could not read the repository');
    expect(await readdir(dirname(gitDirectory))).toEqual(['.git']);
  });

  test('is passed over in a file that the config of the repository includes', async () => {
    const { linked, primary, root } = await repositoryWithWorktree();
    await runLif(primary, ['init', '--prefix', 'one']);
    await runLif(primary, ['add', 'Shared']);
    const included = join(root, 'included');
    await writeFile(included, `[core]\n\tworktree = ${await temporaryDirectory()}\n`);
    await runGit(primary, 'config', 'include.path', included);

    expect(await titles(linked)).toEqual(['Shared']);
  });
});

describe('a board that an earlier lif put beside the git directory', () => {
  test('is named, and comes back with its config when the printed command is run', async () => {
    const { checkout, linked, primary } = await unlinkedCheckout();
    await mkdir(join(primary, '.lif'));
    await writeFile(join(primary, '.lif', 'config.yaml'), await oldConfig());
    const before = await snapshot(checkout);

    const unlinked = await runLif(linked, ['list']);

    expect(unlinked.stderr.text).toContain(join(primary, '.lif'));
    expect(await snapshot(checkout)).toEqual(before);

    await runPrinted(linked, unlinked.stderr.text, 'printf');

    const listed = await runLif(linked, ['list']);
    const init = await runLif(linked, ['init']);

    expect(listed.exitCode).toBe(1);
    expect(init.exitCode).toBe(1);
    expect(init.stderr.text).toContain(join(primary, '.lif'));

    await runPrinted(linked, listed.stderr.text, 'mv');
    const added = await runLif(linked, ['add', 'Again']);

    expect(added.stdout.text).toContain('old-1');
  });
});

describe('the command that brings a hidden board', () => {
  test('keeps the board in use when its folder is a symbolic link', async () => {
    const root = await temporaryDirectory();
    const inner = join(root, 'inner');
    await mkdir(join(inner, 'data'), { recursive: true });
    await symlink('data', join(inner, '.lif'));
    await runLif(inner, ['init', '--prefix', 'one']);
    await runLif(inner, ['add', 'Behind a link']);
    await runGit(root, 'init', '-q');

    const refused = await runLif(inner, ['list']);
    await runPrinted(inner, refused.stderr.text, 'ln');

    expect(refused.stderr.text).not.toContain('`mv');
    expect(await titles(root)).toEqual(['Behind a link']);
    expect(await titles(inner)).toEqual(['Behind a link']);
  });

  test('is left out when a path cannot be printed as it is', async () => {
    const root = join(await temporaryDirectory(), 'line\nbreak');
    const inner = join(root, 'inner');
    await mkdir(inner, { recursive: true });
    await runLif(inner, ['init', '--prefix', 'one']);
    await runGit(root, 'init', '-q');

    const only = await runLif(inner, ['list']);
    await runLif(root, ['init', '--prefix', 'top']);
    const both = await runLif(inner, ['list']);

    expect(only.exitCode).toBe(1);
    expect(only.stderr.text).not.toContain('`mv');
    expect(both.exitCode).toBe(1);
    expect(both.stderr.text).not.toContain('`mv');
  });
});

test('lif init says that a left-behind database is damaged', async () => {
  const { from, root } = await boardLeftBehind();
  const database = new Database(from);
  database.run('PRAGMA journal_mode = DELETE');
  database.close();
  const bytes = await readFile(from);
  await writeFile(from, bytes.fill(255, 4096));

  const init = await runLif(root, ['init']);

  expect(init.exitCode).toBe(1);
  expect(init.stderr.text).toContain(`${from} is damaged`);
  expect(init.stderr.text).toContain('Then restore the database from a copy');
});

/** The start of the printed command that keeps the database in the board directory. */
const keepBeside = ({ home }: { home: string }) => `mv ${dirname(home)} `;

/** The start of the printed command that keeps the database under the shared git directory. */
const keepHome = () => 'mkdir ';

describe('a second database that a linked worktree started', () => {
  const inCheckout = ['In the checkout'];
  const inWorktree = ['In the worktree'];

  test.each([
    [['list']],
    [['add', 'Third']],
    [['next']],
    [['guide']],
    [['direction', 'Ship it']],
    [['init']],
  ])('stops lif %p in the checkout, which names both and changes nothing', async (argv) => {
    const { beside, home, primary } = await secondDatabase();
    const root = dirname(primary);
    const before = await snapshot(root);

    const mock = await runLif(primary, argv);

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text).toBe('');
    expect(mock.stderr.text).toContain(`${beside} holds 1 task.`);
    expect(mock.stderr.text).toContain(`${home} holds 1 task.`);
    expect(mock.stderr.text).toContain('Nothing was changed.');
    expect(await snapshot(root)).toEqual(before);
  });

  test('stops lif when it was only created, by a read', async () => {
    const { beside, home, linked, primary } = await secondDatabase();
    await rm(dirname(home), { recursive: true });
    await runLif(linked, ['list']);
    await age(home);

    const mock = await runLif(primary, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${beside} holds 1 task.`);
    expect(mock.stderr.text).toContain(`${home} holds no tasks.`);
  });

  test.each([
    { expected: inCheckout, from: 'primary', keep: keepBeside },
    { expected: inWorktree, from: 'primary', keep: keepHome },
    { expected: inCheckout, from: 'linked', keep: keepBeside },
    { expected: inWorktree, from: 'linked', keep: keepHome },
  ] as const)(
    'becomes one board with $expected as $keep.name is followed in $from',
    async ({ expected, from, keep }) => {
      const paths = await secondDatabase();
      const { linked, primary } = paths;
      const first = await runLif(primary, ['list']);
      await runPrinted(primary, first.stderr.text, 'git config');

      const second = await runLif(paths[from], ['list']);
      const message = from === 'primary' ? first.stderr.text : second.stderr.text;

      expect(second.exitCode).toBe(1);
      expect(second.stderr.text).not.toContain('git config');

      await runPrinted(paths[from], message, keep(paths));

      expect(await titles(primary)).toEqual([...expected]);
      expect(await titles(linked)).toEqual([...expected]);
      expect((await runLif(primary, ['init'])).exitCode).toBe(0);

      await runLif(linked, ['add', 'After']);

      expect(await titles(primary)).toEqual([...expected, 'After']);
      expect(await titles(linked)).toEqual([...expected, 'After']);
    },
  );

  test.each([
    { expected: inCheckout, keep: keepBeside },
    { expected: inWorktree, keep: keepHome },
  ])(
    'comes with its config by $keep.name, when the checkout has none',
    async ({ expected, keep }) => {
      const paths = await secondDatabase();
      const { linked, primary } = paths;
      await rm(join(primary, '.lif', 'config.yaml'));

      const { stderr } = await runLif(primary, ['init']);
      await runPrinted(primary, stderr.text, 'git config');
      await runPrinted(primary, stderr.text, keep(paths));
      await runPrinted(primary, stderr.text, `mv ${dirname(paths.gitDirectory)}/.lif/config.yaml`);

      expect(await titles(primary)).toEqual([...expected]);
      expect(await titles(linked)).toEqual([...expected]);
      expect((await runLif(linked, ['show', 'two-1'])).exitCode).toBe(0);
    },
  );

  test('is set aside beside one that was set aside before', async () => {
    const { gitDirectory, linked, primary } = await secondDatabase();
    await mkdir(join(gitDirectory, 'lif-unused'));

    const { stderr } = await runLif(primary, ['list']);
    await runPrinted(primary, stderr.text, 'git config');
    await runPrinted(primary, stderr.text, 'mkdir ');

    expect(await titles(linked)).toEqual(inWorktree);
    expect(await readdir(join(gitDirectory, 'lif-unused'))).toEqual([]);
    expect(await readdir(join(gitDirectory, 'lif-unused-2'))).toContain('lif.db');
  });

  test('is no second one when the board directory is a link to the first', async () => {
    const { home, linked, primary } = await secondDatabase();
    await rm(join(primary, '.lif'), { recursive: true });
    await symlink(dirname(home), join(primary, '.lif'));
    await writeFile(join(primary, '.lif', 'config.yaml'), await oldConfig());

    expect(await titles(primary)).toEqual(inWorktree);
    expect(await titles(linked)).toEqual(inWorktree);
  });
});

describe('two databases after a relocation that was cut short', () => {
  test.each([{ start: 'mv ' }, { start: 'mkdir ' }])(
    'hold the same tasks, and one is left after $start',
    async ({ start }) => {
      const { from, marker, root, to } = await boardLeftBehind();
      await writeFile(marker, '');
      await cp(join(root, '.lif'), dirname(to), { recursive: true });
      await age(to);

      const { exitCode, stderr } = await runLif(root, ['list']);

      expect(exitCode).toBe(1);
      expect(stderr.text).toContain(`the one at ${to} is the copy, and any later work is in it`);
      expect(stderr.text).not.toContain('git config');

      await runPrinted(root, stderr.text, start);

      expect(await titles(root)).toEqual(['Made outside git']);
      expect(await Bun.file(start === 'mv ' ? to : from).exists()).toBe(false);
      expect((await runLif(root, ['init'])).exitCode).toBe(0);
      expect(await titles(root)).toEqual(['Made outside git']);
    },
  );
});

/** Tasks recorded from both sides, which lif in the checkout cannot tell. */
const both = async () => {
  const { checkout, linked, primary } = await unlinkedCheckout();
  await runLif(checkout, ['init', '--prefix', 'one']);
  const home = join(primary, '.git', 'lif', 'lif.db');
  await runLif(checkout, ['add', 'From the checkout']);
  await cp(join(checkout, '.lif'), dirname(home), { recursive: true });
  const database = new Database(home);
  database.run("UPDATE task SET title = 'From the worktree'");
  database.close();
  await age(home);
  return { checkout, home, linked };
};

describe('two databases of a checkout that git does not see its repository from', () => {
  test.each([
    { expected: ['From the checkout'], start: 'mv ' },
    { expected: ['From the worktree'], start: 'mkdir ' },
  ])('become one with $expected after $start', async ({ expected, start }) => {
    const { checkout, linked } = await both();

    const { exitCode, stderr } = await runLif(linked, ['list']);

    expect(exitCode).toBe(1);

    await runPrinted(linked, stderr.text, 'printf');
    await runPrinted(linked, stderr.text, start);

    expect(await titles(linked)).toEqual([...expected]);
    expect(await titles(checkout)).toEqual([...expected]);
  });

  test('are not to be moved while the checkout can be the wrong folder', async () => {
    const { checkout, home, linked } = await both();
    await runGit(checkout, 'init', '-q');

    const { exitCode, stderr } = await runLif(linked, ['list']);

    expect(exitCode).toBe(1);
    expect(stderr.text).toContain(`${home} holds 1 task.`);
    expect(stderr.text).toContain('Correct the one that is wrong');
    expect(stderr.text).not.toContain('`mv ');
    expect(stderr.text).not.toContain('`mkdir ');
  });
});
