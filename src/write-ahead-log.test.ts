import { Database } from 'bun:sqlite';
import { describe, expect, spyOn, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { temporaryDirectory } from './testing';
import { joinLog, readLog, stateOfLog } from './write-ahead-log';

/** The size of the header of a log, and of a frame with its page. */
const HEADER_BYTES = 32;
const FRAME_BYTES = 24 + 4096;

/**
 * The write-ahead log that `script` leaves when the process that runs it is killed. The script has
 * the `database`, in write-ahead mode, with the table `t`.
 */
const logOf = async (script: string): Promise<string> => {
  const root = await temporaryDirectory();
  const file = join(root, 'a.db');
  const ran = Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      '-e',
      `const { Database } = require('bun:sqlite');
       const database = new Database(${JSON.stringify(file)});
       database.run('PRAGMA journal_mode = WAL');
       database.run('CREATE TABLE t (a)');
       const add = (rows) => {
         for (let row = 0; row < rows; row += 1) database.run("INSERT INTO t VALUES (hex(zeroblob(900)))");
       };
       ${script}
       process.kill(process.pid, 'SIGKILL');`,
    ],
    { cwd: root, stderr: 'inherit' },
  );
  await ran.exited;

  expect(ran.signalCode).toBe('SIGKILL');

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

    expect(await readLog(log)).toEqual({ hasCommit });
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

    expect(await readLog(log)).toEqual({ hasCommit: true });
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
    const file = size === undefined ? `${log}-missing` : log;
    if (size !== undefined) {
      await writeFile(log, bytes.subarray(0, size));
    }

    expect(await readLog(file)).toEqual({ hasCommit: false });
  });

  test('is damaged wherever a damaged frame makes SQLite read less', async () => {
    const log = await logOf('add(6);');
    const database = log.slice(0, -'-wal'.length);
    const [file, whole] = await Promise.all([readFile(database), readFile(log)]);
    const frames = (whole.length - HEADER_BYTES) / FRAME_BYTES;

    expect(frames).toBeGreaterThan(6);

    for (let frame = 0; frame < frames; frame += 1) {
      const at = HEADER_BYTES + frame * FRAME_BYTES + 1000;
      const bytes = Buffer.from(whole).fill('X', at, at + 8);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each round uses the same files.
      await Promise.all([writeFile(database, file), writeFile(log, bytes)]);

      expect(stateOfLog(bytes).damage).toBe('SQLite cannot read every change in it');
      expect(rowsIn(database)).toBeLessThan(6);
    }
  });

  test('of zeros is damaged, although the checksum of zeros is zero', async () => {
    const log = await logOf('add(1);');
    const bytes = await readFile(log);
    await writeFile(log, bytes.fill(0, 0, HEADER_BYTES));

    const found = await readLog(log);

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
      expect(await readLog(log)).toEqual({ hasCommit: true });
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
    const file = log.slice(0, -'-wal'.length);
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
