import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MIGRATIONS } from './migrations';
import {
  age,
  editConfig,
  ignoreBoardLink,
  pointingGitAt,
  runGit,
  runLif,
  runPrinted,
  secondDatabase,
  separateGitDirectory,
  snapshot,
  temporaryDirectory,
} from './testing';

type Finding = { readonly code: string; readonly message: string; readonly fix: string };
type Report = { readonly problems: Finding[]; readonly advice: Finding[] };
type Agent = 'claude' | 'codex';
type Fields = NonNullable<Parameters<typeof runLif>[2]>;

/** A home folder of its own, holding the folder of each agent named. */
const homeWith = async (...agents: Agent[]): Promise<string> => {
  const home = await temporaryDirectory();
  await Promise.all(agents.map((agent) => mkdir(join(home, `.${agent}`))));
  return home;
};

const lif = (cwd: string, home: string, argv: string[], fields: Fields = {}) =>
  runLif(cwd, argv, { env: { HOME: home }, ...fields });

/** A repository with a board that has a database, and the hook for Claude Code alone. */
const clean = async (...agents: Agent[]) => {
  const home = await homeWith(...(agents.length === 0 ? (['claude'] as const) : agents));
  const root = await temporaryDirectory();
  const primary = join(root, 'main');
  const linked = join(root, 'linked');
  await runGit(root, 'init', '-q', primary);
  await runGit(primary, 'commit', '-q', '--allow-empty', '-m', 'init');
  await runGit(primary, 'worktree', 'add', '-q', linked);
  await lif(primary, home, ['init', '--prefix', 'app']);
  await lif(primary, home, ['list']);
  await lif(primary, home, ['hooks', 'install']);
  return {
    database: join(primary, '.git', 'lif', 'lif.db'),
    directory: join(primary, '.lif'),
    home,
    linked,
    primary,
  };
};

const report = async (cwd: string, home: string, fields: Fields = {}) => {
  const mock = await lif(cwd, home, ['doctor', '--format', 'json'], fields);
  const answer: Report = JSON.parse(mock.stdout.text);
  return { ...answer, exitCode: mock.exitCode, stderr: mock.stderr.text };
};

const codes = ({ advice, problems }: Report) => ({
  advice: advice.map(({ code }) => code),
  problems: problems.map(({ code }) => code),
});

const nothing = { advice: [], problems: [] };

/** The one finding of the list, failing when there is another number of them. */
const only = (findings: readonly Finding[]): Finding => {
  expect(findings).toHaveLength(1);

  const [finding] = findings;
  if (finding === undefined) {
    throw new Error('No finding.');
  }
  return finding;
};

/** The words of each `lif` command a fix gives between backquotes, without quoting. */
const lifCommands = (fix: string): string[][] =>
  fix
    .split('`')
    .filter((part, index) => index % 2 === 1 && part.startsWith('lif '))
    .map((part) => part.slice('lif '.length).split(' '));

/** Runs the one `lif` command of a fix, with its placeholders filled in. */
const follow = async (
  cwd: string,
  home: string,
  { fix }: Finding,
  values: Readonly<Record<string, string>> = {},
) => {
  const [words, ...rest] = lifCommands(fix);

  expect(rest).toEqual([]);

  const mock = await lif(
    cwd,
    home,
    (words ?? []).map((word) => values[word] ?? word),
  );

  expect(mock.exitCode).toBe(0);
};

const setState = (database: string, number: number, state: string): void => {
  const open = new Database(database);
  open.query('UPDATE task SET state = ? WHERE number = ?').run(state, number);
  open.close();
};

const change = (database: string, sql: string): void => {
  const open = new Database(database);
  open.run(sql);
  open.close();
};

/** A board made outside git, in a folder that then became a repository. */
const leftBehind = async () => {
  const home = await homeWith();
  const root = await temporaryDirectory();
  await lif(root, home, ['init', '--prefix', 'app']);
  await lif(root, home, ['add', 'Made outside git']);
  await runGit(root, 'init', '-q');
  return { home, root };
};

describe('a clean board', () => {
  test('with the hook for Claude Code alone reports nothing and exits 0', async () => {
    const { home, linked } = await clean();

    const mock = await lif(linked, home, ['doctor']);

    expect(mock.stdout.text).toBe('Nothing to fix.\n');
    expect(mock.stderr.text).toBe('');
    expect(mock.exitCode).toBe(0);
    expect(await report(linked, home)).toMatchObject(nothing);
  });

  test('is left as it was, and so are the files of the agents', async () => {
    const { home, primary } = await clean('claude', 'codex');
    await lif(primary, home, ['add', 'One']);
    // SQLite's index of the write-ahead log holds no data, and every reader writes it.
    const files = async () => {
      const all = [...(await snapshot(primary)), ...(await snapshot(home))];
      return all.filter((file) => !file.startsWith('.git/lif/lif.db-shm '));
    };
    const before = await files();

    await lif(primary, home, ['doctor']);

    expect(await files()).toEqual(before);
  });

  test('needs no database yet', async () => {
    const { database, directory, home, primary } = await clean();
    await rm(join(database, '..'), { recursive: true });

    expect(await report(primary, home)).toMatchObject(nothing);
    expect(await snapshot(directory)).toHaveLength(2);
    expect(await Bun.file(database).exists()).toBe(false);
  });

  test('with no board fails as every command does', async () => {
    const home = await homeWith('claude');
    const cwd = await temporaryDirectory();

    const mock = await lif(cwd, home, ['doctor']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text).toBe('');
    expect(mock.stderr.text).toContain('No board here.');
  });
});

describe('the lists', () => {
  test('are printed one finding to a line, and a problem ends the run with 1', async () => {
    const { database, home, primary } = await clean();
    await lif(primary, home, ['add', 'One']);
    setState(database, 1, 'checking');
    await lif(primary, home, ['hooks', 'uninstall']);

    const mock = await lif(primary, home, ['doctor']);

    expect(mock.stdout.text).toBe(
      'Problems\n' +
        '  app-1 is in state checking, which the config does not define. Run `lif move app-1 STATE` with a state it defines.\n' +
        'Advice\n' +
        "  Claude Code has no lif hook, so new sessions are not taught this project's rules. Run `lif hooks install`.\n",
    );
    expect(mock.stderr.text).toContain('lif doctor found 1 problem.');
    expect(mock.exitCode).toBe(1);
  });

  test('count the problems, and leave out an empty list', async () => {
    const { database, home, primary } = await clean();
    await lif(primary, home, ['add', 'One']);
    await lif(primary, home, ['add', 'Two']);
    setState(database, 1, 'checking');
    setState(database, 2, 'checking');

    const mock = await lif(primary, home, ['doctor']);

    expect(mock.stdout.text).not.toContain('Advice');
    expect(mock.stderr.text).toContain('lif doctor found 2 problems.');
  });
});

describe('problems', () => {
  test('give each fault of a broken config with its line, beside another fault', async () => {
    const { directory, home, primary } = await clean();
    await rm(join(directory, '.gitignore'));
    const file = join(directory, 'config.yaml');
    const text = await readFile(file, 'utf8');
    await editConfig(primary, (config) =>
      config.replace('review: { kind: active, ', 'review: { ').replace('tags: {}', 'colour: red'),
    );

    const answer = await report(primary, home);

    expect(codes(answer)).toEqual({
      advice: [],
      problems: ['config-fault', 'config-fault', 'visible-to-git'],
    });
    expect(answer.problems[0]).toEqual({
      code: 'config-fault',
      fix: 'State "review" has no kind. Set "kind" to one of: open, active, done, dropped.',
      message: `The config at ${file} has a fault on line 9.`,
    });
    expect(answer.exitCode).toBe(1);

    await writeFile(file, text);
    await writeFile(join(directory, '.gitignore'), '*\n');

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('say that the config is missing, and lif init puts it back', async () => {
    const { directory, home, primary } = await clean();
    await rm(join(directory, 'config.yaml'));

    const finding = only((await report(primary, home)).problems);

    expect(finding.code).toBe('config-unreadable');

    await follow(primary, home, finding);

    // The new config takes the folder's name as its prefix.
    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('say that the config is a link that leads nowhere', async () => {
    const { directory, home, primary } = await clean();
    await rm(join(directory, 'config.yaml'));
    await symlink('/loom-test/nowhere', join(directory, 'config.yaml'));

    const finding = only((await report(primary, home)).problems);

    expect(finding.message).toContain('is a link that leads nowhere');
  });

  test('say that the database is damaged, and still check the rest', async () => {
    const { database, home, primary } = await clean();
    await writeFile(database, 'not a database, '.repeat(100));
    await lif(primary, home, ['hooks', 'uninstall']);

    const answer = await report(primary, home);

    expect(codes(answer)).toEqual({ advice: ['hook-missing'], problems: ['database-unusable'] });
    expect(only(answer.problems).message).toContain(`The database at ${database} is damaged`);
    expect(only(answer.problems).fix).toStartWith('First move every file in that folder');

    await rm(database);
    await rm(`${database}-wal`, { force: true });
    await rm(`${database}-shm`, { force: true });

    expect((await report(primary, home)).problems).toEqual([]);
  });

  test.each([
    {
      closed: 0o400,
      opened: 0o600,
      pick: (database: string) => database,
      wanted: () => 'Let lif write that file,',
      what: 'the file',
    },
    {
      closed: 0o500,
      opened: 0o700,
      pick: (database: string) => join(database, '..'),
      wanted: (database: string) => `Let lif write the folder ${join(database, '..')},`,
      what: 'its folder',
    },
  ])('say that the database cannot be written: $what', async ({ closed, opened, pick, wanted }) => {
    const { database, home, linked } = await clean();
    const folder = join(database, '..');
    const before = await snapshot(folder);
    await chmod(pick(database), closed);

    const finding = only((await report(linked, home)).problems);
    await chmod(pick(database), opened);

    expect(finding.code).toBe('database-unusable');
    expect(finding.fix).toContain(wanted(database));
    expect(await snapshot(folder)).toEqual(before);
    expect((await report(linked, home)).problems).toEqual([]);
  });

  test('say that a database not yet there cannot be made', async () => {
    const { database, home, primary } = await clean();
    const folder = join(database, '..', '..');
    await rm(join(database, '..'), { recursive: true });
    await chmod(folder, 0o500);

    const finding = only((await report(primary, home)).problems);
    await chmod(folder, 0o700);

    expect(finding.fix).toContain(`Let lif write the folder ${folder},`);
    expect((await report(primary, home)).problems).toEqual([]);
  });

  test('say that a newer lif wrote the database', async () => {
    const { database, home, primary } = await clean();
    const open = new Database(database);
    open.run(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    open.close();

    const finding = only((await report(primary, home)).problems);

    expect(finding.message).toContain('written by a newer lif');
    expect(finding.fix).toBe('Upgrade lif, then run the command again.');
  });

  test('read an older database without upgrading it', async () => {
    const { database, home, primary } = await clean();
    await rm(join(database, '..'), { recursive: true });
    await mkdir(join(database, '..'));
    const old = new Database(database, { create: true });
    old.run(MIGRATIONS[0] ?? '');
    old.run(
      "INSERT INTO task (title, state, position, created_at) VALUES ('Old', 'gone', 1, '2026-01-01T00:00:00.000Z')",
    );
    old.run('PRAGMA user_version = 1');
    old.close();

    const answer = await report(primary, home);
    const after = new Database(database);
    const version = after.query<{ user_version: number }, []>('PRAGMA user_version').get();
    after.close();

    expect(codes(answer).problems).toEqual(['unknown-state']);
    expect(version?.user_version).toBe(1);
  });

  test('name a task in a state the config does not define', async () => {
    const { database, home, primary } = await clean();
    await lif(primary, home, ['add', 'One']);
    setState(database, 1, 'checking');

    const finding = only((await report(primary, home)).problems);

    expect(finding.code).toBe('unknown-state');

    await follow(primary, home, finding, { STATE: 'todo' });

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('name a task that waits on a dropped task, and undepend ends it', async () => {
    const { home, primary } = await clean();
    await lif(primary, home, ['add', 'One']);
    await lif(primary, home, ['add', 'Two']);
    await lif(primary, home, ['depend', '1', '2']);
    await lif(primary, home, ['move', '2', 'dropped']);

    const finding = only((await report(primary, home)).problems);

    expect(finding.message).toBe('app-1 waits on app-2, which is dropped (state dropped).');
    expect(finding.fix).toBe(
      'Run `lif undepend app-1 app-2`, or drop app-1 with `lif move app-1 dropped`.',
    );

    for (const words of lifCommands(finding.fix)) {
      expect(words.length).toBeGreaterThan(2);
    }
    await lif(primary, home, lifCommands(finding.fix)[1] ?? []);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('offer only undepend when the waiting task cannot be dropped', async () => {
    const { home, primary } = await clean();
    await lif(primary, home, ['add', 'One']);
    await lif(primary, home, ['add', 'Two']);
    await lif(primary, home, ['move', '1', 'doing']);
    await lif(primary, home, ['move', '1', 'review']);
    await lif(primary, home, ['depend', '1', '2']);
    await lif(primary, home, ['move', '2', 'dropped']);

    const finding = only((await report(primary, home)).problems);

    expect(finding.fix).toBe('Run `lif undepend app-1 app-2`.');

    await follow(primary, home, finding);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  const LEVELS =
    'groups:\n  - { level: initiative, means: "Big." }\n  - { level: phase, means: "Small." }';

  /** A clean board with two levels, after the groups that `arrange` adds. */
  const grouped = async (arrange: string[][]) => {
    const board = await clean();
    await editConfig(board.primary, (text) => text.replace('groups: []', LEVELS));
    for (const argv of arrange) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Groups are numbered in order.
      await lif(board.primary, board.home, ['group', ...argv]);
    }
    return board;
  };

  test.each([
    {
      fix: 'Run `lif group edit app-g2 --in GROUP` where GROUP is one of app-g1, app-g3.',
      sql: 'UPDATE task_group SET parent = NULL WHERE number = 2',
      values: { GROUP: 'app-g1' } as Record<string, string>,
    },
    {
      fix: 'Run `lif group edit app-g1 --level initiative`, which takes it out of its parent.',
      sql: 'UPDATE task_group SET parent = 3 WHERE number = 1',
      values: {} as Record<string, string>,
    },
  ])('name a group whose parent does not fit: $fix', async ({ fix, sql, values }) => {
    const { database, home, primary } = await grouped([
      ['add', 'A', '--level', 'initiative'],
      ['add', 'B', '--level', 'phase', '--in', 'g1'],
      ['add', 'C', '--level', 'initiative'],
    ]);
    change(database, sql);

    const finding = only((await report(primary, home)).problems);

    expect(finding.code).toBe('group-misfit');
    expect(finding.fix).toBe(fix);

    await follow(primary, home, finding, values);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('add the group a parent lacks before the edit', async () => {
    const { database, home, primary } = await grouped([['add', 'A', '--level', 'initiative']]);
    change(database, "UPDATE task_group SET level = 'phase'");

    const finding = only((await report(primary, home)).problems);

    expect(finding.fix).toBe(
      'Add the missing group with `lif group add NAME --level initiative`, then run `lif group edit app-g1 --in GROUP`, where GROUP is the group added last.',
    );

    for (const words of lifCommands(finding.fix)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- The edit needs the group added first.
      const ran = await lif(
        primary,
        home,
        words.map((word) => (word === 'GROUP' ? 'app-g2' : word)),
      );

      expect(ran.exitCode).toBe(0);
    }

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('add each missing level above a group, one inside the other', async () => {
    const { database, home, primary } = await grouped([['add', 'A', '--level', 'initiative']]);
    await editConfig(primary, (text) =>
      text.replace('groups:\n', 'groups:\n  - { level: program, means: "Bigger." }\n'),
    );
    change(database, "UPDATE task_group SET level = 'phase'");

    const finding = only((await report(primary, home)).problems);

    const commands = lifCommands(finding.fix);

    expect(commands.map((words) => words.join(' '))).toEqual([
      'group add NAME --level program',
      'group add NAME --level initiative --in GROUP',
      'group edit app-g1 --in GROUP',
    ]);

    for (const [index, words] of commands.entries()) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each command needs the one before.
      const ran = await lif(
        primary,
        home,
        words.map((word) => (word === 'GROUP' ? `app-g${index + 1}` : word)),
      );

      expect(ran.exitCode).toBe(0);
    }

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('give a group of an unknown level a level the config defines', async () => {
    const { database, home, primary } = await grouped([['add', 'A', '--level', 'initiative']]);
    change(database, "UPDATE task_group SET level = 'epoch'");

    const finding = only((await report(primary, home)).problems);

    expect(finding.message).toBe('app-g1 is of level epoch, which the config does not define.');
    expect(finding.fix).toBe('Run `lif group edit app-g1 --level initiative`.');

    await follow(primary, home, finding);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('offer to remove a group when the config defines no levels', async () => {
    const { home, primary } = await grouped([['add', 'A', '--level', 'initiative']]);
    await editConfig(primary, (text) => text.replace(LEVELS, 'groups: []'));

    const finding = only((await report(primary, home)).problems);

    await follow(primary, home, finding);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('name the groups to choose from when one level is missing between two', async () => {
    const { database, home, primary } = await grouped([]);
    await editConfig(primary, (text) =>
      text.replace(
        '  - { level: phase,',
        '  - { level: step, means: "Between." }\n  - { level: phase,',
      ),
    );
    for (const argv of [
      ['add', 'A', '--level', 'initiative'],
      ['add', 'B', '--level', 'step', '--in', 'g1'],
      ['add', 'C', '--level', 'phase', '--in', 'g2'],
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Groups are numbered in order.
      await lif(primary, home, ['group', ...argv]);
    }
    change(database, "UPDATE task_group SET level = 'initiative', parent = NULL WHERE number = 2");

    expect(only((await report(primary, home)).problems).fix).toBe(
      'Add the missing group with `lif group add NAME --level step --in GROUP` where GROUP is one of app-g1, app-g2, then run `lif group edit app-g3 --in GROUP`, where GROUP is the group added last.',
    );
  });

  test('point a group at its parent when the level of the parent is gone', async () => {
    const { home, primary } = await grouped([
      ['add', 'A', '--level', 'initiative'],
      ['add', 'B', '--level', 'phase', '--in', 'g1'],
      ['add', 'C', '--level', 'phase', '--in', 'g1'],
    ]);
    await editConfig(primary, (text) => text.replace('level: initiative', 'level: epic'));

    const { problems } = await report(primary, home);
    const wait = 'Give app-g1 a level the config defines first, then run `lif doctor` again.';

    expect(problems.map(({ fix }) => fix)).toEqual([
      'Run `lif group edit app-g1 --level epic`.',
      wait,
      wait,
    ]);

    await lif(primary, home, ['group', 'edit', 'g1', '--level', 'epic']);

    expect(await report(primary, home)).toMatchObject(nothing);

    const tree = await lif(primary, home, ['group', 'show', 'g1', '--format', 'json']);

    expect(JSON.parse(tree.stdout.text)).toMatchObject({
      groups: [{ id: 'app-g2' }, { id: 'app-g3' }],
    });
  });

  test('say that the database is damaged when only the log is', async () => {
    const { database, home, primary } = await clean();
    await lif(primary, home, ['add', 'One']);
    await lif(primary, home, ['note', '1', 'x'.repeat(3000)]);
    const open = new Database(database);
    const { rootpage } = open
      .query<{ rootpage: number }, []>("SELECT rootpage FROM sqlite_schema WHERE name = 'log'")
      .get() ?? { rootpage: 0 };
    open.run('PRAGMA wal_checkpoint(TRUNCATE)');
    open.close();
    const bytes = await readFile(database);
    bytes.fill(0, (rootpage - 1) * 4096, rootpage * 4096);
    await writeFile(database, bytes);

    const finding = only((await report(primary, home)).problems);

    expect(finding.code).toBe('database-unusable');
    expect(finding.message).toStartWith(`The database at ${database} is damaged (`);
    expect(finding.message).not.toContain('***');
    expect(finding.fix).toStartWith('First move every file in that folder');
  });

  test('look in the index of the primary checkout, also from a git hook', async () => {
    const { home, linked, primary } = await clean();
    await runGit(primary, 'add', '-f', '.lif/config.yaml');

    const answer = await report(linked, home, {
      env: { GIT_INDEX_FILE: join(primary, '.git', 'worktrees', 'linked', 'index'), HOME: home },
    });

    expect(codes(answer).problems).toEqual(['tracked-by-git']);
  });

  test('give a command that works in a sparse checkout', async () => {
    const { directory, home, primary } = await clean();
    const config = await readFile(join(directory, 'config.yaml'), 'utf8');
    await runGit(primary, 'add', '-f', '.lif/config.yaml');
    await runGit(primary, 'commit', '-q', '-m', 'track');
    await runGit(primary, 'sparse-checkout', 'set', 'src');
    // Git removed the whole folder, with the files in it that it ignores.
    await mkdir(directory);
    await writeFile(join(directory, '.gitignore'), '*\n');
    await writeFile(join(directory, 'config.yaml'), config);

    const finding = only((await report(primary, home)).problems);
    await runPrinted(primary, finding.fix, 'git -C ');

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test("leave the project's own files out when .lif links to a folder that holds them", async () => {
    const home = await homeWith();
    const root = await temporaryDirectory();
    await runGit(root, 'init', '-q');
    await mkdir(join(root, 'docs'));
    await writeFile(join(root, 'docs', 'readme.md'), 'readme');
    await symlink('docs', join(root, '.lif'));
    await ignoreBoardLink(root);
    await runGit(root, 'add', '-f', '.lif', 'docs');
    await runGit(root, 'commit', '-q', '-m', 'docs and link');
    await lif(root, home, ['init', '--prefix', 'app']);
    await runGit(root, 'add', '-f', 'docs/config.yaml');

    const finding = (await report(root, home)).problems.find(
      ({ code }) => code === 'tracked-by-git',
    );

    expect(finding?.message).toBe(
      'Git already tracks these files of the board: .lif, docs/config.yaml.',
    );

    await runPrinted(root, finding?.fix ?? '', 'git -C ');

    expect(await runGit(root, 'ls-files')).toBe('docs/readme.md\n');
  });

  test('name the file beside the database that lif cannot write', async () => {
    const { database, home, primary } = await clean();
    const open = new Database(database);
    open.run('PRAGMA journal_mode = WAL');
    open.close();
    await writeFile(`${database}-shm`, '');
    await chmod(`${database}-shm`, 0o400);

    const finding = only((await report(primary, home)).problems);

    expect(finding.message).toContain(`${database}-shm`);
    expect(finding.fix).toStartWith('Let lif write that file,');

    await chmod(`${database}-shm`, 0o600);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('keep the nesting when both levels are renamed at once', async () => {
    const { home, primary } = await grouped([
      ['add', 'A', '--level', 'initiative'],
      ['add', 'B', '--level', 'phase', '--in', 'g1'],
    ]);
    await editConfig(primary, (text) =>
      text.replace('level: initiative', 'level: epic').replace('level: phase', 'level: milestone'),
    );

    const [parent, child, ...rest] = (await report(primary, home)).problems;

    expect(rest).toEqual([]);
    expect(parent?.fix).toBe('Run `lif group edit app-g1 --level epic`.');
    expect(child?.message).toBe('app-g2 is of level phase, which the config does not define.');
    expect(child?.fix).toBe(
      'Give app-g1 a level the config defines first, then run `lif doctor` again.',
    );

    await lif(primary, home, ['group', 'edit', 'g1', '--level', 'epic']);

    expect(only((await report(primary, home)).problems).fix).toContain(
      '`lif group edit app-g2 --level milestone --in GROUP` where GROUP is one of app-g1',
    );
  });

  test('give a command that takes a name with a leading colon as it is', async () => {
    const home = await homeWith();
    const root = await temporaryDirectory();
    await runGit(root, 'init', '-q');
    await mkdir(join(root, ':docs'));
    await mkdir(join(root, 'docs'));
    await writeFile(join(root, 'docs', 'config.yaml'), "the project's own");
    await symlink(':docs', join(root, '.lif'));
    await ignoreBoardLink(root);
    await lif(root, home, ['init', '--prefix', 'app']);
    await runGit(root, '--literal-pathspecs', 'add', '-f', 'docs/config.yaml', ':docs/config.yaml');

    const finding = only((await report(root, home)).problems);
    await runPrinted(root, finding.fix, 'git -C ');

    expect(await runGit(root, 'ls-files')).toBe('docs/config.yaml\n');
  });

  test('say that git can see the board', async () => {
    const { directory, home, primary } = await clean();
    await writeFile(join(directory, '.gitignore'), '*\n!config.yaml\n');

    const finding = only((await report(primary, home)).problems);

    expect(finding.code).toBe('visible-to-git');
    expect(finding.fix).toBe(
      `Add a last line that holds only * to ${join(directory, '.gitignore')}.`,
    );

    await writeFile(join(directory, '.gitignore'), '*\n!config.yaml\n*\n');

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('say that git can see a link at .lif, before and after it is staged', async () => {
    const { directory, home, linked, primary } = await clean();
    await rename(directory, join(primary, '..', 'elsewhere'));
    await symlink('../elsewhere', directory);

    const seen = only((await report(linked, home)).problems);

    expect(seen.code).toBe('visible-to-git');
    expect(seen.message).toStartWith(`Git can see ${directory}, which is a symbolic link,`);
    expect(seen.fix).toContain(
      `Add a line that holds only /.lif to ${join(primary, '.git', 'info', 'exclude')}.`,
    );

    await runGit(primary, 'add', '.');
    const staged = await report(linked, home);

    expect(codes(staged).problems).toEqual(['visible-to-git', 'tracked-by-git']);

    await runPrinted(linked, staged.problems[1]?.fix ?? '', 'git -C ');

    expect(codes(await report(linked, home)).problems).toEqual(['visible-to-git']);

    await ignoreBoardLink(primary);

    expect(await report(linked, home)).toMatchObject(nothing);
  });

  test('give a command that acts here in a shell that points git elsewhere', async () => {
    const { home, primary } = await clean();
    const other = await clean();
    await runGit(primary, 'add', '-f', '.lif/config.yaml');
    await runGit(other.primary, 'add', '-f', '.lif/config.yaml');
    const env = pointingGitAt(other.primary);

    const finding = only((await report(primary, home, { env: { ...env, HOME: home } })).problems);
    await runPrinted(primary, finding.fix, 'env ', env);

    expect(await runGit(primary, 'ls-files')).toBe('');
    expect(await runGit(other.primary, 'ls-files')).toBe('.lif/config.yaml\n');
  });

  test('say that git tracks files of the board, and the command keeps them', async () => {
    const { directory, home, linked, primary } = await clean();
    await runGit(primary, 'add', '-f', '.lif/config.yaml');
    await runGit(primary, 'commit', '-q', '-m', 'track');
    await editConfig(primary, (text) => `${text}# edited\n`);
    await runGit(primary, 'add', '-f', '.lif/config.yaml');
    await editConfig(primary, (text) => `${text}# again\n`);

    const finding = only((await report(linked, home)).problems);

    expect(finding.code).toBe('tracked-by-git');
    expect(finding.message).toBe('Git already tracks these files of the board: .lif/config.yaml.');

    // The staged version is neither the file nor the last commit, so git refuses to drop it.
    await expect(runPrinted(linked, finding.fix, 'git -C ')).rejects.toThrow();

    const staged = await runGit(primary, 'show', ':.lif/config.yaml');

    expect(staged).toContain('# edited');
    expect(staged).not.toContain('# again');
    expect(finding.fix).toContain(
      'save what you need from it, then run the command again with `-f`.',
    );

    await runPrinted(linked, finding.fix.replace(' rm -r ', ' rm -r -f '), 'git -C ');

    expect(await report(linked, home)).toMatchObject(nothing);
    expect((await stat(join(directory, 'config.yaml'))).isFile()).toBe(true);
  });
});

describe('advice', () => {
  test('alone ends the run with 0', async () => {
    const { home, primary } = await clean('claude', 'codex');
    await lif(primary, home, ['hooks', 'uninstall']);

    const answer = await report(primary, home);

    expect(answer.exitCode).toBe(0);
    expect(answer.advice.map(({ message }) => message)).toEqual([
      "Claude Code has no lif hook, so new sessions are not taught this project's rules.",
      "Codex has no lif hook, so new sessions are not taught this project's rules.",
    ]);
  });

  test('names a missing hook, and the command adds it', async () => {
    const { home, primary } = await clean();
    await lif(primary, home, ['hooks', 'uninstall']);

    const finding = only((await report(primary, home)).advice);

    await follow(primary, home, finding);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('names an outdated hook, and the command brings it up to date', async () => {
    const { home, primary } = await clean();
    await lif(primary, home, ['hooks', 'uninstall']);
    await lif(primary, home, ['hooks', 'install'], {
      program: ['/loom-test/old-runtime', '/loom-test/app.js'],
    });

    const finding = only((await report(primary, home)).advice);

    expect(finding.code).toBe('hook-outdated');

    await follow(primary, home, finding);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('names a hook edited by hand, and says where to remove it', async () => {
    const { home, primary } = await clean();
    const file = join(home, '.claude', 'settings.json');
    const settings = await readFile(file, 'utf8');
    await writeFile(file, settings.replace('--hook', '--hook --mine'));

    const finding = only((await report(primary, home)).advice);

    expect(finding.code).toBe('hook-modified');
    expect(finding.fix).toContain(`Remove it from ${file}, then run`);

    await writeFile(file, '{}\n');
    await follow(primary, home, finding);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('reminds that Codex needs the hook approved, when Codex has it', async () => {
    const { home, primary } = await clean('claude', 'codex');

    const finding = only((await report(primary, home)).advice);

    expect(finding.code).toBe('hook-approval');
    expect(finding.message).toContain('lif cannot check');
  });

  test('says why the state of the hook cannot be read', async () => {
    const { home, primary } = await clean();
    const file = join(home, '.claude', 'settings.json');
    const settings = await readFile(file, 'utf8');
    await writeFile(file, '{ not json');

    const finding = only((await report(primary, home)).advice);

    expect(finding.code).toBe('hook-unknown');
    expect(finding.fix).toContain(`${file} is not valid JSON`);

    await writeFile(file, settings);

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('says nothing about an agent that had the hook and is gone', async () => {
    const { home, primary } = await clean();
    await rename(join(home, '.claude'), join(home, 'moved'));

    expect(codes(await report(primary, home))).toEqual(nothing);
  });

  test('says nothing about the hook on Windows', async () => {
    const { home, primary } = await clean();
    await lif(primary, home, ['hooks', 'uninstall']);

    expect(await report(primary, home, { platform: 'win32' })).toMatchObject(nothing);
  });

  test.each([{ kept: false }, { kept: true }])(
    'names a database left in .lif/, also when kept there: $kept',
    async ({ kept }) => {
      const { home, root } = await leftBehind();
      if (kept) {
        await writeFile(join(root, '.lif', 'keep-database-here'), '');
      }

      const finding = only((await report(root, home)).advice);

      expect(finding.code).toBe('database-left-behind');
      expect(await Bun.file(join(root, '.git', 'lif', 'lif.db')).exists()).toBe(false);

      await follow(root, home, finding);

      expect(await report(root, home)).toMatchObject(nothing);
    },
  );

  test('says how to link a checkout whose database lif init cannot relocate', async () => {
    const home = await homeWith();
    const { gitDirectory, linked, primary } = await separateGitDirectory();
    await runGit(primary, 'config', 'core.worktree', primary);
    await lif(primary, home, ['init', '--prefix', 'app']);
    await rm(join(primary, '.git'));
    await lif(primary, home, ['add', 'Where git does not look']);

    const finding = only((await report(linked, home)).advice);

    expect(finding.code).toBe('database-left-behind');

    await runPrinted(linked, finding.fix, 'printf ');

    expect(await Bun.file(join(primary, '.git')).text()).toBe(`gitdir: ${gitDirectory}\n`);

    await follow(linked, home, only((await report(linked, home)).advice));

    expect(await report(linked, home)).toMatchObject(nothing);
  });

  test('says that the direction is shortened', async () => {
    const { home, primary } = await clean();
    await lif(primary, home, ['direction', 'x'.repeat(9000)]);

    const finding = only((await report(primary, home)).advice);

    expect(finding.code).toBe('direction-shortened');

    await follow(primary, home, finding, { TEXT: 'Short' });

    expect(await report(primary, home)).toMatchObject(nothing);
  });

  test('says that the rules alone are too long, and not also the direction', async () => {
    const { home, primary } = await clean();
    await lif(primary, home, ['direction', 'x'.repeat(9000)]);
    const file = join(primary, '.lif', 'config.yaml');
    await editConfig(primary, (text) => text.replace('Accepted.', 'm'.repeat(9000)));

    const finding = only((await report(primary, home)).advice);

    expect(finding.code).toBe('rules-too-long');
    expect(finding.fix).toContain(file);

    await editConfig(primary, (text) => text.replace('m'.repeat(9000), 'Accepted.'));

    expect(codes(await report(primary, home)).advice).toEqual(['direction-shortened']);
  });

  test('names an ignore file that was set aside, but not a copy of lif itself', async () => {
    const { directory, home, primary } = await clean();
    const aside = join(directory, `.gitignore.${crypto.randomUUID()}`);
    await writeFile(aside, 'mine\n');
    await writeFile(join(directory, `.gitignore.${crypto.randomUUID()}`), '*\n');

    const finding = only((await report(primary, home)).advice);

    expect(finding.code).toBe('leftover-ignore-file');
    expect(finding.message).toContain(aside);
    expect(finding.fix).toContain(join(directory, '.gitignore'));

    await writeFile(join(directory, '.gitignore'), 'mine\n*\n');
    await rm(aside);

    expect(await report(primary, home)).toMatchObject(nothing);
  });
});

test('a folder where the database belongs is a problem', async () => {
  const { database, home, primary } = await clean();
  await rm(database);
  await mkdir(database);

  const answer = await report(primary, home);

  expect(only(answer.problems).code).toBe('database-unusable');
});

describe('an empty database', () => {
  test('is a problem, and no file changes', async () => {
    const { database, home, primary } = await clean();
    await writeFile(database, '');
    await writeFile(`${database}-wal`, 'the only copy of recent tasks');
    const before = await snapshot(join(database, '..'));

    const answer = await report(primary, home);

    const finding = only(answer.problems);

    expect(finding.code).toBe('database-unusable');
    expect(finding.message).toBe(`The database at ${database} is damaged (it is empty).`);
    expect(finding.fix).toStartWith('First move every file in that folder');
    expect(answer.exitCode).toBe(1);
    expect(await snapshot(join(database, '..'))).toEqual(before);
  });
});

test('text from the board cannot restyle or move what is printed', async () => {
  const { database, home, primary } = await clean();
  await lif(primary, home, ['add', 'One']);
  setState(database, 1, '{red}\u001b[2J');

  const mock = await lif(primary, home, ['doctor']);

  expect(mock.stdout.text).toContain(String.raw`is in state {red}\u001b[2J,`);
});

test('a second database is a problem beside the others', async () => {
  const { beside, home: shared, primary } = await secondDatabase();
  const home = await homeWith('claude');
  setState(shared, 1, 'checking');
  await age(shared);

  const { advice, exitCode, problems } = await report(primary, home);

  expect(exitCode).toBe(1);
  expect(problems.map(({ code }) => code)).toEqual(['two-databases', 'unknown-state']);
  expect(advice.map(({ code }) => code)).toEqual(['hook-missing']);
  expect(problems[0]?.message).toContain(beside);
  expect(problems[0]?.message).toContain(shared);
  expect(problems[0]?.fix).toContain('`git config core.worktree ');
});
