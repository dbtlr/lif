import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import {
  chmod,
  copyFile,
  link,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { Board } from './board';
import { MIGRATIONS } from './migrations';
import { DatabaseError, openStore, relocateDatabase, write } from './store';
import {
  boardLeftBehind,
  boardWithWorktree,
  onTerminal,
  runLif,
  snapshot,
  temporaryDirectory,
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

const titles = async (cwd: string): Promise<string[]> => {
  const mock = await runLif(cwd, ['list', '--format', 'json']);
  return JSON.parse(mock.stdout.text).map((task: { title: string }) => task.title);
};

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

  test('is not used when a database is also where it belongs', async () => {
    const { root, to } = await boardLeftBehind();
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
