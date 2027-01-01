import { Database } from 'bun:sqlite';
import { describe, expect, spyOn, test } from 'bun:test';
import { chmod, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { temporaryDirectory, withoutCounting } from './testing';
import { joinLog, readLog, stateOfLog } from './write-ahead-log';

/** The size of the header of a log, and of a frame with its page. */
const HEADER_BYTES = 32;
const FRAME_BYTES = 24 + 4096;

/** Runs `script` with the `database` at `file` in a process that is then killed. */
const runKilled = async (file: string, script: string): Promise<void> => {
  const ran = Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      '-e',
      `const { Database } = require('bun:sqlite');
       const database = new Database(${JSON.stringify(file)});
       ${script}
       process.kill(process.pid, 'SIGKILL');`,
    ],
    { cwd: dirname(file), stderr: 'inherit' },
  );
  await ran.exited;

  expect(ran.signalCode).toBe('SIGKILL');
};

/**
 * The write-ahead log that `script` leaves when the process that runs it is killed. The script has
 * the `database`, in write-ahead mode, with the table `t`.
 */
const logOf = async (script: string): Promise<string> => {
  const root = await temporaryDirectory();
  const file = join(root, 'a.db');
  await runKilled(
    file,
    `database.run('PRAGMA journal_mode = WAL');
     database.run('CREATE TABLE t (a)');
     const add = (rows) => {
       for (let row = 0; row < rows; row += 1) database.run("INSERT INTO t VALUES (hex(zeroblob(900)))");
     };
     ${script}`,
  );
  return `${file}-wal`;
};

/** How many rows SQLite reads, which are none when the log holds the table and SQLite passes over it. */
const rowsIn = (file: string): number => {
  const database = new Database(file);
  try {
    return database.query<{ rows: number }, []>('SELECT count(*) AS rows FROM t').get()?.rows ?? 0;
  } catch {
    return 0;
  } finally {
    database.close();
  }
};

/** Changes the bytes of the file at `path` in place. */
const change = async (path: string, edit: (bytes: Buffer) => unknown): Promise<void> => {
  const bytes = await readFile(path);
  edit(bytes);
  await writeFile(path, bytes);
};

/** The database whose log is at `log`. */
const databaseOf = (log: string): string => log.slice(0, -'-wal'.length);

const START_AGAIN = "database.run('PRAGMA wal_checkpoint(RESTART)');";

/** Writes more than the cache holds, so that frames without a commit reach the log. */
const UNFINISHED = `database.run('PRAGMA cache_size = 1');
  database.run('PRAGMA cache_spill = 1');
  database.run('BEGIN');
  add(60);`;

/** The logs that a killed writer leaves, each with whether it holds a commit that SQLite reads. */
const WHOLE = [
  ['ends with a commit', 'add(5);', true],
  ['ends in an unfinished change', `add(5); ${UNFINISHED}`, true],
  ['holds the commits of an earlier round after its own', `add(9); ${START_AGAIN} add(2);`, true],
  [
    'holds only an unfinished change before the commits of an earlier round',
    `add(200); ${START_AGAIN} ${UNFINISHED}`,
    false,
  ],
] as const;

describe('the write-ahead log of a killed writer', () => {
  test.each(WHOLE)('that %s is not damaged', async (_, script, hasCommit) => {
    const log = await logOf(script);

    expect(await readLog(databaseOf(log))).toEqual({ hasCommit });
  });

  test('that holds commits of an earlier round has them after its own', async () => {
    const log = await logOf(WHOLE[2][1]);
    const bytes = await readFile(log);
    const last = bytes.subarray(bytes.length - FRAME_BYTES);

    // The mark of a commit, and salts that are not those of the header.
    expect(last.readUInt32BE(4)).toBeGreaterThan(0);
    expect(last.subarray(8, 16)).not.toEqual(bytes.subarray(16, 24));
  });

  test('that stops in the middle of a frame is not damaged', async () => {
    const log = await logOf('add(5);');
    const bytes = await readFile(log);
    await writeFile(log, bytes.subarray(0, -100));

    expect(await readLog(databaseOf(log))).toEqual({ hasCommit: true });
  });
});

describe('a write-ahead log', () => {
  test.each([
    ['is missing', undefined],
    ['is empty', 0],
    ['is shorter than its header', HEADER_BYTES - 1],
    ['has nothing after its header', HEADER_BYTES],
  ])('that %s holds no commit and is not damaged', async (_, size) => {
    const log = await logOf('add(1);');
    const bytes = await readFile(log);
    const file = size === undefined ? `${databaseOf(log)}-missing` : databaseOf(log);
    if (size !== undefined) {
      await writeFile(log, bytes.subarray(0, size));
    }

    expect(await readLog(file)).toEqual({ hasCommit: false });
  });

  test('is damaged wherever a damaged frame makes SQLite read less', async () => {
    const log = await logOf('add(6);');
    const database = databaseOf(log);
    const [file, whole] = await Promise.all([readFile(database), readFile(log)]);
    const frames = (whole.length - HEADER_BYTES) / FRAME_BYTES;

    expect(frames).toBeGreaterThan(6);

    for (let frame = 0; frame < frames; frame += 1) {
      const at = HEADER_BYTES + frame * FRAME_BYTES + 1000;
      const bytes = Buffer.from(whole).fill('X', at, at + 8);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each round uses the same files.
      await Promise.all([writeFile(database, file), writeFile(log, bytes)]);

      expect(stateOfLog(bytes, new Uint8Array()).damage).toBe(
        'SQLite cannot read every change in it',
      );
      expect(rowsIn(database)).toBeLessThan(6);
    }
  });

  test('is damaged when a frame before the last commit lost its salts, which no checksum covers', async () => {
    const log = await logOf('add(6);');
    await change(log, (bytes) =>
      bytes.fill(0, HEADER_BYTES + 3 * FRAME_BYTES + 8, HEADER_BYTES + 3 * FRAME_BYTES + 16),
    );

    const { damage } = await readLog(databaseOf(log));

    expect(damage).toBe('SQLite cannot read every change in it');
    expect(rowsIn(databaseOf(log))).toBeLessThan(6);
  });

  test('of zeros is damaged, although the checksum of zeros is zero', async () => {
    const log = await logOf('add(1);');
    const bytes = await readFile(log);
    await writeFile(log, bytes.fill(0, 0, HEADER_BYTES));

    const found = await readLog(databaseOf(log));

    expect(found.damage).toBe('its header is not valid');
  });

  test('is read again when it looks damaged, because another process can be writing it', async () => {
    const log = await logOf('add(5);');
    const whole = await readFile(log);
    await writeFile(log, Buffer.from(whole).fill('X', 100, 110));
    const sleep = spyOn(Bun, 'sleep').mockImplementation(async () => {
      await writeFile(log, whole);
    });

    try {
      expect(await readLog(databaseOf(log))).toEqual({ hasCommit: true });
      expect(sleep).toHaveBeenCalledTimes(1);
    } finally {
      sleep.mockRestore();
    }
  });
});

test.each(WHOLE)(
  'a log that %s joins with its database to what SQLite reads',
  async (_, script) => {
    const log = await logOf(script);
    const file = databaseOf(log);
    const bytes = joinLog(await readFile(file), await readFile(log));
    // The two bytes that say that a database has a write-ahead log, which one in memory cannot.
    const joined = Database.deserialize(bytes.fill(1, 18, 20));
    const count = joined.query<{ rows: number }, []>('SELECT count(*) AS rows FROM t').get();
    const checked = joined.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get();
    joined.close();

    expect(checked?.integrity_check).toBe('ok');
    expect(count?.rows).toBeGreaterThan(0);
    expect(count?.rows).toBe(rowsIn(file));
  },
);

const LONG = `INSERT INTO t VALUES ('${'x'.repeat(20_000)}')`;
const SHORT = "INSERT INTO t VALUES ('short')";

/**
 * The files of a database after the commit `LONG` was written and never counted, and `SHORT` was written over its
 * start. In a `later` round of the log, older commits were there before. The database stays open until the files
 * are copied, as if every process was killed.
 */
const uncounted = async ({ later = false, times = 1 } = {}): Promise<string> => {
  const root = await temporaryDirectory();
  const file = join(root, 'open.db');
  const held = new Database(file);
  held.run('PRAGMA journal_mode = WAL');
  held.run('CREATE TABLE t (a)');
  held.run(SHORT);
  if (later) {
    held.run('PRAGMA wal_checkpoint(RESTART)');
    held.run(SHORT);
  }
  for (let time = times; time > 0; time -= 1) {
    const writer = new Database(file);
    const row = LONG.replace(/x+/, 'x'.repeat(20_000 * time));
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each commit goes over the one before it.
    await withoutCounting(file, () => {
      writer.run(row);
    });
    writer.close();
  }
  const next = new Database(file);
  next.run(SHORT);
  const killed = join(root, 'a.db');
  await Promise.all(
    ['', '-wal', '-shm'].map((part) => copyFile(`${file}${part}`, `${killed}${part}`)),
  );
  next.close();
  held.close();
  return killed;
};

/** Writes the number `value` at `at` into both copies of the header of an index. */
const inBoth = (at: number, value: number) => (bytes: Buffer) => {
  bytes.writeUInt32LE(value, at);
  bytes.writeUInt32LE(value, at + 48);
};

test('a log that changes again while it is read is read until it holds still', async () => {
  const log = await logOf('add(5);');
  const whole = await readFile(log);
  const damaged = [100, 200].map((at) => Buffer.from(whole).fill('X', at, at + 10));
  await writeFile(log, damaged[0] ?? '');
  const next = [damaged[1] ?? '', whole];
  const sleep = spyOn(Bun, 'sleep').mockImplementation(async () => {
    await writeFile(log, next.shift() ?? whole);
  });

  try {
    expect(await readLog(databaseOf(log))).toEqual({ hasCommit: true });
    expect(sleep).toHaveBeenCalledTimes(2);
  } finally {
    sleep.mockRestore();
  }
});

describe('a commit that was never counted, behind the ones that SQLite reads', () => {
  test.each([{ later: false }, { later: true }])('is no damage, %o', async (round) => {
    const file = await uncounted(round);

    expect(await readLog(file)).toEqual({ hasCommit: true, hasLeftover: true });
    expect(rowsIn(file)).toBe(round.later ? 3 : 2);
  });

  test.each([
    ['is missing', (path: string) => rm(path)],
    ['cannot be read', (path: string) => chmod(path, 0o000)],
    ['is cut short', (path: string) => writeFile(path, new Uint8Array(50))],
    [
      'has two copies that differ',
      (path: string) => change(path, (bytes) => bytes.writeUInt32LE(9, 8)),
    ],
    [
      'is not ready',
      (path: string) => change(path, (bytes) => bytes.fill(0, 12, 13).fill(0, 60, 61)),
    ],
    ['has another format', (path: string) => change(path, inBoth(0, 1))],
    ['is of another round', (path: string) => change(path, inBoth(32, 1))],
    ['counts more than SQLite reads', (path: string) => change(path, inBoth(16, 9))],
    ['was made again', (path: string) => change(path, inBoth(8, 0))],
    ['was made again and counted one commit', (path: string) => change(path, inBoth(8, 1))],
  ])('is taken for damage when the index %s', async (_, spoil) => {
    const file = await uncounted();
    await spoil(`${file}-shm`);

    const { damage } = await readLog(file);

    expect(damage).toBe('SQLite cannot read every change in it');
  });

  test('is taken for damage in a later round when the index counted only what is there', async () => {
    const file = await uncounted({ later: true });
    // Two commits of this round can be read. An index made again in this round counts no more than those.
    await change(`${file}-shm`, inBoth(8, 2));

    const { damage } = await readLog(file);

    expect(damage).toBeString();
  });

  test('is taken for damage when SQLite reads nothing before it and the index was made again', async () => {
    const log = await logOf("database.run('PRAGMA wal_checkpoint(TRUNCATE)'); add(1);");
    await change(log, (bytes) => bytes.fill('X', HEADER_BYTES + 1000, HEADER_BYTES + 1008));
    // The same in the first round of a log, whose sequence number is in its header.
    const first = await logOf('');
    await change(first, (bytes) => bytes.fill('X', HEADER_BYTES + 1000, HEADER_BYTES + 1008));
    for (const path of [log, first]) {
      new Database(databaseOf(path), { readonly: true }).query('PRAGMA user_version').get();
      // oxlint-disable-next-line eslint/no-await-in-loop -- Two logs.
      const { damage } = await readLog(databaseOf(path));

      expect(damage).toBeString();
    }
  });

  test('is taken for damage when there is more than one', async () => {
    const file = await uncounted({ times: 2 });

    const { damage } = await readLog(file);

    expect(damage).toBeString();
  });

  test('is taken for damage once a program that only reads made the index again', async () => {
    const file = await uncounted();
    const reader = new Database(file, { readonly: true });
    reader.query('SELECT * FROM t').all();
    reader.close();

    const { damage } = await readLog(file);

    expect(damage).toBeString();
  });
});

/** Leaves a log of five commits in a later round, damages the frame at `frame`, and runs `then` on it. */
const damagedAndThen = async (frame: number, then: string): Promise<string> => {
  const log = await logOf(`add(9); ${START_AGAIN} for (let i = 0; i < 5; i += 1) add(1);`);
  await change(log, (bytes) => {
    const at = HEADER_BYTES + frame * FRAME_BYTES + 1000;
    bytes.fill('X', at, at + 8);
  });
  if (then !== '') {
    await runKilled(databaseOf(log), then);
  }
  return log;
};

describe('counted commits behind a damaged one', () => {
  test.each(
    [
      ['nothing happened since', ''],
      ['another program read', "database.query('SELECT 1 FROM sqlite_schema').get();"],
      ['another program wrote', "database.run('INSERT INTO t VALUES (1)');"],
    ].flatMap(([name = '', then = '']) => [0, 1, 2].map((frame) => [name, frame, then] as const)),
  )('stay damage when %s, at frame %d', async (_, frame, then) => {
    const log = await damagedAndThen(frame, then);

    const { damage } = await readLog(databaseOf(log));

    expect(damage).toBe('SQLite cannot read every change in it');
  });
});

test('a log that was emptied meanwhile joins with its database to the database alone', async () => {
  const log = await logOf('add(2);');
  const file = await readFile(databaseOf(log));

  expect(joinLog(file, Buffer.alloc(0))).toEqual(file);
});
