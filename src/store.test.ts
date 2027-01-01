import { Database } from 'bun:sqlite';
import type { SQLQueryBindings } from 'bun:sqlite';
import { describe, expect, spyOn, test } from 'bun:test';
import {
  chmod,
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { Application } from '@loomcli/core';

import type { Board } from './board';
import { MIGRATIONS } from './migrations';
import { refuseSplitBoard } from './refusals';
import {
  copyTo,
  DatabaseError,
  offerRelocation,
  openStore,
  relocateDatabase,
  write,
} from './store';
import { countTasks } from './task-count';
import {
  age,
  boardLeftBehind,
  boardWithWorktree,
  mockIn,
  onTerminal,
  runGit,
  runLif,
  runPrinted,
  snapshot,
  temporaryDirectory,
  titles,
  withoutCounting,
} from './testing';

const boardIn = async (): Promise<Board> => {
  const root = await temporaryDirectory();
  const directory = join(root, '.lif');
  await mkdir(directory);
  const database = join(root, 'store', 'lif.db');
  return { database, databaseHome: database, directory, exists: true };
};

const versionOf = (path: string): number => {
  const database = new Database(path);
  const row = database.query<{ user_version: number }, []>('PRAGMA user_version').get();
  database.close();
  return row?.user_version ?? 0;
};

describe('the store', () => {
  test('creates the database and its folder, at the version of the last migration', async () => {
    const board = await boardIn();

    const database = await openStore(board);
    database.close();

    expect(versionOf(board.database)).toBe(MIGRATIONS.length);
  });

  test('adds the log to a database at version 1, and keeps its tasks', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    const old = new Database(board.database, { create: true });
    old.run(MIGRATIONS[0] ?? '');
    old.run(
      "INSERT INTO task (title, state, position, created_at) VALUES ('Kept', 'todo', 1, '2026-01-01T00:00:00.000Z')",
    );
    old.run('PRAGMA user_version = 1');
    old.close();

    const database = await openStore(board);
    const tasks = database.query('SELECT title FROM task').all();
    const schema = database
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE tbl_name = 'log'")
      .all();
    database.close();

    expect(tasks).toEqual([{ title: 'Kept' }]);
    expect(schema.map(({ name }) => name)).toEqual(['log', 'log_task_entry']);
    expect(versionOf(board.database)).toBe(MIGRATIONS.length);
  });

  test('adds the tags to a database at version 2, and keeps its tasks and log', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    const old = new Database(board.database, { create: true });
    old.run(MIGRATIONS[0] ?? '');
    old.run(MIGRATIONS[1] ?? '');
    old.run(
      "INSERT INTO task (title, state, position, created_at) VALUES ('Kept', 'todo', 1, '2026-01-01T00:00:00.000Z')",
    );
    old.run("INSERT INTO log (task, at, note) VALUES (1, '2026-01-02T00:00:00.000Z', 'Noted')");
    old.run('PRAGMA user_version = 2');
    old.close();

    const database = await openStore(board);
    const tasks = database.query('SELECT title FROM task').all();
    const log = database.query('SELECT note FROM log').all();
    const tags = database.query('SELECT task, name FROM tag').all();
    database.close();

    expect(tasks).toEqual([{ title: 'Kept' }]);
    expect(log).toEqual([{ note: 'Noted' }]);
    expect(tags).toEqual([]);
    expect(versionOf(board.database)).toBe(MIGRATIONS.length);
  });

  test('adds the groups to a database at version 3, and keeps its tasks, log, and tags', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    const old = new Database(board.database, { create: true });
    for (const migration of MIGRATIONS.slice(0, 3)) {
      old.run(migration);
    }
    old.run(
      "INSERT INTO task (title, state, position, created_at) VALUES ('Kept', 'todo', 1, '2026-01-01T00:00:00.000Z')",
    );
    old.run("INSERT INTO log (task, at, note) VALUES (1, '2026-01-02T00:00:00.000Z', 'Noted')");
    old.run("INSERT INTO tag (task, name) VALUES (1, 'bug')");
    old.run('PRAGMA user_version = 3');
    old.close();

    const database = await openStore(board);
    const tasks = database.query('SELECT title, group_number FROM task').all();
    const log = database.query('SELECT note FROM log').all();
    const tags = database.query('SELECT name FROM tag').all();
    const groups = database.query('SELECT * FROM task_group').all();
    database.close();

    expect(tasks).toEqual([{ group_number: null, title: 'Kept' }]);
    expect(log).toEqual([{ note: 'Noted' }]);
    expect(tags).toEqual([{ name: 'bug' }]);
    expect(groups).toEqual([]);
  });

  test('adds direction to a database at version 4, and keeps its groups', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    const old = new Database(board.database, { create: true });
    for (const migration of MIGRATIONS.slice(0, 4)) {
      old.run(migration);
    }
    old.run("INSERT INTO task_group (name, level) VALUES ('Kept', 'phase')");
    old.run('PRAGMA user_version = 4');
    old.close();

    const database = await openStore(board);
    const groups = database.query('SELECT name, direction FROM task_group').all();
    const project = database.query('SELECT * FROM project_direction').all();
    database.close();

    expect(groups).toEqual([{ direction: null, name: 'Kept' }]);
    expect(project).toEqual([]);
  });

  test('adds dependencies to a database at version 5, and keeps its tasks', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    const old = new Database(board.database, { create: true });
    for (const migration of MIGRATIONS.slice(0, 5)) {
      old.run(migration);
    }
    old.run(
      "INSERT INTO task (title, state, position, created_at) VALUES ('Kept', 'todo', 1, '2026-01-01T00:00:00.000Z')",
    );
    old.run('PRAGMA user_version = 5');
    old.close();

    const database = await openStore(board);
    const tasks = database.query('SELECT title FROM task').all();
    const pairs = database.query('SELECT * FROM dependency').all();
    database.close();

    expect(tasks).toEqual([{ title: 'Kept' }]);
    expect(pairs).toEqual([]);
    expect(versionOf(board.database)).toBe(MIGRATIONS.length);
  });

  test('changes nothing when it opens a database again', async () => {
    const board = await boardIn();
    const first = await openStore(board);
    first.close();
    // SQLite's shared-memory file changes on every open, so only the database is compared.
    const databaseFile = async () => {
      const files = await snapshot(dirname(board.database));
      return files.filter((file) => file.startsWith('lif.db '));
    };
    const before = await databaseFile();

    const second = await openStore(board);
    second.close();

    expect(before).toHaveLength(1);
    expect(await databaseFile()).toEqual(before);
  });

  test('refuses a database that a newer lif wrote', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    const database = new Database(board.database, { create: true });
    database.run('PRAGMA user_version = 99');
    database.close();

    await expect(openStore(board)).rejects.toThrow('written by a newer lif');
    expect(versionOf(board.database)).toBe(99);
  });

  test('names the path when the database folder cannot be written', async () => {
    const board = await boardIn();
    const folder = dirname(board.database);
    await mkdir(folder);
    await chmod(folder, 0o500);

    try {
      await expect(openStore(board)).rejects.toThrow(board.database);
      await expect(openStore(board)).rejects.toThrow(`Let lif write the folder ${folder}`);
    } finally {
      await chmod(folder, 0o700);
    }
  });

  test('names the path when the database folder cannot be made', async () => {
    const board = await boardIn();
    const parent = dirname(dirname(board.database));
    await chmod(parent, 0o500);

    try {
      await expect(openStore(board)).rejects.toThrow(board.database);
    } finally {
      await chmod(parent, 0o700);
    }
  });

  test('names the path when a write fails', async () => {
    const root = await temporaryDirectory();
    await runLif(root, ['init', '--prefix', 'lif']);
    await runLif(root, ['add', 'First']);
    const file = join(root, '.lif', 'lif.db');
    await chmod(file, 0o400);

    const mock = await runLif(root, ['add', 'Second']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(file);
    expect(mock.stderr.text).not.toContain('Something went wrong');
  });
});

/** A board with one task whose database file is then spoiled by `spoil`. */
const spoiled = async (spoil: (file: string) => Promise<void>) => {
  const root = await temporaryDirectory();
  await runLif(root, ['init', '--prefix', 'lif']);
  await runLif(root, ['add', 'First']);
  const file = join(root, '.lif', 'lif.db');
  const database = new Database(file);
  database.run('PRAGMA journal_mode = DELETE');
  database.close();
  await spoil(file);
  return { file, root };
};

/** Keeps the first page, which holds the schema, and spoils every other one. */
const spoilPages = async (file: string) => {
  const bytes = await readFile(file);
  await writeFile(file, bytes.fill(255, 4096));
};

/** Puts a database with no tables in its place. */
const dropTables = async (file: string) => {
  await rm(file);
  const database = new Database(file, { create: true });
  database.run(`PRAGMA user_version = ${MIGRATIONS.length}`);
  database.close();
};

describe('a damaged database', () => {
  test.each(
    [
      ['list'],
      ['show', '1'],
      ['tags'],
      ['next'],
      ['tree'],
      ['direction'],
      ['group', 'show', 'g1'],
    ].flatMap((argv) => [
      { argv, spoil: spoilPages },
      { argv, spoil: dropTables },
    ]),
  )('is named by lif $argv after $spoil.name', async ({ argv, spoil }) => {
    const { file, root } = await spoiled(spoil);

    const mock = await runLif(root, argv);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${file} is damaged`);
    expect(mock.stderr.text).not.toContain('Let lif write the folder');
  });

  test('is named by a write, and when the file is no database at all', async () => {
    const pages = await spoiled(spoilPages);
    const text = await spoiled((file) =>
      writeFile(file, 'not a database, but long enough to read'.repeat(9)),
    );

    const written = await runLif(pages.root, ['add', 'Second']);
    const read = await runLif(text.root, ['list']);

    expect(written.stderr.text).toContain(`${pages.file} is damaged (SQLITE_CORRUPT`);
    expect(read.stderr.text).toContain(`${text.file} is damaged (SQLITE_NOTADB`);
  });
});

/** Cuts the database to nothing, beside files that hold what SQLite has not yet put in it. */
const empty = async (file: string) => {
  await writeFile(file, '');
  await writeFile(`${file}-wal`, 'the only copy of recent tasks');
  await writeFile(`${file}-shm`, 'its index');
};

const EMPTY =
  'is damaged (it is empty). First move every file in that folder whose name starts with lif.db elsewhere.';

describe('an empty database', () => {
  test.each([[['list']], [['add', 'Second']], [['show', '1']], [['guide']]])(
    'stops lif %p, and no file changes',
    async (argv) => {
      const { file, root } = await spoiled(empty);
      const before = await snapshot(dirname(file));

      const mock = await runLif(root, argv);

      expect(mock.exitCode).toBe(1);
      expect(mock.stderr.text).toContain(`The database at ${file} ${EMPTY}`);
      expect(await snapshot(dirname(file))).toEqual(before);
    },
  );

  test('is a database failure', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    await empty(board.database);

    const failed = openStore(board);

    await expect(failed).rejects.toBeInstanceOf(DatabaseError);
    expect(await readFile(`${board.database}-wal`, 'utf8')).toBe('the only copy of recent tasks');
  });

  test.each([
    ['list', {}],
    ['list', onTerminal()],
    ['init', {}],
    ['init', onTerminal()],
  ])('left behind stops lif %s, which neither asks nor relocates it', async (command, fields) => {
    const { from, root, to } = await boardLeftBehind();
    await empty(from);
    const before = await snapshot(dirname(from));

    const mock = await runLif(root, [command], fields);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`The database at ${from} ${EMPTY}`);
    expect(mock.stderr.text).not.toContain('Relocate');
    expect(mock.stderr.text).not.toContain('relocate');
    expect(await snapshot(dirname(from))).toEqual(before);
    await expect(readdir(dirname(to))).rejects.toThrow();
  });

  test('left behind stops lif when only the log is where the database belongs', async () => {
    const { root, to } = await boardLeftBehind();
    await mkdir(dirname(to));
    await writeFile(`${to}-wal`, 'the only copy of recent tasks');
    const before = await snapshot(root);

    const listed = await runLif(root, ['list']);
    const checked = await runLif(root, ['doctor']);

    expect(listed.exitCode).toBe(1);
    expect(listed.stderr.text).toContain(`${to} is missing, but its log is still there`);
    expect(checked.stdout.text).toContain(`${to} is missing, but its log is still there`);
    expect(await snapshot(root)).toEqual(before);
  });

  test('is not made by a relocation beside the log of another database', async () => {
    const paths = await boardLeftBehind();
    await mkdir(dirname(paths.to));
    await writeFile(`${paths.to}-wal`, 'the only copy of recent tasks');
    const before = await snapshot(paths.root);

    await expect(relocateDatabase(leftBehind(paths))).rejects.toThrow('its log is still there');

    expect(await snapshot(paths.root)).toEqual(before);
  });

  test('is not relocated when it is emptied after the question', async () => {
    const paths = await boardLeftBehind();
    await empty(paths.from);
    const before = await snapshot(dirname(paths.from));

    await expect(relocateDatabase(leftBehind(paths))).rejects.toBeInstanceOf(DatabaseError);

    expect(await snapshot(dirname(paths.from))).toEqual(before);
    await expect(readdir(dirname(paths.to))).rejects.toThrow();
  });
});

/** The files beside the database but those of SQLite, which it keeps there on macOS. */
const otherNames = async ({ database }: Board): Promise<string[]> => {
  const names = await readdir(dirname(database));
  return names.filter((name) => !/^lif\.db(?:-wal|-shm)?$/.test(name));
};

describe('a new database', () => {
  test('is whole when it gets its name, and leaves no other file', async () => {
    const board = await boardIn();

    const database = await openStore(board);
    database.close();

    expect(await otherNames(board)).toEqual([]);
    expect(versionOf(board.database)).toBe(MIGRATIONS.length);
  });

  test('is not made beside the log of one that is missing, and no file changes', async () => {
    const { file, root } = await spoiled(async (path) => {
      await writeFile(`${path}-wal`, 'the only copy of recent tasks');
      await rm(path);
    });
    const before = await snapshot(dirname(file));

    const listed = await runLif(root, ['list']);
    const checked = await runLif(root, ['doctor']);

    expect(listed.exitCode).toBe(1);
    expect(listed.stderr.text).toContain(`${file} is missing, but its log is still there`);
    expect(checked.stdout.text).toContain('is missing, but its log is still there');
    expect(await snapshot(dirname(file))).toEqual(before);
  });

  test('that still has the name it was made under loses it before it is opened', async () => {
    const board = await boardIn();
    const made = await openStore(board);
    made.close();
    const other = `${board.database}.${crypto.randomUUID()}`;
    await link(board.database, other);
    const kept = `${board.database}.backup`;
    await writeFile(kept, 'a copy');

    const database = await openStore(board);
    database.close();

    expect(await otherNames(board)).toEqual(['lif.db.backup']);
  });

  test('leaves alone another name that a person gave the database', async () => {
    const board = await boardIn();
    const made = await openStore(board);
    made.close();
    await link(board.database, `${board.database}.before-cleanup`);

    const database = await openStore(board);
    database.close();

    expect(await otherNames(board)).toEqual(['lif.db.before-cleanup']);
  });

  test('is made where a link leads that nothing is at yet', async () => {
    const { primary } = await boardWithWorktree();
    const home = join(primary, '.git', 'lif');
    const elsewhere = await temporaryDirectory();
    await mkdir(home);
    await symlink(join(elsewhere, 'lif.db'), join(home, 'lif.db'));

    await runLif(primary, ['add', 'One']);

    expect(await titles(primary)).toEqual(['One']);
    expect(await Bun.file(join(elsewhere, 'lif.db')).exists()).toBe(true);
  });

  test('takes both of two first commands run together', async () => {
    const main = join(import.meta.dir, 'main.ts');
    const add = async (root: string, title: string) => {
      const ran = Bun.spawn([process.execPath, '--no-env-file', main, 'add', title], {
        cwd: root,
        env: { GIT_CEILING_DIRECTORIES: dirname(root), HOME: root, PATH: process.env.PATH },
        stderr: 'pipe',
        stdout: 'ignore',
      });
      return { code: await ran.exited, stderr: await new Response(ran.stderr).text() };
    };

    const round = async () => {
      const root = await temporaryDirectory();
      await runLif(root, ['init', '--prefix', 'lif']);

      const runs = await Promise.all([add(root, 'One'), add(root, 'Two')]);

      expect(runs).toEqual([
        { code: 0, stderr: '' },
        { code: 0, stderr: '' },
      ]);
      expect((await titles(root)).toSorted()).toEqual(['One', 'Two']);
    };

    await Promise.all(Array.from({ length: 10 }, round));
  }, 30_000);
});

/** The `Board` of a left-behind database, as the resolver answers it. */
const leftBehind = ({ from, root, to }: { from: string; root: string; to: string }): Board => ({
  database: from,
  databaseHome: to,
  directory: join(root, '.lif'),
  exists: true,
});

const databaseFiles = async (folder: string): Promise<string[]> => {
  const names = await readdir(folder);
  return names.filter((name) => name.startsWith('lif.db')).toSorted();
};

describe('a database left behind, off a terminal', () => {
  test('stays in use, with a warning on stderr that names it and lif init', async () => {
    const { from, root, to } = await boardLeftBehind();

    const listed = await runLif(root, ['list', '--format', 'json']);

    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout.text)).toMatchObject([{ title: 'Made outside git' }]);
    expect(listed.stderr.text).toContain(from);
    expect(listed.stderr.text).toContain('`lif init`');
    await expect(readdir(dirname(to))).rejects.toThrow();

    await runLif(root, ['add', 'Second']);

    expect(await titles(root)).toEqual(['Made outside git', 'Second']);
    await expect(readdir(dirname(to))).rejects.toThrow();
  });

  test('says what relocates it when it cannot be written', async () => {
    const { from, root } = await boardLeftBehind();
    await chmod(from, 0o400);

    const mock = await runLif(root, ['add', 'Second']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('still in the primary checkout');
    expect(mock.stderr.text).toContain('`lif init`');
    expect(mock.stderr.text).not.toContain('Something went wrong');
  });

  test('without tasks is passed over when a database is also where it belongs', async () => {
    const { from, root, to } = await boardLeftBehind();
    const emptied = new Database(from);
    emptied.run('DELETE FROM log');
    emptied.run('DELETE FROM task');
    emptied.close();
    await mkdir(dirname(to));
    const started = new Database(to, { create: true });
    started.run('PRAGMA journal_mode = WAL');
    started.close();

    const listed = await runLif(root, ['list', '--format', 'json']);

    expect(listed.stderr.text).toBe('');
    expect(JSON.parse(listed.stdout.text)).toEqual([]);
  });
});

describe('a database left behind, at a terminal', () => {
  test('is relocated on yes, the default, and the command then runs', async () => {
    const { from, marker, root, to } = await boardLeftBehind();

    const mock = await runLif(root, ['list'], onTerminal('\r'));

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toContain('Relocate the database now?');
    expect(mock.stderr.text).toContain(from);
    expect(mock.stdout.text).toContain('Made outside git');
    expect(await databaseFiles(dirname(to))).toContain('lif.db');
    expect(await databaseFiles(dirname(from))).toEqual([]);
    await expect(readFile(marker)).rejects.toThrow();
  });

  test('is left on no, and lif neither asks nor warns again', async () => {
    const { marker, root, to } = await boardLeftBehind();

    const first = await runLif(root, ['list'], onTerminal('n\r'));

    expect(first.exitCode).toBe(0);
    expect(first.stdout.text).toContain('Made outside git');
    expect(first.stderr.text).toContain('will not ask again');
    expect(await readFile(marker, 'utf8')).toBe('');
    await expect(readdir(dirname(to))).rejects.toThrow();

    const second = await runLif(root, ['list'], onTerminal());
    const third = await runLif(root, ['list']);

    expect(second.stderr.text).toBe('');
    expect(second.stdout.text).toContain('Made outside git');
    expect(third.stderr.text).toBe('');
  });
});

describe('relocating a database', () => {
  test('keeps every task, their numbers, and the next number', async () => {
    const { root } = await boardLeftBehind();
    await runLif(root, ['add', 'Second']);
    const before = await runLif(root, ['list', '--format', 'json']);

    await runLif(root, ['init']);
    const after = await runLif(root, ['list', '--format', 'json']);
    const added = await runLif(root, ['add', 'Third']);

    expect(after.stdout.text).toBe(before.stdout.text);
    expect(added.stdout.text).toBe('Created lif-3\n');
  });

  test('retires the old database, so an earlier connection cannot write it', async () => {
    const paths = await boardLeftBehind();
    // Another name for the old file, to read what relocating left in it.
    const kept = join(paths.root, 'kept.db');
    await link(paths.from, kept);
    // Opened before, and not read: a connection that has read blocks the relocation.
    const earlier = new Database(paths.from);

    try {
      await relocateDatabase(leftBehind(paths));

      expect(() =>
        earlier.run(
          "INSERT INTO task (title, state, position, created_at) VALUES ('Lost', 'todo', 9, '')",
        ),
      ).toThrow();
    } finally {
      earlier.close();
    }

    expect(versionOf(kept)).toBe(2_147_483_647);

    const retired = new Database(kept);

    expect(retired.query("SELECT name FROM sqlite_schema WHERE name = 'task'").all()).toEqual([]);

    retired.close();

    expect(await titles(paths.root)).toEqual(['Made outside git']);
  });

  test('gives up on a database that another connection is using, and leaves it', async () => {
    const paths = await boardLeftBehind();
    const user = new Database(paths.from);
    user.query('SELECT * FROM task').all();

    try {
      await expect(relocateDatabase(leftBehind(paths))).rejects.toThrow(paths.to);
    } finally {
      user.close();
    }

    expect(await titles(paths.root)).toEqual(['Made outside git']);
    expect(await databaseFiles(dirname(paths.to))).toEqual([]);
  }, 15_000);

  test('refuses a write to the old database once one is where it belongs', async () => {
    const paths = await boardLeftBehind();
    const waiting = await openStore(leftBehind(paths));
    // A relocation that was killed after it put the copy in place and before it retired the old
    // database.
    await mkdir(dirname(paths.to));
    await copyFile(paths.from, paths.to);

    try {
      expect(() =>
        write(waiting, () =>
          waiting.run(
            "INSERT INTO task (title, state, position, created_at) VALUES ('Lost', 'todo', 9, '')",
          ),
        ),
      ).toThrow('was relocated while this command ran');
      expect(waiting.query('SELECT title FROM task').all()).toEqual([
        { title: 'Made outside git' },
      ]);
    } finally {
      waiting.close();
    }
  });

  test('copies nothing over a database that is already relocated', async () => {
    const paths = await boardLeftBehind();
    await mkdir(dirname(paths.to));
    await writeFile(paths.to, 'another run');

    expect(await relocateDatabase(leftBehind(paths))).toBe('already-relocated');

    expect(await readFile(paths.to, 'utf8')).toBe('another run');
    expect(versionOf(paths.from)).toBe(MIGRATIONS.length);
  });

  test('answers that it is already relocated when the old database is gone', async () => {
    const paths = await boardLeftBehind();
    await relocateDatabase(leftBehind(paths));

    expect(await relocateDatabase(leftBehind(paths))).toBe('already-relocated');
    await expect(openStore(leftBehind(paths))).rejects.toThrow('relocated while this command ran');
    expect(await databaseFiles(dirname(paths.from))).toEqual([]);
  });

  test('refuses a retired database, saying to run the command again', async () => {
    const board = await boardIn();
    await mkdir(dirname(board.database));
    const database = new Database(board.database, { create: true });
    database.run('PRAGMA user_version = 2147483647');
    database.close();

    await expect(openStore(board)).rejects.toThrow('relocated while this command ran');
  });

  test.each(['made', 'written'])(
    'leaves the database usable when the new folder cannot be %s',
    async (what) => {
      const paths = await boardLeftBehind();
      if (what === 'written') {
        await mkdir(dirname(paths.to));
      }
      const locked = what === 'written' ? dirname(paths.to) : join(paths.root, '.git');
      await chmod(locked, 0o500);

      try {
        const failed = relocateDatabase(leftBehind(paths));

        await expect(failed).rejects.toThrow(paths.from);
        await expect(relocateDatabase(leftBehind(paths))).rejects.toThrow(paths.to);
      } finally {
        await chmod(locked, 0o700);
      }

      expect(versionOf(paths.from)).toBe(MIGRATIONS.length);
      expect(await titles(paths.root)).toEqual(['Made outside git']);
    },
  );
});

/** A left-behind database with one task, and another where it belongs that has no tasks. */
const bothDatabases = async () => {
  const paths = await boardLeftBehind();
  await mkdir(dirname(paths.to));
  const started = new Database(paths.to, { create: true });
  started.run('PRAGMA journal_mode = WAL');
  started.close();
  await age(paths.to);
  return paths;
};

/** Leaves `file` whole, with its log merged into it and no other file beside it. */
const settled = (file: string): Uint8Array => {
  const database = new Database(file);
  const bytes = database.serialize();
  database.close();
  return bytes;
};

/** Puts `bytes` in place of the database at `file` and the files beside it. */
const replaceDatabase = async (file: string, bytes: Uint8Array | string) => {
  await Promise.all(['', '-wal', '-shm'].map((part) => rm(`${file}${part}`, { force: true })));
  await writeFile(file, bytes);
};

describe('a second database, in the board directory', () => {
  test('is read without a change beside it, also in a folder that cannot be written', async () => {
    const { from, root } = await bothDatabases();
    // The task is in the log alone, as a killed command leaves it.
    const killed = Bun.spawn(
      [
        process.execPath,
        '-e',
        `const { Database } = require('bun:sqlite');
         const database = new Database(${JSON.stringify(from)});
         database.run('DELETE FROM log');
         database.run('DELETE FROM task');
         database.run('PRAGMA wal_checkpoint(TRUNCATE)');
         database.run("INSERT INTO task (title, state, position, created_at) VALUES ('Logged', 'todo', 1, '')");
         process.kill(process.pid, 'SIGKILL');`,
      ],
      { stderr: 'inherit' },
    );
    await killed.exited;
    // SQLite would have to make the index again, which it cannot do here.
    await rm(`${from}-shm`);
    const before = await snapshot(root);
    await chmod(dirname(from), 0o500);

    const mock = await runLif(root, ['list']);
    await chmod(dirname(from), 0o700);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${from} holds 1 task.`);
    expect(await snapshot(root)).toEqual(before);
  });

  test.each([
    ['a direction', "INSERT INTO project_direction (only, text) VALUES (1, 'Ship it')"],
    ['a group', "INSERT INTO task_group (name, level) VALUES ('Launch', 'phase')"],
  ])('that holds only %s stops lif', async (_, record) => {
    const { from, root, to } = await boardLeftBehind();
    const database = new Database(from);
    database.run('DELETE FROM log');
    database.run('DELETE FROM task');
    database.run(record);
    database.close();
    await mkdir(dirname(to));
    const used = await openStore({ database: to, databaseHome: to, directory: root, exists: true });
    used.close();
    await age(to);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(
      `The one at ${from} holds no tasks, but it holds groups or a direction.`,
    );
  });

  test('stops lif when it is an empty file beside a log', async () => {
    const { from, root } = await bothDatabases();
    await replaceDatabase(from, '');
    await writeFile(`${from}-wal`, 'the only copy of recent tasks');

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(
      `${from} holds anything, because it is damaged (it is empty)`,
    );
  });

  test('that was retired and could not be deleted is passed over', async () => {
    const { from, root } = await bothDatabases();
    const retired = new Database(':memory:');
    retired.run('CREATE TABLE gone (a)');
    retired.run('DROP TABLE gone');
    retired.run('PRAGMA user_version = 2147483647');
    await replaceDatabase(from, retired.serialize());
    retired.close();

    expect(await titles(root)).toEqual([]);
  });

  test.each([
    ['is no database', async () => 'not a database, '.repeat(100), 'SQLITE_NOTADB'],
    ['is cut to one byte', async () => 'S', 'it is damaged'],
    ['is cut inside its header', async () => 'SQLite format 3\0\0', 'it is damaged'],
    ['has a damaged page', async (file: string) => settled(file).fill(255, 4096), 'it is damaged'],
    [
      'was written by a newer lif',
      async (file: string) => {
        const database = new Database(file);
        database.run('PRAGMA user_version = 99');
        database.close();
        return settled(file);
      },
      'a newer lif wrote it',
    ],
  ])('stops lif when it %s', async (_, contentFrom, reason) => {
    const { from, root } = await bothDatabases();
    await replaceDatabase(from, await contentFrom(from));
    const before = await snapshot(root);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`cannot tell whether the one at ${from} holds anything`);
    expect(mock.stderr.text).toContain(reason);
    expect(await snapshot(root)).toEqual(before);
  });

  test('stops lif when it cannot be read', async () => {
    const { from, root } = await bothDatabases();
    await chmod(from, 0o000);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`cannot tell whether the one at ${from} holds anything`);
    expect(mock.stderr.text).toContain('EACCES');
    expect(mock.stderr.text).toContain('So that lif can tell, let lif read that file');
  });

  test('needs no temporary folder when it has no log', async () => {
    const { from, root } = await bothDatabases();
    await replaceDatabase(from, settled(from));

    const mock = await runLif(root, ['list'], { env: { TMPDIR: join(root, 'missing') } });

    expect(mock.stderr.text).toContain(`The one at ${from} holds 1 task.`);
  });

  test('that holds nothing is passed over without a temporary folder', async () => {
    const { from, root } = await bothDatabases();
    const database = new Database(from);
    database.run('DELETE FROM log');
    database.run('DELETE FROM task');
    database.close();
    await replaceDatabase(from, settled(from));

    const mock = await runLif(root, ['list'], { env: { TMPDIR: join(root, 'missing') } });

    expect(mock.stderr.text).toBe('');
    expect(mock.exitCode).toBe(0);
  });

  test('stops lif when it has a log and there is no folder for a copy', async () => {
    const { from, root } = await bothDatabases();
    await writeFile(`${from}-wal`, 'a log');

    const mock = await runLif(root, ['list'], { env: { TMPDIR: join(root, 'missing') } });

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`write the folder ${join(root, 'missing')}`);
  });

  test('that is an empty file without a log is passed over', async () => {
    const { from, root } = await bothDatabases();
    await replaceDatabase(from, '');

    expect(await titles(root)).toEqual([]);
  });

  test('is not reported for a board directory that lif may not open', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'Real']);
    const folder = join(primary, '.lif');
    await chmod(folder, 0o000);

    const mock = await runLif(primary, ['list']);
    await chmod(folder, 0o700);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('it cannot read the config');
    expect(mock.stderr.text).not.toContain('two databases');
  });

  test('is waited for while a relocation empties it', async () => {
    const paths = await boardLeftBehind();
    await mkdir(dirname(paths.to));
    await writeFile(paths.to, settled(paths.from));

    const listing = titles(paths.root);
    await Bun.sleep(300);
    await Promise.all(
      ['', '-wal', '-shm'].map((part) => rm(`${paths.from}${part}`, { force: true })),
    );

    expect(await listing).toEqual(['Made outside git']);
  });

  test('is not replaced by a relocation that began before it was made', async () => {
    const paths = await boardLeftBehind();
    const used = { ...leftBehind(paths), database: paths.to };
    const other = await openStore(used);
    write(other, () => {
      other.run(
        "INSERT INTO task (title, state, position, created_at) VALUES ('New', 'todo', 1, 'now')",
      );
    });
    other.close();
    const old = new Database(paths.from);

    expect(await copyTo(old, paths.to)).toBe(false);

    old.close();

    expect(await relocateDatabase(leftBehind(paths))).toBe('already-relocated');
    expect(await Bun.file(paths.from).exists()).toBe(true);

    const kept = await openStore(used);

    expect(kept.query('SELECT title FROM task').all()).toEqual([{ title: 'New' }]);

    kept.close();
  });

  test('stops lif, which calls an empty one under the git directory damaged', async () => {
    const { root, to } = await bothDatabases();
    await replaceDatabase(to, '');
    await age(to);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`The one at ${to} is damaged (it is empty).`);
    expect(mock.stderr.text).not.toContain('is the copy');
  });

  test('stops a relocation that finds it was started meanwhile', async () => {
    const paths = await bothDatabases();
    const probe = new Application('probe', { description: 'Relocates the database.' }).action(
      async (context) => {
        await offerRelocation(leftBehind(paths), context);
      },
    );
    const mock = mockIn(paths.root);

    await probe.run({ process: mock });

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${paths.from} holds 1 task.`);
  });
});

/** Runs `script` in a process of its own, outside every checkout, which must end by killing itself. */
const runKilled = async (cwd: string, script: string): Promise<void> => {
  const ran = Bun.spawn([process.execPath, '--no-env-file', '-e', script], {
    cwd,
    stderr: 'inherit',
  });
  await ran.exited;
  if (ran.signalCode !== 'SIGKILL') {
    throw new Error('The process was not killed.');
  }
};

/** Adds each of the tasks `added` to the database at `file` as a writer that is killed after its last commit does. */
const addAndDie = (file: string, ...added: string[]): Promise<void> =>
  runKilled(
    dirname(file),
    `const { Database } = require('bun:sqlite');
     const database = new Database(${JSON.stringify(file)});
     database.run('PRAGMA wal_checkpoint(TRUNCATE)');
     for (const title of ${JSON.stringify(added)}) {
       database
         .query("INSERT INTO task (title, state, position, created_at) VALUES (?, 'todo', 9, '')")
         .run(title);
     }
     process.kill(process.pid, 'SIGKILL');`,
  );

/**
 * Retitles every task in the database at `file` as a writer that is killed before it commits. The
 * file then holds the new titles, and its rollback journal the old ones.
 */
const retitleAndDie = (file: string, title: string): Promise<void> =>
  runKilled(
    dirname(file),
    `const { Database } = require('bun:sqlite');
     const database = new Database(${JSON.stringify(file)});
     database.run('PRAGMA journal_mode = DELETE');
     // So that SQLite writes to the file before the commit.
     database.run('PRAGMA cache_size = 1');
     database.run('PRAGMA cache_spill = 1');
     database.run('BEGIN');
     database.query('UPDATE task SET title = ?').run(${JSON.stringify(title)});
     // More than the cache holds, and not in the table of the tasks, whose pages must reach the file.
     database.run(
       'CREATE TABLE filler AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) SELECT hex(zeroblob(200)) AS filler FROM n',
     );
     process.kill(process.pid, 'SIGKILL');`,
  );

/**
 * A board whose relocation was killed once the old database was retired: `before` it was closed, when
 * the mark is in the log alone, or `after`, when it is in the file.
 */
const killedRelocation = async (when: 'before' | 'after') => {
  const paths = await boardLeftBehind();
  const board = {
    database: paths.from,
    databaseHome: paths.to,
    directory: dirname(paths.from),
    exists: true,
  };
  await runKilled(
    paths.root,
    `const { Database } = require('bun:sqlite');
     const { relocateDatabase } = await import(${JSON.stringify(join(import.meta.dir, 'store.ts'))});
     const close = Database.prototype.close;
     Database.prototype.close = function () {
       if (${when === 'after'}) close.call(this);
       process.kill(process.pid, 'SIGKILL');
     };
     await relocateDatabase(${JSON.stringify(board)});`,
  );
  return paths;
};

/** Runs `sql` on the database at `file`, as a program that uses it does. */
const change = (file: string, sql: string): void => {
  const database = new Database(file);
  database.run(sql);
  database.close();
};

const insert = (title: string): string =>
  `INSERT INTO task (title, state, position, created_at) VALUES ('${title}', 'todo', 9, '2026-01-01')`;

/** The size of a page of a database that lif made. */
const PAGE_BYTES = 4096;

/** Overwrites the bytes of the file from `start` up to `end`, or up to its end. */
const overwrite = async (file: string, start: number, end?: number): Promise<void> => {
  const bytes = await readFile(file);
  await writeFile(file, bytes.fill('X', start, end));
};

/** Each part of a database whose damage makes lif stop, as the bytes that are overwritten. */
const DAMAGE = [
  ['the first bytes', 0, 16],
  ['the rest of the header', 16, 100],
  ['the schema', 100, 1100],
  ['every page after the first', PAGE_BYTES, undefined],
] as const;

/** Changes an entry of an index, so that it does not match the row of the tag `tag-in-an-index`. */
const spoilIndex = async (file: string): Promise<void> => {
  const bytes = await readFile(file);
  bytes[bytes.lastIndexOf('tag-in-an-index')] = 0x58;
  await writeFile(file, bytes);
};

/** What gives a database a later date than its log, although nobody used it since. */
const LATER = [
  [
    'was moved as a copy',
    async (file: string) => {
      await copyFile(file, `${file}.copy`);
      await rename(`${file}.copy`, file);
      await utimes(file, new Date(), new Date(Date.now() + 5000));
    },
  ],
  [
    'was partly written when lif was killed',
    async (file: string) => {
      // The log has this page whole, as it has every page that it was being written from.
      await overwrite(file, PAGE_BYTES, 2 * PAGE_BYTES);
      await utimes(file, new Date(), new Date(Date.now() + 5000));
    },
  ],
] as const;

/** What the database at `file` and its log hold. */
const contentOf = (file: string): Promise<string[]> =>
  Promise.all([file, `${file}-wal`].map((path) => readFile(path, 'base64')));

describe('a damaged database beside a log that holds a task', () => {
  test.each(
    DAMAGE.flatMap(([part, start, end]) =>
      ['list', 'add Second', 'guide', 'doctor', 'init'].map(
        (command) => [part, command, start, end] as const,
      ),
    ),
  )('in %s, keeps the log when lif %s reports it', async (_, command, start, end) => {
    const { from, root } = await boardLeftBehind();
    await addAndDie(from, 'Logged');
    await overwrite(from, start, end);
    const before = await contentOf(from);

    const mock = await runLif(root, command.split(' '));

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text + mock.stderr.text).toContain(`${from} is damaged (`);
    expect(await contentOf(from)).toEqual(before);
  });

  test.each([
    ['an index does not match its table', spoilIndex],
    [
      'its version is gone',
      async (file: string) => {
        const bytes = await readFile(file);
        await writeFile(file, bytes.fill(0, 60, 64));
      },
    ],
    ...[0, MIGRATIONS.length, MIGRATIONS.length + 1].map(
      (version) =>
        [
          `it is a database of another program, at version ${version}`,
          async (file: string) => {
            const other = `${file}.other`;
            const database = new Database(other);
            database.run('CREATE TABLE other (a)');
            database.run(`PRAGMA user_version = ${version}`);
            database.close();
            await rename(other, file);
          },
        ] as const,
    ),
    // breaker-2: SQLite answers this one with a plain error, and not as damage.
    ['its schema has an unknown format', (file: string) => overwrite(file, 44, 48)],
  ])('keeps the log when %s', async (_, spoil) => {
    const { from, root } = await boardLeftBehind();
    await runLif(root, ['tag', '1', 'tag-in-an-index']);
    await addAndDie(from, 'Logged');
    await spoil(from);
    const before = await contentOf(from);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${from} is damaged (`);
    expect(await contentOf(from)).toEqual(before);
  });

  test('is not meant by a database that another lif upgrades meanwhile', async () => {
    const { from, root } = await boardLeftBehind();
    await rm(from);
    const other = new Database(from);
    for (const migration of MIGRATIONS.slice(0, 2)) {
      other.run(migration);
    }
    other.run('PRAGMA user_version = 2');
    other.run('PRAGMA journal_mode = WAL');
    other.run(insert('Logged'));
    // oxlint-disable-next-line typescript/unbound-method -- It is called on the database again below.
    const { query } = Database.prototype;
    let upgraded = false;
    // As soon as the check has read the version.
    const spy = spyOn(Database.prototype, 'query').mockImplementation(function upgradeFirst<
      Row,
      Params extends SQLQueryBindings | SQLQueryBindings[],
    >(this: Database, sql: string) {
      if (!upgraded && sql.includes('sqlite_schema') && this.filename === from) {
        upgraded = true;
        other.transaction(() => {
          for (const migration of MIGRATIONS.slice(2)) {
            other.run(migration);
          }
          other.run(`PRAGMA user_version = ${MIGRATIONS.length}`);
        })();
      }
      const typed = query<Row, Params>;
      return typed.call(this, sql);
    });

    try {
      expect(await titles(root)).toEqual(['Logged']);
      expect(upgraded).toBe(true);
    } finally {
      spy.mockRestore();
      other.close();
    }
  });

  test('is not meant by a table that a person added', async () => {
    const { from, root } = await boardLeftBehind();
    const database = new Database(from);
    database.run('CREATE TABLE extra (a)');
    database.close();
    await addAndDie(from, 'Logged');

    expect(await titles(root)).toEqual(['Made outside git', 'Logged']);
  });

  test('is not meant by a database that an older lif wrote', async () => {
    const { from, root } = await boardLeftBehind();
    await rm(from);
    const database = new Database(from);
    for (const migration of MIGRATIONS.slice(0, 2)) {
      database.run(migration);
    }
    database.run('PRAGMA user_version = 2');
    database.run('PRAGMA journal_mode = WAL');
    database.close();
    await addAndDie(from, 'Logged');

    expect(await titles(root)).toEqual(['Logged']);
  });

  test('keeps the log where a link at lif.db ends', async () => {
    const { from, root } = await boardLeftBehind();
    const target = join(root, 'board.db');
    await rename(from, target);
    await symlink(target, from);
    await addAndDie(from, 'Logged');
    await overwrite(target, 0, 16);
    const before = await contentOf(target);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`${from} is damaged (`);
    expect(await contentOf(target)).toEqual(before);
  });

  test('still works when the log holds what is damaged in the file', async () => {
    const { from, root } = await boardLeftBehind();
    await runKilled(
      dirname(from),
      `const { Database } = require('bun:sqlite');
       const database = new Database(${JSON.stringify(from)});
       database.run('PRAGMA wal_checkpoint(TRUNCATE)');
       database.run('CREATE TABLE extra (a)');
       database.run('DROP TABLE extra');
       process.kill(process.pid, 'SIGKILL');`,
    );
    await overwrite(from, 0, 100);

    expect(await titles(root)).toEqual(['Made outside git']);
  });
});

/** The bytes of a frame of a write-ahead log that come before its page, and of the log before its first frame. */
const FRAME_HEADER_BYTES = 24;
const LOG_HEADER_BYTES = 32;

/** Where the frame at `index` of a write-ahead log starts. */
const frameAt = (index: number): number =>
  LOG_HEADER_BYTES + index * (FRAME_HEADER_BYTES + PAGE_BYTES);

/** Each part of a log of three tasks whose damage makes SQLite pass over at least one of them. */
const LOG_DAMAGE = [
  ['its header', 0, LOG_HEADER_BYTES],
  ['its first page', 100, 110],
  ['the middle', frameAt(4) + 200, frameAt(4) + 210],
  ['its last commit', frameAt(8) + 200, frameAt(8) + 210],
] as const;

/** A left-behind board beside a log of three tasks, whose bytes from `start` to `end` are damaged. */
const damagedLog = async (start = 100, end = 110) => {
  const paths = await boardLeftBehind();
  await addAndDie(paths.from, 'First', 'Second', 'Third');
  await overwrite(`${paths.from}-wal`, start, end);
  return { ...paths, log: `${paths.from}-wal` };
};

const COMMANDS = ['list', 'add More', 'guide', 'doctor', 'init'] as const;

/** Puts a whole database without tables in the place of the one at `file`. */
const withoutTables = async (file: string): Promise<void> => {
  const database = new Database(`${file}.other`);
  database.run('VACUUM');
  database.close();
  await rename(`${file}.other`, file);
};

/** A board whose database is where it belongs, beside a damaged log of three tasks. */
const damagedInPlace = async (place: 'outside git' | 'in a repository') => {
  const root =
    place === 'outside git' ? await temporaryDirectory() : (await boardWithWorktree()).primary;
  await runLif(root, ['init', '--prefix', 'lif']);
  await runLif(root, ['add', 'In the file']);
  const file = join(root, ...(place === 'outside git' ? ['.lif'] : ['.git', 'lif']), 'lif.db');
  await addAndDie(file, 'First', 'Second', 'Third');
  await overwrite(`${file}-wal`, 100, 110);
  return { file, log: `${file}-wal`, root };
};

/** Where the command in the message puts the log at `log` of a database that is where it belongs. */
const asideOf = (log: string, ending = '-unused'): string =>
  join(`${log.slice(0, -'-wal'.length)}${ending}`, 'lif.db-wal');

describe('a damaged log beside a whole database', () => {
  test.each(
    LOG_DAMAGE.flatMap(([part, start, end]) =>
      COMMANDS.map((command) => [part, command, start, end] as const),
    ),
  )('in %s, is kept when lif %s reports it', async (_, command, start, end) => {
    const { from, log, root, to } = await damagedLog(start, end);
    const before = await contentOf(from);

    const mock = await runLif(root, command.split(' '));

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text + mock.stderr.text).toContain(
      `The database log at ${log} is damaged (`,
    );
    expect(await contentOf(from)).toEqual(before);
    expect(await Bun.file(to).exists()).toBe(false);
  });

  test.each(COMMANDS)('is reported by lif %s when lif.db is read-only', async (command) => {
    const { from, log, root } = await damagedLog();
    await chmod(from, 0o444);
    const before = await contentOf(from);

    const mock = await runLif(root, command.split(' '));

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text + mock.stderr.text).toContain(
      `The database log at ${log} is damaged (`,
    );
    expect(await contentOf(from)).toEqual(before);
  });

  test('is kept where a link at lif.db ends', async () => {
    const { from, root } = await boardLeftBehind();
    const target = join(root, 'board.db');
    await rename(from, target);
    await symlink(target, from);
    await addAndDie(from, 'Logged');
    await overwrite(`${target}-wal`, 100, 110);
    const before = await contentOf(target);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`The database log at ${target}-wal is damaged (`);
    expect(await contentOf(target)).toEqual(before);
  });

  test.each(
    (['outside git', 'in a repository'] as const).flatMap((place) =>
      COMMANDS.map((command) => [command, place] as const),
    ),
  )(
    'is reported by lif %s beside a database that is where it belongs, %s',
    async (command, place) => {
      const { file, log, root } = await damagedInPlace(place);
      const before = await contentOf(file);

      const mock = await runLif(root, command.split(' '));

      expect(mock.exitCode).toBe(1);
      expect(mock.stdout.text + mock.stderr.text).toContain(
        `The database log at ${log} is damaged (`,
      );
      expect(await contentOf(file)).toEqual(before);
    },
  );

  test.each(['outside git', 'in a repository'] as const)(
    'is set aside by the command in the message, %s, and the board works again',
    async (place) => {
      const { log, root } = await damagedInPlace(place);
      const before = await readFile(log);

      const mock = await runLif(root, ['list']);
      await runPrinted(root, mock.stderr.text, 'mkdir');

      expect(await titles(root)).toEqual(['In the file']);

      await runLif(root, ['add', 'Later']);

      expect(await titles(root)).toEqual(['In the file', 'Later']);
      expect(await readFile(asideOf(log))).toEqual(before);
    },
  );

  test('is never put over one that was set aside before', async () => {
    const { file, log, root } = await damagedInPlace('outside git');
    const first = await readFile(log);
    const stopped = await runLif(root, ['list']);
    await runPrinted(root, stopped.stderr.text, 'mkdir');
    await runLif(root, ['add', 'Later']);

    // The same command again, as from the history of the shell. On macOS an empty log is there now.
    await expect(runPrinted(root, stopped.stderr.text, 'mkdir')).rejects.toThrow('failed');

    expect(await readFile(asideOf(log))).toEqual(first);
    expect(await titles(root)).toEqual(['In the file', 'Later']);

    await addAndDie(file, 'Another');
    await overwrite(log, 100, 110);
    const second = await readFile(log);
    const again = await runLif(root, ['list']);

    await expect(runPrinted(root, stopped.stderr.text, 'mkdir')).rejects.toThrow('failed');

    await runPrinted(root, again.stderr.text, 'mkdir');

    expect(await readFile(asideOf(log))).toEqual(first);
    expect(await readFile(asideOf(log, '-unused-2'))).toEqual(second);
    expect(await titles(root)).toEqual(['In the file', 'Later']);
  });

  test('is set aside where git never sees it, when its database is left behind', async () => {
    const { log, root, to } = await damagedLog();
    // An ignore file of a person, which names the files of the board.
    await writeFile(
      join(root, '.lif', '.gitignore'),
      '.gitignore\nconfig.yaml*\nlif.db\nlif.db-wal\nlif.db-shm\n',
    );
    const before = await readFile(log);

    const mock = await runLif(root, ['list']);
    await runPrinted(root, mock.stderr.text, 'mkdir');

    expect(await runGit(root, 'status', '--porcelain', '-uall')).toBe('');
    expect(await readFile(join(`${dirname(to)}-unused`, 'lif.db-wal'))).toEqual(before);
    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test('stays as it was set aside while another program has the board open and writes', async () => {
    const { file, log, root } = await damagedInPlace('outside git');
    await rm(log);
    const other = new Database(file);
    for (const title of ['First', 'Second']) {
      other.run(insert(title));
    }
    await overwrite(log, 100, 110);
    const before = await readFile(log);

    const mock = await runLif(root, ['list']);
    await runPrinted(root, mock.stderr.text, 'mkdir');
    try {
      other.run(insert('From the other program'));
    } catch {
      // On macOS, SQLite notices that its log is gone.
    } finally {
      other.close();
    }

    expect(await readFile(asideOf(log))).toEqual(before);
    expect(mock.stderr.text).toMatch(/`\. Then close every other program that has the board open/);
    expect(await titles(root)).toContain('In the file');
  });

  test('is not written into the database by a program that closes after the command', async () => {
    const root = await temporaryDirectory();
    await runLif(root, ['init', '--prefix', 'lif']);
    await runLif(root, ['add', 'In the file']);
    const file = join(root, '.lif', 'lif.db');
    const other = Bun.spawn(
      [
        process.execPath,
        '--no-env-file',
        '-e',
        `const { Database } = require('bun:sqlite');
         const database = new Database(${JSON.stringify(file)});
         database.run(${JSON.stringify(insert('Logged'))});
         console.log('ready');
         process.stdin.once('data', () => { database.close(); process.exit(); });`,
      ],
      { stdin: 'pipe', stdout: 'pipe' },
    );
    await other.stdout.getReader().read();
    // The text of a task, which no check of the database finds.
    const title = (await readFile(`${file}-wal`)).indexOf('In the file');

    expect(title).toBeGreaterThan(0);

    await overwrite(`${file}-wal`, title, title + 2);

    const mock = await runLif(root, ['list']);
    await runPrinted(root, mock.stderr.text, 'mkdir');
    await other.stdin.write('close');
    await other.stdin.end();
    await other.exited;

    expect(await titles(root)).toEqual(['In the file']);
  });

  test('does not make lif call a database damaged that it cannot read', async () => {
    const { from, root } = await damagedLog();
    await chmod(from, 0o000);

    const [list, doctor] = [await runLif(root, ['list']), await runLif(root, ['doctor'])];

    for (const mock of [list, doctor]) {
      const text = mock.stdout.text + mock.stderr.text;

      expect(mock.exitCode).toBe(1);
      expect(text).toContain('lif cannot read the database beside it (EACCES).');
      expect(text).not.toContain('not whole');
      expect(text).not.toContain('elsewhere');
    }
  });

  test('is not advised to move alone when lif.db is not whole without it', async () => {
    const { from, root } = await boardLeftBehind();
    await addAndDie(from, 'First', 'Second', 'Third');
    // As a lif that was killed while it wrote the log into the database leaves it.
    await overwrite(from, PAGE_BYTES, 2 * PAGE_BYTES);
    await overwrite(`${from}-wal`, frameAt(4) + 200, frameAt(4) + 210);
    const before = await contentOf(from);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`The database log at ${from}-wal is damaged (`);
    expect(mock.stderr.text).toContain(
      'move every file in that folder whose name starts with lif.db',
    );
    expect(mock.stderr.text).not.toContain('`mkdir');
    expect(await contentOf(from)).toEqual(before);
  });

  test('is not advised to move alone when lif.db has no tables', async () => {
    const { from, root } = await damagedLog();
    await withoutTables(from);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(
      'move every file in that folder whose name starts with lif.db',
    );
    expect(mock.stderr.text).not.toContain('`mkdir');
  });

  test('stops lif when it belongs to a second database that seems to hold nothing', async () => {
    const { from, root, to } = await boardLeftBehind();
    await mkdir(dirname(to));
    await copyFile(from, to);
    await age(to);
    change(from, 'DELETE FROM log; DELETE FROM task');
    await addAndDie(from, 'Logged');
    await overwrite(`${from}-wal`, 100, 110);
    const before = await contentOf(from);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(
      `cannot tell whether the one at ${from} holds anything, because its log is damaged.`,
    );
    expect(await contentOf(from)).toEqual(before);
  });

  test('does not stop lif beside a database that a relocation emptied', async () => {
    const { from, root } = await killedRelocation('after');
    const other = await damagedLog();
    await copyFile(other.log, `${from}-wal`);

    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test('is not offered a database that it would be joined with', async () => {
    const { from, root, to } = await damagedLog();
    await mkdir(dirname(to));
    await rename(from, to);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`The database log at ${from}-wal has no database beside it`);
    expect(mock.stderr.text).not.toContain('`mv');
  });
});

/** A board with a commit that was never counted in its log, as one killed lif leaves it, and no process left. */
const withLeftover = async (place: 'in place' | 'left behind') => {
  const paths = await boardLeftBehind();
  const from = place === 'in place' ? paths.to : paths.from;
  if (place === 'in place') {
    await runLif(paths.root, ['init']);
    // A copy has a write-ahead log only once lif has used it.
    await runLif(paths.root, ['list']);
  }
  const held = new Database(from);
  held.run(insert('Before'));
  const writer = new Database(from);
  await withoutCounting(from, () => {
    writer.run(insert('x'.repeat(20_000)));
  });
  writer.run(insert('After'));
  const parts = ['', '-wal', '-shm'].map((part) => `${from}${part}`);
  await Promise.all(parts.map((part) => copyFile(part, `${part}.killed`)));
  writer.close();
  held.close();
  await Promise.all(parts.map((part) => rename(`${part}.killed`, part)));
  return { ...paths, from };
};

describe('a log with a commit that was never counted, from one killed writer', () => {
  const ALL = ['Made outside git', 'Before', 'After'];

  test.each(['in place', 'left behind'] as const)('stops no command, %s', async (place) => {
    for (const command of COMMANDS) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each command gets a board of its own.
      const { root } = await withLeftover(place);
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      const mock = await runLif(root, command.split(' '));

      expect(mock.stdout.text + mock.stderr.text).not.toContain('damaged');
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      expect(await titles(root)).toEqual(command === 'add More' ? [...ALL, 'More'] : ALL);
    }
  });

  test('keeps its proof when lif stops for another reason', async () => {
    const { from, root } = await withLeftover('in place');
    await chmod(dirname(from), 0o555);

    await runLif(root, ['doctor']);
    await chmod(dirname(from), 0o755);

    expect(await titles(root)).toEqual(ALL);
  });

  test.each(['list', 'doctor'])(
    'does not stay in the log when lif %s is not the last to close the database',
    async (command) => {
      const { root, to } = await boardLeftBehind();
      await runLif(root, ['init']);
      await runLif(root, ['list']);
      const held = new Database(to);
      // SQLite opens the files with the first question.
      held.query('SELECT 1 FROM task').get();
      const writer = new Database(to);
      writer.run(insert('Before'));
      await withoutCounting(to, () => {
        writer.run(insert('x'.repeat(20_000)));
      });
      writer.run(insert('After'));
      writer.close();

      const mock = await runLif(root, [command]);
      const log = await stat(`${to}-wal`);
      held.close();

      expect(mock.exitCode).toBe(0);
      expect(log.size).toBe(0);
    },
  );

  test('does not hide that the database is damaged', async () => {
    const { from, root } = await withLeftover('in place');
    await overwrite(from, 2 * PAGE_BYTES);
    const before = await contentOf(from);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`${from} is damaged (`);
    expect(await contentOf(from)).toEqual(before);
  });

  test('is counted when another process commits while lif copies the files', async () => {
    const { from } = await boardLeftBehind();
    const held = new Database(from);
    held.run(insert('Before'));
    const writer = new Database(from);
    await withoutCounting(from, () => {
      writer.run(insert('x'.repeat(20_000)));
    });
    writer.run(insert('After'));
    const tmpdir = await temporaryDirectory();
    const file = Bun.file.bind(Bun);
    let committed = false;
    // lif asks for the log of its copy as soon as the copy is made.
    const spy = spyOn(Bun, 'file').mockImplementation((path, options) => {
      const name = typeof path === 'string' ? path : '';
      if (!committed && name.startsWith(tmpdir)) {
        committed = true;
        held.run(insert('Meanwhile'));
      }
      return file(name, options);
    });

    try {
      expect(await countTasks({ tmpdir }, from)).toEqual({ isKept: true, tasks: 4 });
      expect(committed).toBe(true);
    } finally {
      spy.mockRestore();
      writer.close();
      held.close();
    }
  });

  test('is counted in a second database', async () => {
    const { from, root, to } = await withLeftover('left behind');
    await mkdir(dirname(to));
    await copyFile(from, to);
    await age(to);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`${from} holds 3 tasks.`);
  });
});

describe('a whole database without tables beside a log that holds a task', () => {
  test.each(COMMANDS)('is damaged, and lif %s keeps the log', async (command) => {
    const { from, root } = await boardLeftBehind();
    await addAndDie(from, 'Logged');
    await withoutTables(from);
    const before = await contentOf(from);

    const mock = await runLif(root, command.split(' '));

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text + mock.stderr.text).toContain(
      `The database at ${from} is damaged (it has no tables).`,
    );
    expect(await contentOf(from)).toEqual(before);
  });

  test.each(COMMANDS)('is damaged for lif %s when it is read-only', async (command) => {
    const { from, root } = await boardLeftBehind();
    await addAndDie(from, 'Logged');
    await withoutTables(from);
    await chmod(from, 0o444);
    const before = await contentOf(from);

    const mock = await runLif(root, command.split(' '));

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text + mock.stderr.text).toContain(
      `The database at ${from} is damaged (it has no tables).`,
    );
    expect(await contentOf(from)).toEqual(before);
  });

  test('is not offered to be joined with a log that is alone', async () => {
    const { from, root, to } = await boardLeftBehind();
    await addAndDie(from, 'Logged');
    await withoutTables(from);
    await mkdir(dirname(to));
    await rename(from, to);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`The database log at ${from}-wal has no database beside it`);
    expect(mock.stderr.text).not.toContain('`mv');
  });

  test('stops lif when it is a second database', async () => {
    const { from, root, to } = await boardLeftBehind();
    await mkdir(dirname(to));
    await copyFile(from, to);
    await age(to);
    await addAndDie(from, 'Logged');
    await withoutTables(from);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(
      `cannot tell whether the one at ${from} holds anything, because it is damaged.`,
    );
  });

  test.each([0o600, 0o444])(
    'is not meant by a new one whose tables are in the log alone, mode %o',
    async (mode) => {
      const { from, root } = await boardLeftBehind();
      await rm(from);
      await runKilled(
        dirname(from),
        `const { Database } = require('bun:sqlite');
       const database = new Database(${JSON.stringify(from)});
       database.run('PRAGMA journal_mode = WAL');
       database.transaction(() => {
         for (const migration of ${JSON.stringify(MIGRATIONS)}) database.run(migration);
         database.run('PRAGMA user_version = ${MIGRATIONS.length}');
       })();
       database.run(${JSON.stringify(insert('Logged'))});
       process.kill(process.pid, 'SIGKILL');`,
      );
      await chmod(from, mode);

      expect(await titles(root)).toEqual(['Logged']);
    },
  );
});

/** A left-behind board whose database is gone, beside a log that holds the task `Logged`. */
const loneLog = async () => {
  const paths = await boardLeftBehind();
  await addAndDie(paths.from, 'Logged');
  const moved = join(paths.root, 'moved.db');
  await rename(paths.from, moved);
  return { ...paths, moved };
};

describe('a log left alone in the board directory', () => {
  test.each([
    ['list', {}],
    ['list', onTerminal()],
    ['add Second', {}],
    ['guide', {}],
    ['init', {}],
    ['init', onTerminal()],
  ])('stops lif %s, and no file changes', async (command, fields) => {
    const { from, root } = await loneLog();
    const before = await snapshot(root);

    const mock = await runLif(root, command.split(' '), fields);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${from} is missing, but its log is still there`);
    expect(mock.stderr.text).toContain('If you moved the database, put it back.');
    expect(mock.stderr.text).not.toContain('elocate');
    expect(await snapshot(root)).toEqual(before);
  });

  test('is a problem to lif doctor, which does not say that the database is there', async () => {
    const { from, root } = await loneLog();
    const before = await snapshot(root);

    const mock = await runLif(root, ['doctor']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stdout.text).toContain(`${from} is missing, but its log is still there`);
    expect(mock.stdout.text).not.toContain('still in');
    expect(await snapshot(root)).toEqual(before);
  });

  test.each([
    ['list', true],
    ['add Second', true],
    ['list', false],
  ])('is what lif %s names when the config is gone too', async (command, inRepository) => {
    const { from, root } = await loneLog();
    await rm(join(root, '.lif', 'config.yaml'));
    if (!inRepository) {
      await rm(join(root, '.git'), { recursive: true });
    }
    const before = await snapshot(root);

    const mock = await runLif(root, command.split(' '));

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${from} is missing, but its log is still there`);
    expect(mock.stderr.text).not.toContain('lif init');
    expect(await snapshot(root)).toEqual(before);
  });

  test('comes before a missing config in lif doctor', async () => {
    const { from, root } = await loneLog();
    await rm(join(root, '.lif', 'config.yaml'));

    const { stdout } = await runLif(root, ['doctor']);

    const log = stdout.text.indexOf(`${from} is missing`);

    expect(log).toBeGreaterThan(-1);
    expect(stdout.text.indexOf('There is no config')).toBeGreaterThan(log);
  });

  test('without a config, is no board to the hook', async () => {
    const { root } = await loneLog();
    await rm(join(root, '.lif', 'config.yaml'));

    const mock = await runLif(root, ['guide', '--hook']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toBe('');
  });

  test('is told to a session by the hook', async () => {
    const { from, root } = await loneLog();

    const mock = await runLif(root, ['guide', '--hook']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toContain(`${from} is missing, but its log is still there`);
  });

  test('keeps its task for the database that is put back', async () => {
    const { from, moved, root } = await loneLog();
    await runLif(root, ['list']);
    await rename(moved, from);

    expect(await titles(root)).toEqual(['Made outside git', 'Logged']);
  });

  test('is out of the way once it is moved, as lif says', async () => {
    const { from, root } = await loneLog();
    await Promise.all(['-wal', '-shm'].map((part) => rm(`${from}${part}`, { force: true })));

    expect(await titles(root)).toEqual([]);
  });

  test.each([
    ['in a repository', true],
    ['outside git', false],
  ])('stops lif init from making a config %s', async (_, inRepository) => {
    const { from, root } = await loneLog();
    await rm(join(root, '.lif', 'config.yaml'));
    if (!inRepository) {
      await rm(join(root, '.git'), { recursive: true });
    }
    const before = await snapshot(root);

    const mock = await runLif(root, ['init']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${from} is missing, but its log is still there`);
    expect(await snapshot(root)).toEqual(before);
  });

  test('does not stop lif when it is empty', async () => {
    const { from, root } = await boardLeftBehind();
    await replaceDatabase(from, '');
    await rename(from, `${from}-wal`);

    expect(await titles(root)).toEqual([]);
  });
});

/** Where a person can have put a link at `lif.db`. */
const LINKED_IN = ['outside git', 'in a repository', 'under the shared git directory'] as const;

/** A board with the task `First`, and the path of its database in `place`. */
const boardFor = async (place: (typeof LINKED_IN)[number]) => {
  if (place === 'under the shared git directory') {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'First']);
    return { database: join(primary, '.git', 'lif', 'lif.db'), root: primary };
  }
  const root = await temporaryDirectory();
  await runLif(root, ['init', '--prefix', 'lif']);
  await runLif(root, ['add', 'First']);
  if (place === 'in a repository') {
    await runGit(root, 'init', '-q');
  }
  return { database: join(root, '.lif', 'lif.db'), root };
};

/**
 * A board whose `lif.db` is a link to `target`, which was then moved to `moved`. The log beside the
 * target holds the task `Logged`. With `hops`, the link leads there through a second, relative one.
 */
const linkedLog = async (place: (typeof LINKED_IN)[number], { hops = false } = {}) => {
  const { database, root } = await boardFor(place);
  const target = join(root, 'elsewhere', 'board.db');
  await mkdir(dirname(target));
  await rename(database, target);
  if (hops) {
    await mkdir(join(root, 'between'));
    await symlink(join('..', 'elsewhere', 'board.db'), join(root, 'between', 'hop.db'));
  }
  await symlink(hops ? join(root, 'between', 'hop.db') : target, database);
  await addAndDie(database, 'Logged');
  const moved = join(root, 'elsewhere', 'moved.db');
  await rename(target, moved);
  return { database, moved, root, target };
};

describe('a link at lif.db whose target is gone, with a log beside the target', () => {
  test.each(
    LINKED_IN.flatMap((place) =>
      ['list', 'add Second', 'guide', 'init', 'doctor'].map((command) => [place, command] as const),
    ),
  )('%s, stops lif %s, and no file changes', async (place, command) => {
    const { database, root, target } = await linkedLog(place);
    const before = await snapshot(root);

    const mock = await runLif(root, command.split(' '));
    const said = mock.stdout.text + mock.stderr.text;

    expect(mock.exitCode).toBe(1);
    expect(said).toContain(
      `The database at ${database} is a link to ${target}, which is missing. Its log is still there, at ${target}-wal, and can hold recent tasks. If you moved the database, put it back.`,
    );
    // By their full names, because another project can keep a database beside this one.
    expect(said).toContain(
      `Otherwise, first move ${target}-wal and ${target}-shm elsewhere. Then restore the database from a copy`,
    );
    expect(await snapshot(root)).toEqual(before);
  });

  test.each(LINKED_IN)('%s, is found through a second link', async (place) => {
    const { root, target } = await linkedLog(place, { hops: true });
    const before = await snapshot(root);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`Its log is still there, at ${target}-wal`);
    expect(await snapshot(root)).toEqual(before);
  });

  test.each(LINKED_IN)('%s, keeps its task for the database that is put back', async (place) => {
    const { moved, root, target } = await linkedLog(place);
    await runLif(root, ['list']);
    await rename(moved, target);

    expect(await titles(root)).toEqual(['First', 'Logged']);
  });

  test.each(LINKED_IN)('%s, is out of the way once it is moved, as lif says', async (place) => {
    const { root, target } = await linkedLog(place);
    await Promise.all(['-wal', '-shm'].map((part) => rm(`${target}${part}`, { force: true })));

    expect(await titles(root)).toEqual([]);
  });

  test('is told to a session by the hook', async () => {
    const { root, target } = await linkedLog('under the shared git directory');

    const mock = await runLif(root, ['guide', '--hook']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toContain(`Its log is still there, at ${target}-wal`);
  });

  test('comes before a log beside the link itself, which stops lif next', async () => {
    const { database, root } = await boardFor('outside git');
    await addAndDie(database, 'Beside the link');
    const target = join(root, 'elsewhere', 'board.db');
    await mkdir(dirname(target));
    await rename(database, target);
    await symlink(target, database);
    await addAndDie(database, 'Logged');
    await rename(target, join(root, 'elsewhere', 'moved.db'));

    const first = await runLif(root, ['list']);
    await Promise.all(['-wal', '-shm'].map((part) => rm(`${target}${part}`, { force: true })));
    const next = await runLif(root, ['list']);

    expect(first.exitCode).toBe(1);
    expect(first.stderr.text).toContain(`Its log is still there, at ${target}-wal`);
    expect(next.exitCode).toBe(1);
    expect(next.stderr.text).toContain(`${database} is missing, but its log is still there`);
  });

  test.each([
    ['a folder that is gone', join('..', 'gone'), false],
    ['a link to a folder that is gone', join('..', 'way'), true],
    ['a link to a folder', join('..', 'way'), false],
  ])('is found when the link goes through %s and back', async (_, way, removed) => {
    const { database, root } = await boardFor('outside git');
    const target = join(root, 'far', 'board.db');
    await mkdir(join(root, 'far', 'deep'), { recursive: true });
    await symlink(join(root, 'far', 'deep'), join(root, 'way'));
    await rename(database, target);
    const back = way.endsWith('gone') ? '../far/board.db' : '../board.db';
    await symlink(`${way}/${back}`, database);
    if (removed) {
      await rm(join(root, 'far', 'deep'), { recursive: true });
    }

    await addAndDie(database, 'Logged');

    // The database is there, so its log is not alone, whatever the system makes of the link.
    const there = await titles(root);
    await addAndDie(database, 'Again');
    await rename(target, join(root, 'moved.db'));
    const before = await snapshot(root);
    const mock = await runLif(root, ['list']);

    expect(there).toEqual(['First', 'Logged']);
    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`Its log is still there, at ${target}-wal`);
    expect(await snapshot(root)).toEqual(before);
  });

  test('is found through more links than the system follows', async () => {
    const { database, moved, root, target } = await linkedLog('outside git');
    await rm(database);
    let next = target;
    for (let hop = 0; hop < 40; hop += 1) {
      const step = join(root, `hop-${hop}`);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each link leads to the one before it.
      await symlink(next, step);
      next = step;
    }
    await symlink(next, database);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`Its log is still there, at ${target}-wal`);

    await rename(moved, target);

    expect(await titles(root)).toEqual(['First', 'Logged']);
  });

  test('does not hide a log beside the link itself', async () => {
    const { database, root, target } = await linkedLog('outside git');
    await rename(`${target}-wal`, `${database}-wal`);
    const before = await snapshot(root);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`${database} is missing, but its log is still there`);
    expect(await snapshot(root)).toEqual(before);
  });
});

/**
 * A board whose database was moved to `target` without its log, with a link to it in its place. The
 * log beside the link holds the task `Logged`.
 */
const logBesideLink = async (place: (typeof LINKED_IN)[number], tag?: string) => {
  const { database, root } = await boardFor(place);
  if (tag !== undefined) {
    await runLif(root, ['tag', '1', tag]);
  }
  await addAndDie(database, 'Logged');
  const target = join(root, 'elsewhere', 'board.db');
  await mkdir(dirname(target));
  await rename(database, target);
  await symlink(target, database);
  return { database, root, target };
};

const besideLink = ({ database, target }: { database: string; target: string }) =>
  `The database log at ${database}-wal is beside a link to the database at ${target}, which does not use it. The log can hold recent tasks.`;

describe('a log beside a link at lif.db that leads to a database', () => {
  test.each(
    LINKED_IN.flatMap((place) =>
      ['list', 'add Second', 'guide', 'init', 'doctor'].map((command) => [place, command] as const),
    ),
  )('%s, stops lif %s, and no file changes', async (place, command) => {
    const { database, root, target } = await logBesideLink(place);
    const before = await snapshot(root);

    const mock = await runLif(root, command.split(' '));
    const said = mock.stdout.text + mock.stderr.text;

    expect(mock.exitCode).toBe(1);
    expect(said).toContain(besideLink({ database, target }));
    expect(said).toContain(
      `If that is the database that you moved from beside the log, and you have not used lif since, move the log beside it: run \`mv -n ${database}-wal ${target}-wal\`. Otherwise, move ${database}-wal and ${database}-shm elsewhere and keep the log. Do not put it beside another database, or one that was used since, because it can damage that one. Then run the command again.`,
    );
    expect(await snapshot(root)).toEqual(before);
  });

  test.each(LINKED_IN)(
    '%s, keeps its task when the command that lif gives is run',
    async (place) => {
      const { root } = await logBesideLink(place);

      const stopped = await runLif(root, ['list']);
      await runPrinted(root, stopped.stderr.text, 'mv');

      expect(await titles(root)).toEqual(['First', 'Logged']);
    },
  );

  test.each(LINKED_IN)('%s, is out of the way once it is moved, as lif says', async (place) => {
    const { database, root } = await logBesideLink(place);
    const kept = join(root, 'kept-log');
    await rename(`${database}-wal`, kept);
    const { size } = await stat(kept);

    expect(await titles(root)).toEqual(['First']);
    expect(size).toBeGreaterThan(0);
  });

  test('keeps its task when an empty log is beside the database', async () => {
    const { root, target } = await logBesideLink('outside git');
    await writeFile(`${target}-wal`, '');

    const stopped = await runLif(root, ['list']);
    await runPrinted(root, stopped.stderr.text, 'mv');

    expect(await titles(root)).toEqual(['First', 'Logged']);
  });

  test.each([
    ['got a task since', async ({ target }: { target: string }) => change(target, insert('Later'))],
    [
      'has a log of its own',
      ({ target }: { target: string }) => addAndDie(target, 'In its own log'),
    ],
    [
      'is another one, and older than the log',
      async ({ target }: { target: string }) => {
        const other = await boardFor('outside git');
        await rename(other.database, target);
        await age(target);
      },
    ],
  ])('is not to go beside a database that %s', async (_, alter) => {
    const paths = await logBesideLink('outside git');
    await alter(paths);

    const mock = await runLif(paths.root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(besideLink(paths));
    expect(mock.stderr.text).toContain(`Nothing was changed. Move ${paths.database}-wal`);
    expect(mock.stderr.text).not.toContain('run `mv');
  });

  test.each(LATER)('keeps its task when the database %s', async (_, alter) => {
    const { root, target } = await logBesideLink('outside git');
    await alter(target);

    const stopped = await runLif(root, ['list']);
    await runPrinted(root, stopped.stderr.text, 'mv');

    expect(await titles(root)).toEqual(['First', 'Logged']);
  });

  test.each(['', 'x'])('is not to go beside a file that holds only "%s"', async (content) => {
    const paths = await logBesideLink('outside git');
    await writeFile(paths.target, content);

    const mock = await runLif(paths.root, ['list']);

    expect(mock.stderr.text).toContain(besideLink(paths));
    expect(mock.stderr.text).not.toContain('run `mv');
  });

  test('is not to go beside a database with a damaged index', async () => {
    const paths = await logBesideLink('outside git', 'tag-in-an-index');
    await spoilIndex(paths.target);

    const mock = await runLif(paths.root, ['list']);

    expect(mock.stderr.text).toContain(besideLink(paths));
    expect(mock.stderr.text).not.toContain('run `mv');
  });

  test('is not to go beside a database that lif cannot try it with', async () => {
    const paths = await logBesideLink('outside git');

    const mock = await runLif(paths.root, ['list'], { env: { TMPDIR: '/nonexistent/folder' } });

    expect(mock.stderr.text).toContain(besideLink(paths));
    expect(mock.stderr.text).not.toContain('run `mv');
  });

  test('keeps its ending when it is a rollback journal', async () => {
    const { database, root, target } = await logBesideLink('outside git');
    await rename(`${database}-wal`, `${database}-journal`);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`run \`mv -n ${database}-journal ${target}-journal\``);
  });

  test('does not stop lif when it is empty', async () => {
    const { database, root } = await logBesideLink('outside git');
    await writeFile(`${database}-wal`, '');

    expect(await titles(root)).toEqual(['First']);
  });

  test('does not stop lif when it is a link to the log of the database', async () => {
    const { database, root, target } = await logBesideLink('outside git');
    await rename(`${database}-wal`, `${target}-wal`);
    await symlink(`${target}-wal`, `${database}-wal`);

    expect(await titles(root)).toEqual(['First', 'Logged']);
  });

  test('stops lif when there is also a database under the shared git directory', async () => {
    const paths = await logBesideLink('in a repository');
    const home = join(paths.root, '.git', 'lif', 'lif.db');
    await mkdir(dirname(home));
    await copyFile(paths.target, home);

    const mock = await runLif(paths.root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(besideLink(paths));
  });

  test('stops lif when a relocation emptied the database that the link leads to', async () => {
    const paths = await logBesideLink('in a repository');
    const other = await killedRelocation('after');
    await rename(other.from, paths.target);

    const mock = await runLif(paths.root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(besideLink(paths));
    expect(mock.stderr.text).not.toContain('run `mv');
  });

  test('is a problem to lif doctor, which does not say to relocate the database', async () => {
    const { root } = await logBesideLink('in a repository');

    const mock = await runLif(root, ['doctor', '--format', 'json']);
    const { advice, problems } = JSON.parse(mock.stdout.text);

    expect(problems.map(({ code }: { code: string }) => code)).toEqual(['log-without-database']);
    expect(advice.map(({ code }: { code: string }) => code)).not.toContain('database-left-behind');
  });

  test('is told to a session by the hook', async () => {
    const paths = await logBesideLink('under the shared git directory');

    const mock = await runLif(paths.root, ['guide', '--hook']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toContain(besideLink(paths));
  });
});

test('lif doctor says nothing about files in a board directory that is gone', async () => {
  const { database, root } = await boardFor('under the shared git directory');
  await addAndDie(database, 'Logged');
  await rename(database, join(root, 'moved.db'));
  await rm(join(root, '.lif'), { recursive: true });

  const mock = await runLif(root, ['doctor', '--format', 'json']);
  const { problems } = JSON.parse(mock.stdout.text);

  expect(problems.map(({ code }: { code: string }) => code)).toEqual([
    'database-unusable',
    'config-unreadable',
  ]);
});

test('a log left alone under the shared git directory stops lif init too', async () => {
  const { database, root } = await boardFor('under the shared git directory');
  await addAndDie(database, 'Logged');
  await rename(database, join(root, 'moved.db'));
  const before = await snapshot(root);

  const mock = await runLif(root, ['init']);

  expect(mock.exitCode).toBe(1);
  expect(mock.stderr.text).toContain(`${database} is missing, but its log is still there`);
  expect(await snapshot(root)).toEqual(before);
});

/**
 * A board whose database a person moved to the shared git directory without its log, which stayed in
 * the board directory and holds the task `Logged`.
 */
const logLeftBehind = async () => {
  const paths = await boardLeftBehind();
  await addAndDie(paths.from, 'Logged');
  await mkdir(dirname(paths.to));
  await rename(paths.from, paths.to);
  return { ...paths, log: `${paths.from}-wal` };
};

/** What lif says about the log that `logLeftBehind` leaves. */
const says = ({ from, log, to }: { from: string; log: string; to: string }) =>
  `The database log at ${log} has no database beside it, and can hold recent tasks. The board uses the database at ${to}. Nothing was changed. If you moved that database from ${from} and have not used lif since, move it back: run \`mv -n ${to} ${from}\`. If \`lif init\` put it there, leave it: it is a copy, and the log does not belong to it. Otherwise, move ${from}-wal and ${from}-shm elsewhere and keep the log. Do not put it beside a database that was used since, because it can damage that one. Then run the command again.`;

/** What lif says when moving the database back would not bring the tasks back. */
const withoutMoveBack = async (paths: { from: string; to: string }): Promise<string> => {
  const { from, to } = paths;
  // SQLite does not leave the same files on every system.
  const names = await readdir(dirname(from));
  const files = ['-wal', '-shm'].filter((part) => names.includes(`lif.db${part}`));
  const left = files.map((part) => `${from}${part}`).join(' and ');
  return `The database log at ${from}-wal has no database beside it, and can hold recent tasks. The board uses the database at ${to}. Nothing was changed. Move ${left} elsewhere and keep the log.`;
};

describe('a log left alone in the board directory beside a shared database', () => {
  test.each(['list', 'add Second', 'guide', 'init'])(
    'stops lif %s, names both, and no file changes',
    async (command) => {
      const paths = await logLeftBehind();
      const before = await snapshot(paths.root);

      const mock = await runLif(paths.root, command.split(' '));

      expect(mock.exitCode).toBe(1);
      expect(mock.stderr.text).toContain(says(paths));
      expect(await snapshot(paths.root)).toEqual(before);
    },
  );

  test('is a problem to lif doctor, which goes on with its other checks', async () => {
    const { from, root } = await logLeftBehind();
    await rm(join(root, '.lif', 'config.yaml'));
    const before = await snapshot(root);

    const mock = await runLif(root, ['doctor', '--format', 'json']);
    const { advice, problems } = JSON.parse(mock.stdout.text);

    expect(mock.exitCode).toBe(1);
    expect(problems.map(({ code }: { code: string }) => code)).toEqual([
      'log-without-database',
      'config-unreadable',
    ]);
    expect(problems[0].message).toContain(`${from}-wal`);
    expect(advice.map(({ code }: { code: string }) => code)).not.toContain('database-left-behind');
    expect(await snapshot(root)).toEqual(before);
  });

  test('is told to a session by the hook', async () => {
    const { log, root } = await logLeftBehind();

    const mock = await runLif(root, ['guide', '--hook']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toContain(`The database log at ${log} has no database beside it`);
  });

  test('keeps its task when the command that lif gives is run', async () => {
    const { root } = await logLeftBehind();

    const stopped = await runLif(root, ['list']);
    await runPrinted(root, stopped.stderr.text, 'mv');

    expect(await titles(root)).toEqual(['Made outside git', 'Logged']);
  });

  test.each(LATER)('keeps its task when the shared database %s', async (_, alter) => {
    const { root, to } = await logLeftBehind();
    await alter(to);

    const stopped = await runLif(root, ['list']);
    await runPrinted(root, stopped.stderr.text, 'mv');

    expect(await titles(root)).toEqual(['Made outside git', 'Logged']);
  });

  test.each([[{}], [{ TMPDIR: '/nonexistent/folder' }]])(
    'does not tell to move back a database that has a log of its own, with %j',
    async (env) => {
      const paths = await logLeftBehind();
      const old = await stat(paths.to);
      await addAndDie(paths.to, 'Later');
      await utimes(paths.to, old.atime, old.mtime);

      const mock = await runLif(paths.root, ['list'], { env });

      expect(mock.exitCode).toBe(1);
      expect(mock.stderr.text).toContain(await withoutMoveBack(paths));
      expect(mock.stderr.text).not.toContain('move it back');
    },
  );

  test.each([
    ['', {}],
    ['x', {}],
    ['', { TMPDIR: '/nonexistent/folder' }],
  ])('does not tell to move back a file that holds only "%s", with %j', async (content, env) => {
    const paths = await logLeftBehind();
    await writeFile(paths.to, content);

    const mock = await runLif(paths.root, ['list'], { env });

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(await withoutMoveBack(paths));
    expect(mock.stderr.text).not.toContain('move it back');
  });

  test('stays when the database that lif says to move back unchecked is damaged', async () => {
    const { from, root, to } = await logLeftBehind();
    await overwrite(to, 0, 16);
    // Without a folder for copies, lif cannot try the two together first.
    const stopped = await runLif(root, ['list'], { env: { TMPDIR: '/nonexistent/folder' } });
    await runPrinted(root, stopped.stderr.text, 'mv');
    const before = await contentOf(from);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`${from} is damaged (`);
    expect(await contentOf(from)).toEqual(before);
  });

  test('is out of the way once it is moved, as lif says', async () => {
    const { from, root } = await logLeftBehind();
    await Promise.all(['-wal', '-shm'].map((part) => rm(`${from}${part}`, { force: true })));

    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test('does not stop lif when it is empty', async () => {
    const { log, root } = await logLeftBehind();
    await writeFile(log, '');

    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test.each([
    ['an absolute', (kept: string) => kept],
    ['a relative', () => join('..', '..', 'kept', 'board.db')],
  ])('keeps its task when the shared database is behind %s link', async (_, linkTo) => {
    const { root, to } = await logLeftBehind();
    const kept = join(root, 'kept', 'board.db');
    await mkdir(dirname(kept));
    await rename(to, kept);
    await symlink(linkTo(kept), to);

    const stopped = await runLif(root, ['list']);
    await runPrinted(root, stopped.stderr.text, 'mv');

    expect(await titles(root)).toEqual(['Made outside git', 'Logged']);

    await runLif(root, ['init']);

    expect(await titles(root)).toEqual(['Made outside git', 'Logged']);
    expect(await Bun.file(kept).exists()).toBe(false);
  });

  test.each([
    ['an empty folder', async (path: string) => mkdir(path)],
    [
      'a folder with a database',
      async (path: string) => {
        await mkdir(path);
        await writeFile(join(path, 'lif.db'), 'Something else');
      },
    ],
  ])('does not tell to move the database to where %s is', async (_, occupy) => {
    const paths = await logLeftBehind();
    await occupy(paths.from);

    const mock = await runLif(paths.root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(await withoutMoveBack(paths));
    expect(mock.stderr.text).not.toContain('move it back');
  });

  test('does not tell to move the database back beside the mark of a relocation', async () => {
    const { from, root, to } = await killedRelocation('before');
    await rename(from, to);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(await withoutMoveBack({ from, to }));
    expect(mock.stderr.text).not.toContain('move it back');

    await Promise.all(['-wal', '-shm'].map((part) => rm(`${from}${part}`, { force: true })));

    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test('does not tell to move back a database that a relocation emptied', async () => {
    const { from, root, to } = await logLeftBehind();
    const other = await killedRelocation('after');
    await rename(other.from, to);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).not.toContain('move it back');

    await Promise.all(['-wal', '-shm'].map((part) => rm(`${from}${part}`, { force: true })));
    const next = await runLif(root, ['list']);

    expect(next.stderr.text).toContain(`The database at ${to} holds no tasks`);
  });

  test('tells to move it back when a task only holds the bytes of the mark', async () => {
    const { from, root, to } = await boardLeftBehind();
    await runKilled(
      dirname(from),
      `const { Database } = require('bun:sqlite');
       const database = new Database(${JSON.stringify(from)});
       database.run('PRAGMA wal_checkpoint(TRUNCATE)');
       database.run("INSERT INTO task (title, body, state, position, created_at) VALUES ('Logged', CAST(x'7fffffff' AS TEXT), 'todo', 9, '')");
       process.kill(process.pid, 'SIGKILL');`,
    );
    await mkdir(dirname(to));
    await rename(from, to);

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`move it back: run \`mv -n ${to} ${from}\``);
  });

  test('is found beside the missing target of a link', async () => {
    const { database, root, target } = await linkedLog('in a repository');
    const home = join(root, '.git', 'lif', 'lif.db');
    await mkdir(dirname(home));
    await rename(join(root, 'elsewhere', 'moved.db'), home);
    const before = await snapshot(root);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(
      `The database log at ${target}-wal has no database beside it`,
    );
    expect(mock.stderr.text).toContain(`run \`mv -n ${home} ${target}\``);
    expect(mock.stderr.text).not.toContain(`mv -n ${home} ${database}`);
    expect(await snapshot(root)).toEqual(before);
  });
});

/** The marked file is under the shared git directory, and the database with the task was moved. */
const emptiedUnderGit = async () => {
  const { from, root, to } = await killedRelocation('after');
  const moved = join(root, 'moved.db');
  await rename(to, moved);
  await rename(from, to);
  return { emptied: to, moved, putBack: () => rename(moved, to), root };
};
/** The git directory was moved from beside a marked file, or from beside a mark in the log. */
const emptiedWithoutGit = async (when: 'before' | 'after') => {
  const { from, root } = await killedRelocation(when);
  const moved = join(await temporaryDirectory(), 'git-aside');
  await rename(join(root, '.git'), moved);
  return { emptied: from, moved, putBack: () => rename(moved, join(root, '.git')), root };
};
/** Each state in which lif would use an emptied database, and what lif advises there. */
const EMPTIED = [
  [
    'under the shared git directory',
    emptiedUnderGit,
    'If you moved a Git directory that has them, put it back. Otherwise, first move every file in that folder whose name starts with lif.db elsewhere. Then put the database that has them there as lif.db, or a copy of it. If it has a log, put that there too and keep its ending: lif.db-wal or lif.db-journal. Without a database, lif starts an empty one.',
  ],
  [
    'without its git directory',
    () => emptiedWithoutGit('after'),
    'If you moved the .git of this folder, put it back. Otherwise, first move every file',
  ],
  [
    'with the mark in its log',
    () => emptiedWithoutGit('before'),
    'If you moved the .git of this folder, put it back. Otherwise, first move every file',
  ],
] as const;

describe('a database that a relocation emptied, where lif would use it', () => {
  test.each(
    EMPTIED.flatMap(([place, make, advice]) =>
      ['list', 'add Second', 'guide', 'init', 'doctor'].map(
        (command) => [place, command, make, advice] as const,
      ),
    ),
  )('%s, stops lif %s, is explained, and no file changes', async (_, command, make, advice) => {
    const { emptied, root } = await make();
    const before = await snapshot(root);

    const mock = await runLif(root, command.split(' '));
    const said = mock.stdout.text + mock.stderr.text;

    expect(mock.exitCode).toBe(1);
    expect(said).toContain(
      `The database at ${emptied} holds no tasks: a relocation copied them to another database and emptied this one.`,
    );
    expect(said).toContain(advice);
    expect(said).not.toContain('Run the command again');
    expect(await snapshot(root)).toEqual(before);
  });

  test.each(EMPTIED)('%s, is out of the way once the tasks are put back', async (_, make) => {
    const { putBack, root } = await make();
    await putBack();

    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test.each(EMPTIED)('%s, is out of the way once it is moved, as lif says', async (_, make) => {
    const { emptied, root } = await make();
    await Promise.all(['', '-wal', '-shm'].map((part) => rm(`${emptied}${part}`, { force: true })));

    expect(await titles(root)).toEqual([]);
  });

  test('brings every task back when the database and its log are put there, as lif says', async () => {
    const { emptied, moved, root } = await emptiedWithoutGit('after');
    // As the first command does that opens the relocated database.
    const relocated = new Database(join(moved, 'lif', 'lif.db'));
    relocated.run('PRAGMA journal_mode = WAL');
    relocated.close();
    await addAndDie(join(moved, 'lif', 'lif.db'), 'Logged');

    const { stderr } = await runLif(root, ['list']);
    await rm(emptied);
    await copyFile(join(moved, 'lif', 'lif.db'), emptied);
    await copyFile(join(moved, 'lif', 'lif.db-wal'), `${emptied}-wal`);

    expect(stderr.text).toContain('keep its ending: lif.db-wal or lif.db-journal');
    expect(await titles(root)).toEqual(['Made outside git', 'Logged']);
  });

  test('brings every task back when its log is a rollback journal, as lif says', async () => {
    const { emptied, moved, root } = await emptiedWithoutGit('after');
    const relocated = join(moved, 'lif', 'lif.db');
    await retitleAndDie(relocated, 'Not committed');

    const { stderr } = await runLif(root, ['list']);
    await rm(emptied);
    await copyFile(relocated, emptied);

    const alone = new Database(emptied, { readonly: true });
    const uncommitted = alone.query('SELECT title FROM task').all();
    alone.close();
    await copyFile(`${relocated}-journal`, `${emptied}-journal`);

    // So the titles below come from the journal.
    expect(uncommitted).toEqual([{ title: 'Not committed' }]);
    expect(stderr.text).toContain('keep its ending: lif.db-wal or lif.db-journal');
    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test('is told to a session by the hook', async () => {
    const { emptied, root } = await emptiedUnderGit();

    const mock = await runLif(root, ['guide', '--hook']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toContain(`The database at ${emptied} holds no tasks`);
  });

  test('is not offered as one to keep beside a database in the board directory', async () => {
    const { from, root, to } = await killedRelocation('after');
    await rename(from, join(root, 'emptied.db'));
    await rename(to, from);
    await rename(join(root, 'emptied.db'), to);
    await age(to);
    const before = await snapshot(root);

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`The database at ${to} holds no tasks: a relocation`);
    expect(mock.stderr.text).toContain(`The one at ${from} holds 1 task.`);
    expect(mock.stderr.text).not.toContain('is the copy');
    expect(mock.stderr.text).not.toContain(`To keep the one at ${to}`);
    expect(await snapshot(root)).toEqual(before);

    const doctor = await runLif(root, ['doctor', '--format', 'json']);

    expect(JSON.parse(doctor.stdout.text).problems).toMatchObject([{ code: 'database-emptied' }]);

    await runPrinted(root, mock.stderr.text, 'mv');

    expect(await titles(root)).toEqual(['Made outside git']);
  });

  test('names a database in the board directory that lif cannot read', async () => {
    const { from, root, to } = await killedRelocation('after');
    await rm(to);
    await rename(from, to);
    await writeFile(from, 'not a database');

    const mock = await runLif(root, ['list']);

    expect(mock.stderr.text).toContain(`The database at ${to} holds no tasks: a relocation`);
    expect(mock.stderr.text).toContain(`lif cannot tell whether the one at ${from} holds anything`);
  });

  test('is not meant when the relocation ran since the board was found', async () => {
    const { from, root } = await killedRelocation('after');
    const messages: string[] = [];
    const probe = new Application('probe', { description: 'Uses a board found earlier.' }).action(
      async ({ host }) => {
        // As a command found it before the folder was a repository.
        const board = {
          configured: true,
          database: from,
          databaseHome: from,
          directory: dirname(from),
          exists: true,
        };
        try {
          await refuseSplitBoard(host, board, { creating: false });
        } catch (error) {
          messages.push(String(error));
        }
      },
    );

    await probe.run({ process: mockIn(root) });

    expect(messages).toEqual([
      expect.stringContaining('was relocated while this command ran. Run the command again.'),
    ]);
  });
});

describe('a relocation that was killed once the old database was retired', () => {
  test.each(['before', 'after'] as const)(
    'leaves the mark where the tests need it, %s the old database is closed',
    async (when) => {
      const { from } = await killedRelocation(when);
      const header = await readFile(from);
      const log = (await Bun.file(`${from}-wal`).exists())
        ? await stat(`${from}-wal`)
        : { size: 0 };

      expect(header.readInt32BE(60) === 2_147_483_647).toBe(when === 'after');
      expect(log.size > 0).toBe(when === 'before');
    },
  );

  test.each(['before', 'after'] as const)(
    'lets lif go on after the advice on a damaged database, killed %s the close',
    async (when) => {
      const { root, to } = await killedRelocation(when);
      await replaceDatabase(to, 'not a database, '.repeat(100));
      await age(to);

      const damaged = await runLif(root, ['list']);

      expect(damaged.stderr.text).toContain(`The database at ${to} is damaged`);

      await rm(dirname(to), { recursive: true });
      const listed = await runLif(root, ['list', '--format', 'json']);

      expect(listed.stderr.text).toBe('');
      expect(listed.stdout.text.trim()).toBe('[]');

      await runLif(root, ['add', 'New']);

      expect(await titles(root)).toEqual(['New']);
    },
  );

  test.each(['before', 'after'] as const)(
    'leaves nothing for lif init to relocate, killed %s the close',
    async (when) => {
      const { root, to } = await killedRelocation(when);
      await rm(dirname(to), { recursive: true });

      const mock = await runLif(root, ['init']);
      const checked = await runLif(root, ['doctor']);

      expect(mock.exitCode).toBe(0);
      expect(mock.stdout.text).toContain('A board already exists');
      expect(checked.stdout.text).not.toContain("The board's database is still in");
      expect(await titles(root)).toEqual([]);
    },
  );

  test.each(['before', 'after'] as const)(
    'is not relocated by a run that found the board earlier, killed %s the close',
    async (when) => {
      const paths = await killedRelocation(when);
      await rm(dirname(paths.to), { recursive: true });

      await expect(relocateDatabase(leftBehind(paths))).rejects.toThrow(
        'was relocated while this command ran',
      );

      expect(await databaseFiles(dirname(paths.to))).toEqual([]);
    },
  );
});

test('a retired database without a config, below the top folder, is no board', async () => {
  const { root } = await killedRelocation('before');
  const parent = await temporaryDirectory();
  await runGit(parent, 'init', '-q');
  await runLif(parent, ['init', '--prefix', 'top']);
  const inner = join(parent, 'inner');
  await mkdir(inner);
  await rename(join(root, '.lif'), join(inner, '.lif'));
  await rm(join(inner, '.lif', 'config.yaml'));

  expect(await titles(inner)).toEqual([]);
});

describe('a database of one byte', () => {
  test.each([['list'], ['init'], ['doctor']])(
    'left behind stops lif %s, and its log stays',
    async (command) => {
      const { from, root } = await boardLeftBehind();
      await addAndDie(from, 'Logged');
      await writeFile(from, 'S');
      const before = await snapshot(root);

      const mock = await runLif(root, [command]);

      expect(mock.exitCode).toBe(1);
      expect(`${mock.stdout.text}${mock.stderr.text}`).toContain(
        `The database at ${from} is damaged (it holds only one byte)`,
      );
      expect(await snapshot(root)).toEqual(before);
    },
  );

  test('is damaged where it belongs, and its log stays', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'First']);
    const file = join(primary, '.git', 'lif', 'lif.db');
    await addAndDie(file, 'Logged');
    await writeFile(file, 'S');
    const before = await snapshot(dirname(file));

    const mock = await runLif(primary, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`The database at ${file} is damaged`);
    expect(await snapshot(dirname(file))).toEqual(before);
  });

  test('beside a log is not passed over for the database where it belongs', async () => {
    const { from, root } = await bothDatabases();
    await addAndDie(from, 'Logged');
    await writeFile(from, 'S');

    const mock = await runLif(root, ['list']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain(`cannot tell whether the one at ${from} holds anything`);
  });
});
