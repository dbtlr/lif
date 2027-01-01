/**
 * Asks a database how many tasks it holds and changes nothing on the disk around it. SQLite reads a
 * database in write-ahead mode only with files that it makes beside it, and told not to make them it
 * skips the log, which can hold the only copy of a task. So the question goes to a copy: in memory,
 * or in the temporary folder when there is a log to read with it.
 */
import { Database, SQLiteError } from 'bun:sqlite';
import { chmod, copyFile, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { Host } from '@loomcli/core';

import { canBeFile, codeOf, endOfLink, isSame, isSymbolicLink } from './files';
import { MIGRATIONS, RELOCATED_VERSION } from './migrations';
import { indexOf, readLog, stateOfLog } from './write-ahead-log';
import type { LogState } from './write-ahead-log';

/** What makes a database one that lif never passes over, as a condition in SQL: anything recorded. */
const IS_KEPT =
  'EXISTS (SELECT 1 FROM task) OR EXISTS (SELECT 1 FROM task_group) OR EXISTS (SELECT 1 FROM project_direction)';

/** How long to wait for a moment in which no other process changes the files. */
const CHANGE_TIMEOUT_MS = 2000;

/** The endings of the logs of a database. The index of the log is made again when it is missing. */
const LOGS = ['-wal', '-journal'];

/** The endings of the files that hold what a database holds. */
const PARTS = ['', ...LOGS];

export type TaskCount =
  | {
      readonly tasks: number;
      readonly isKept: boolean;
      /** An empty file, with no log beside it. It holds nothing, and is no whole database. */
      readonly isEmptyFile?: true;
      /** A relocation emptied it and marked it as relocated, so it is no database any more. */
      readonly isRetired?: true;
    }
  /** Why lif cannot tell, to follow "because", and what would let it, where something would. */
  | { readonly unknown: string; readonly remedy?: string };

const NONE: TaskCount = { isKept: false, tasks: 0 };

/** The state of the files of the database at `path`, which differs once one of them was changed. */
const stateOf = async (path: string): Promise<string> => {
  const states = await Promise.all(
    PARTS.map(async (part) => {
      try {
        const { ctimeMs, ino, mtimeMs, size } = await stat(`${path}${part}`);
        return [ino, size, mtimeMs, ctimeMs].join(' ');
      } catch (error) {
        if (codeOf(error) === 'ENOENT') {
          return 'none';
        }
        throw error;
      }
    }),
  );
  return states.join('\n');
};

/** Copies the files of the database at `path`. Answers `false` when they changed meanwhile. */
const copyDatabase = async (path: string, to: string): Promise<boolean> => {
  const before = await stateOf(path);
  await Promise.all(
    PARTS.map(async (part) => {
      try {
        await copyFile(`${path}${part}`, `${to}${part}`);
        // A copy has the permissions of its original, which can be read-only.
        await chmod(`${to}${part}`, 0o600);
      } catch (error) {
        if (codeOf(error) !== 'ENOENT') {
          throw error;
        }
      }
    }),
  );
  return (await stateOf(path)) === before;
};

/** The size of a file, or 0 when it is not there. */
const sizeOf = async (path: string): Promise<number> => {
  try {
    const { size } = await stat(path);
    return size;
  } catch (error) {
    if (codeOf(error) === 'ENOENT') {
      return 0;
    }
    throw error;
  }
};

/** The size of the header that every whole database starts with. */
const HEADER_BYTES = 100;

/**
 * Opens the `bytes` of a database file in memory, or answers `undefined` when they are too few to be
 * a database. This does not read the log of the file.
 */
export const openInMemory = (bytes: Buffer): Database | undefined => {
  if (bytes.length < HEADER_BYTES) {
    return undefined;
  }
  // The two bytes that say whether a database has a write-ahead log, which one in memory cannot.
  bytes.fill(1, 18, 20);
  return Database.deserialize(bytes, { strict: true });
};

/** Whether a database has neither tables nor a version, which one that a relocation emptied has. */
export const isWithoutTables = (database: Database): boolean =>
  database
    .query(
      'SELECT 1 FROM sqlite_schema UNION ALL SELECT 1 FROM pragma_user_version WHERE user_version <> 0',
    )
    .get() === null;

/**
 * Counts in a copy, which is brought to the schema of this lif so that every table is there. `log` is
 * what the log beside it says, which SQLite does not.
 */
const countIn = (database: Database, log: LogState = { hasCommit: false }): TaskCount => {
  try {
    const row = database.query<{ user_version: number }, []>('PRAGMA user_version').get();
    const version = row?.user_version ?? 0;
    if (version === RELOCATED_VERSION) {
      return { ...NONE, isRetired: true };
    }
    if (version > MIGRATIONS.length) {
      return { remedy: 'upgrade lif', unknown: 'a newer lif wrote it' };
    }
    if (log.damage !== undefined) {
      return { unknown: 'its log is damaged' };
    }
    // A damaged page can look like an empty table.
    const checked = database.query<{ quick_check: string }, []>('PRAGMA quick_check(1)').get();
    if (checked?.quick_check !== 'ok') {
      return { unknown: 'it is damaged' };
    }
    // Every commit of lif that records something comes with the tables, or after them.
    if (log.hasCommit && isWithoutTables(database)) {
      return { unknown: 'it is damaged' };
    }
    for (const migration of MIGRATIONS.slice(version)) {
      database.run(migration);
    }
    const found = database
      .query<{ isKept: number; tasks: number }, []>(
        `SELECT count(*) AS tasks, (${IS_KEPT}) AS isKept FROM task`,
      )
      .get();
    return { isKept: found?.isKept === 1, tasks: found?.tasks ?? 0 };
  } finally {
    database.close();
  }
};

/** Counts in the copy at `file`, whose log says `log`, or says that it is damaged. */
const countOrUnknown = (file: string, log?: LogState): TaskCount => {
  try {
    return countIn(new Database(file, { create: false, readwrite: true, strict: true }), log);
  } catch (error) {
    if (error instanceof SQLiteError) {
      return { unknown: 'it is damaged' };
    }
    throw error;
  }
};

/** Counts once, or answers `undefined` when another process changed the files meanwhile. */
const tryCount = async (path: string, tmpdir: string): Promise<TaskCount | undefined> => {
  const before = await stateOf(path);
  const logs = await Promise.all(LOGS.map((log) => sizeOf(`${path}${log}`)));
  const hasLog = logs.some((size) => size > 0);
  const size = await sizeOf(path);
  // SQLite would find nothing in either, and the log beside it can still hold tasks.
  if (size === 0) {
    return hasLog ? { unknown: 'it is damaged (it is empty)' } : { ...NONE, isEmptyFile: true };
  }
  if (size === 1) {
    return { unknown: 'it is damaged' };
  }
  if (!hasLog) {
    const copy = openInMemory(await readFile(path));
    const count: TaskCount = copy === undefined ? { unknown: 'it is damaged' } : countIn(copy);
    return (await stateOf(path)) === before ? count : undefined;
  }
  const folder = await mkdtemp(join(tmpdir, 'lif-'));
  try {
    const copy = join(folder, basename(path));
    if (!(await copyDatabase(path, copy))) {
      return undefined;
    }
    const log = Bun.file(`${copy}-wal`);
    const bytes = (await log.exists()) ? await log.bytes() : new Uint8Array();
    const index = await indexOf(path);
    // A commit since the copy was made would be in the index, and not in the log of the copy.
    if ((await stateOf(path)) !== before) {
      return undefined;
    }
    // Before it is opened, because SQLite writes over what it passes over.
    const state = stateOfLog(bytes, index);
    return countIn(new Database(copy, { create: false, readwrite: true, strict: true }), state);
  } finally {
    await rm(folder, { force: true, recursive: true });
  }
};

/** What an error from SQLite or the file system says about the count, or `undefined` for any other. */
const unreadable = (error: unknown, tmpdir: string): TaskCount | undefined => {
  if (error instanceof SQLiteError) {
    return { unknown: `lif cannot read it (${error.code ?? 'SQLITE_ERROR'}: ${error.message})` };
  }
  return error instanceof Error && 'syscall' in error
    ? {
        remedy: `let lif read that file, and write the folder ${tmpdir}`,
        unknown: `lif cannot read it through a copy in ${tmpdir} (${codeOf(error)})`,
      }
    : undefined;
};

/** How many tasks the database at `file` holds. One that is gone holds none. */
export const countTasks = async (
  { tmpdir }: Pick<Host, 'tmpdir'>,
  file: string,
): Promise<TaskCount> => {
  const deadline = Date.now() + CHANGE_TIMEOUT_MS;
  try {
    // SQLite keeps the log beside the file that a symbolic link leads to.
    const path = await realpath(file);
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each try waits for the one before it.
      const count = await tryCount(path, tmpdir);
      if (count !== undefined) {
        return count;
      }
      if (Date.now() > deadline) {
        return { unknown: 'another process keeps changing it' };
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await Bun.sleep(10);
    }
  } catch (error) {
    if (codeOf(error) === 'ENOENT' && !(await Bun.file(file).exists())) {
      return NONE;
    }
    const count = unreadable(error, tmpdir);
    if (count === undefined) {
      throw error;
    }
    return count;
  }
};

/** The mark of a relocation as SQLite writes it, and where a database holds it. */
const MARK = Buffer.alloc(4);
MARK.writeInt32BE(RELOCATED_VERSION);
const MARK_AT = 60;

/** Whether the mark of a relocation can be anywhere in a log of the database at `path`. */
const canLogBeMarked = async (path: string): Promise<boolean> => {
  const logs = await Promise.all(
    LOGS.map(async (log) => {
      const found = Bun.file(`${path}${log}`);
      return (await found.exists()) && Buffer.from(await found.bytes()).includes(MARK);
    }),
  );
  return logs.includes(true);
};

/**
 * Whether the mark of a relocation can be on the database at `file`: in its header, or anywhere in a
 * log. It opens nothing, so it is cheap enough to ask before every command.
 */
const canBeMarked = async (file: string): Promise<boolean> => {
  try {
    const path = await realpath(file);
    const header = await Bun.file(path)
      .slice(MARK_AT, MARK_AT + MARK.length)
      .bytes();
    return MARK.equals(header) || (await canLogBeMarked(path));
  } catch (error) {
    return codeOf(error) !== 'ENOENT';
  }
};

/**
 * Whether a relocation retired the database at `file`. One that was killed can leave the mark in the
 * log alone, so the two are read together. Answers `false` when lif cannot tell.
 */
export const isRetired = async (host: Pick<Host, 'tmpdir'>, file: string): Promise<boolean> => {
  if (!(await canBeMarked(file))) {
    return false;
  }
  const count = await countTasks(host, file);
  return 'tasks' in count && count.isRetired === true;
};

/** What lif records once and never changes or removes: each task and each entry of a log, with its time. */
const recordsIn = (database: Database): string[] =>
  database
    .query<{ record: string }, []>(
      `SELECT 'task ' || number || ' ' || created_at AS record FROM task
       UNION ALL SELECT 'entry ' || entry || ' ' || at FROM log`,
    )
    .all()
    .map(({ record }) => record);

/**
 * Whether the copy at `joined` is whole, and has every record of the one at `alone`. When that one is
 * damaged, its records are not compared.
 */
const keepsRecords = (joined: string, alone: string): boolean => {
  const together = new Database(joined, { strict: true });
  try {
    const row = together.query<{ integrity_check: string }, []>('PRAGMA integrity_check(1)').get();
    if (row?.integrity_check !== 'ok') {
      return false;
    }
    // A lif that was killed while it closed the database leaves a file that only its log makes whole.
    if ('unknown' in countOrUnknown(alone)) {
      return true;
    }
    const kept = new Set(recordsIn(together));
    const before = new Database(alone, { strict: true });
    try {
      return recordsIn(before).every((record) => kept.has(record));
    } finally {
      before.close();
    }
  } finally {
    together.close();
  }
};

/**
 * Whether nothing shows that the database at `file` and the log that is alone at the place of `missing`
 * do not belong together. Tried on copies, they make a whole database. It keeps every task, and every
 * entry of a task's log, that the one at `file` holds, unless that one is damaged by itself: then they are
 * not compared. Groups, directions, tags, and edited text never are, and neither are the dates of the files: a plain copy, and a lif that was killed while it
 * closed the database, both leave one that is newer than its log. Answers `undefined` when lif cannot
 * make the copies.
 */
export const canBelongTogether = async (
  { tmpdir }: Pick<Host, 'tmpdir'>,
  file: string,
  missing: string,
): Promise<boolean | undefined> => {
  // Its own log says that it was used since, and would be parted from it or replaced.
  if ((await leftOf(file)) !== undefined) {
    return false;
  }
  let folder: string | undefined;
  try {
    // SQLite takes such a file for an empty database, and lif stops for it as damaged.
    if ((await sizeOf(file)) < 2) {
      return false;
    }
    // lif stops for such a log beside its database too, so the two would not work.
    const state = await readLog(missing);
    if (state.damage !== undefined) {
      return false;
    }
    folder = await mkdtemp(join(tmpdir, 'lif-'));
    const joined = join(folder, basename(missing));
    const alone = `${joined}-by-itself`;
    await Promise.all(
      [alone, joined].map(async (copy) => {
        await copyFile(file, copy);
        await chmod(copy, 0o600);
      }),
    );
    await Promise.all(
      LOGS.map(async (log) => {
        if (await Bun.file(`${missing}${log}`).exists()) {
          await copyFile(`${missing}${log}`, `${joined}${log}`);
          await chmod(`${joined}${log}`, 0o600);
        }
      }),
    );
    const count = countOrUnknown(joined, state);
    return 'tasks' in count && count.isRetired !== true && keepsRecords(joined, alone);
  } catch (error) {
    if (error instanceof SQLiteError) {
      return false;
    }
    return undefined;
  } finally {
    if (folder !== undefined) {
      await rm(folder, { force: true, recursive: true });
    }
  }
};

/**
 * Whether to offer to move the database at `file` back beside the log at the place of `missing`. Where
 * lif cannot try the two on copies, only the mark of a relocation speaks against it.
 */
export const canRejoin = async (
  host: Pick<Host, 'tmpdir'>,
  file: string,
  missing: string,
): Promise<boolean> =>
  (await canBelongTogether(host, file, missing)) ??
  (!(await canBeMarked(file)) && !(await canLogBeMarked(missing).catch(() => true)));

/** The endings of every file that SQLite keeps beside a database. */
const BESIDE = [...LOGS, '-shm'];

/** A log that holds something, and that the database in use does not read. */
export type LoneLog = {
  /** The path that the log is named after, whether or not something is there. */
  readonly database: string;
  /** Every file that SQLite keeps beside that path and that is there, the log included. */
  readonly files: readonly string[];
  readonly log: string;
};

/**
 * The files beside the path `database` that are named after it, when one is a log that holds something.
 * A link to a file beside the database at `inUse` is left out, because that one is in use.
 */
const leftOf = async (database: string, inUse?: string): Promise<LoneLog | undefined> => {
  const found = await Promise.all(
    BESIDE.map(async (ending) => {
      const path = `${database}${ending}`;
      if (inUse !== undefined && (await isSame(path, `${inUse}${ending}`))) {
        return [];
      }
      try {
        const file = await stat(path);
        return file.isFile() ? [{ holds: LOGS.includes(ending) && file.size > 0, path }] : [];
      } catch {
        return [];
      }
    }),
  );
  const files = found.flat();
  const log = files.find(({ holds }) => holds);
  return log && { database, files: files.map(({ path }) => path), log: log.path };
};

/**
 * The log that a missing database at `path` left behind, or `undefined`. When a symbolic link is
 * there, SQLite keeps the database and its log where the link ends, so lif looks there first. A log
 * beside the link itself is named once that one is gone.
 */
export const loneLog = async (path: string): Promise<LoneLog | undefined> => {
  const end = (await isSymbolicLink(path)) ? await endOfLink(path) : undefined;
  const place = end ?? path;
  // Asked first, because a relocation removes the log before the database: seen the other way round,
  // the log of a moment ago would seem to be alone.
  if (await canBeFile(place)) {
    return undefined;
  }
  const alone = (await leftOf(place)) ?? (await leftOf(path));
  // Asked again, because another process can have made the database since.
  return (await canBeFile(place)) ? undefined : alone;
};

/** A log beside a link at `lif.db`, and the database that the link leads to, which does not use it. */
export type LogBesideLink = LoneLog & {
  readonly target: string;
};

/** The log beside the symbolic link at `path` when the database that it leads to is there. */
export const logBesideLink = async (path: string): Promise<LogBesideLink | undefined> => {
  const target = (await isSymbolicLink(path)) ? await endOfLink(path) : undefined;
  if (target === undefined || !(await canBeFile(target))) {
    return undefined;
  }
  const left = await leftOf(path, target);
  return left && { ...left, target };
};
