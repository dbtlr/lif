import { Database, SQLiteError } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import {
  access,
  constants,
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { escapeControlCharacters, FatalError } from '@loomcli/core';
import type { ActionContext } from '@loomcli/core';
import { confirm } from '@loomcli/prompts';
import type { PromptContext } from '@loomcli/prompts';

import { KEEP_MARKER, requireBoard } from './board';
import type { Board, FoundBoard } from './board';
import { readConfig } from './config';
import { canBeFile, endOfLink, NO_LINKS } from './files';
import { MIGRATIONS, RELOCATED_VERSION } from './migrations';
import { commandOr, linkCheckout, LIST, sentence, unusedName } from './refusals';
import { shellWord } from './shell';
import { isWithoutTables, loneLog, openInMemory } from './task-count';
import type { LoneLog } from './task-count';
import { joinLog, readLog } from './write-ahead-log';
import type { LogState } from './write-ahead-log';

/** How long a writer waits for another one before it gives up. */
const BUSY_TIMEOUT_MS = 5000;

/** The open databases that are left behind, each with where it belongs and whether it can go there. */
const leftBehind = new WeakMap<Database, { readonly home: string; readonly canMove: boolean }>();

/** A database lif cannot use. Its message says what is wrong, and then what to do. */
export class DatabaseError extends FatalError {
  static override readonly code: string = 'database';
  override name = 'DatabaseError';
  readonly problem: string;
  readonly remedy: string;

  constructor(problem: string, remedy: string, options?: ErrorOptions) {
    super(`${problem} ${remedy}`, options);
    this.problem = problem;
    this.remedy = remedy;
  }
}

export class NewerDatabaseError extends DatabaseError {
  static override readonly code: string = 'newer-database';
  override name = 'NewerDatabaseError';
}

export class RelocatedDatabaseError extends FatalError {
  static override readonly code: string = 'relocated-database';
  override name = 'RelocatedDatabaseError';
}

export class RelocationError extends FatalError {
  static override readonly code: string = 'relocation';
  override name = 'RelocationError';
}

export const relocatedMeanwhile = (path: string): RelocatedDatabaseError =>
  new RelocatedDatabaseError(
    `The board's database at ${escapeControlCharacters(path)} was relocated while this command ran. Run the command again.`,
  );

/** The code of an error from SQLite or the file system, or `undefined` for any other error. */
const storageCode = (error: unknown): string | undefined => {
  const expected = error instanceof SQLiteError || (error instanceof Error && 'syscall' in error);
  return expected && 'code' in error ? String(error.code) : undefined;
};

/** Whether the error says that the file is no lif database, or no longer a whole one. */
const isDamage = (error: unknown): error is SQLiteError =>
  error instanceof SQLiteError &&
  (/^SQLITE_(?:CORRUPT|NOTADB)/.test(error.code ?? '') ||
    /^no such (?:table|column)/.test(error.message));

const RESTORE = 'Then restore the database from a copy, or without one, lif starts an empty one.';

/**
 * How to go on without what is there. Everything is moved first, because SQLite would write the log
 * of the old database into a copy put beside it.
 */
const setAside = (path: string): string =>
  `first move every file in that folder whose name starts with ${escapeControlCharacters(basename(path))} elsewhere. ${RESTORE}`;

/** The failure for a missing database whose log is still there. */
const missingDatabase = (path: string, { database, files, log }: LoneLog): DatabaseError => {
  const [named, target, left] = [path, database, log].map(escapeControlCharacters);
  if (path === database) {
    return new DatabaseError(
      `The database at ${named} is missing, but its log is still there, which can hold recent tasks.`,
      `If you moved the database, put it back. Otherwise, ${setAside(path)}`,
    );
  }
  // By their names, because a person chose that folder, and another project can have a database there.
  const each = LIST.format(files.map(escapeControlCharacters));
  return new DatabaseError(
    `The database at ${named} is a link to ${target}, which is missing. Its log is still there, at ${left}, and can hold recent tasks.`,
    `If you moved the database, put it back. Otherwise, first move ${each} elsewhere. ${RESTORE}`,
  );
};

/** The failure for a database that is no lif database, or no longer a whole one. */
const damaged = (path: string, detail: string, options?: ErrorOptions): DatabaseError =>
  new DatabaseError(
    `The database at ${escapeControlCharacters(path)} is damaged (${escapeControlCharacters(detail)}).`,
    sentence(setAside(path)),
    options,
  );

/**
 * The failure for an error from SQLite or the file system. Any other error is answered as it is.
 * For a database that `canMove` to where it belongs, it also says what relocates it. `folder` is
 * the one that lif must be able to write.
 */
const databaseFailure = (
  path: string,
  error: unknown,
  canMove: boolean,
  folder = dirname(path),
): unknown => {
  const code = storageCode(error);
  if (code === undefined) {
    return error;
  }
  const file = escapeControlCharacters(path);
  if (isDamage(error)) {
    return damaged(path, `${code}: ${error.message}`, { cause: error });
  }
  const [problem, remedy] = code.startsWith('SQLITE_BUSY')
    ? [
        `lif could not write the database at ${file}, because another process kept it locked.`,
        'Run the command again.',
      ]
    : [
        `lif cannot open or write the database at ${file} (${code}).`,
        `Let lif write the folder ${escapeControlCharacters(folder)}, then run the command again.`,
      ];
  const relocation = canMove
    ? " The board's database is still in the primary checkout. Run `lif init` where the primary checkout is writable to relocate it."
    : '';
  return new DatabaseError(problem, `${remedy}${relocation}`, { cause: error });
};

/** Runs `work` in one transaction that holds the write lock from its start, so writers queue. */
export const write = <Result>(database: Database, work: () => Result): Result => {
  try {
    return database
      .transaction(() => {
        // A relocation puts the database where it belongs while it holds this lock. If it was
        // killed before it retired this file, writing here would report a task that no later
        // command reads.
        const home = leftBehind.get(database)?.home;
        // oxlint-disable-next-line node/no-sync -- A transaction's work cannot wait on a promise.
        if (home !== undefined && existsSync(home)) {
          throw relocatedMeanwhile(database.filename);
        }
        return work();
      })
      .immediate();
  } catch (error) {
    throw databaseFailure(database.filename, error, leftBehind.get(database)?.canMove === true);
  }
};

/** Runs `work`, which only reads, in one transaction, so all it reads is from the same moment. */
export const read = <Result>(database: Database, work: () => Result): Result => {
  try {
    return database.transaction(work)();
  } catch (error) {
    throw databaseFailure(database.filename, error, leftBehind.get(database)?.canMove === true);
  }
};

const isBusy = (error: unknown): boolean =>
  error instanceof SQLiteError && error.code?.startsWith('SQLITE_BUSY') === true;

/**
 * Switches the database to write-ahead logging. SQLite answers busy at once, without the busy
 * timeout, when processes change the journal mode of a new database together, so this waits itself.
 */
const useWriteAheadLog = async (database: Database): Promise<void> => {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      database.run('PRAGMA journal_mode = WAL');
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() > deadline) {
        throw error;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each try waits for the one before it.
      await Bun.sleep(10);
    }
  }
};

/** Runs the migrations the database lacks. The caller holds the write lock. */
const applyMigrations = (database: Database): void => {
  const row = database.query<{ user_version: number }, []>('PRAGMA user_version').get();
  const version = row?.user_version ?? 0;
  if (version === RELOCATED_VERSION) {
    throw relocatedMeanwhile(database.filename);
  }
  if (version > MIGRATIONS.length) {
    throw new NewerDatabaseError(
      `The board was written by a newer lif, so this one cannot use its database at ${escapeControlCharacters(database.filename)}.`,
      'Upgrade lif, then run the command again.',
    );
  }
  if (version === MIGRATIONS.length) {
    return;
  }
  for (const migration of MIGRATIONS.slice(version)) {
    database.run(migration);
  }
  database.run(`PRAGMA user_version = ${MIGRATIONS.length}`);
};

/** Brings the schema up to date. The version is read under the write lock, so a step runs once. */
const migrate = (database: Database): void => {
  write(database, () => applyMigrations(database));
};

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

const sizeOf = async (path: string): Promise<number | undefined> => {
  try {
    const file = await stat(path);
    return file.isFile() ? file.size : undefined;
  } catch {
    return undefined;
  }
};

/** Fails when any page of the database is damaged, also one that nothing else here reads. */
const requireWhole = (database: Database): void => {
  const row = database.query<{ integrity_check: string }, []>('PRAGMA integrity_check(1)').get();
  const answer = row?.integrity_check ?? 'no answer';
  if (answer !== 'ok') {
    // SQLite puts a heading with the database's name on a line above the fault.
    throw damaged(database.filename, answer.split('\n').at(-1) ?? answer);
  }
};

const NO_TABLES = 'it has no tables';

/** The names of the tables and indexes of a database. */
const namesIn = (database: Database): string[] =>
  database
    .query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'")
    .all()
    .map(({ name }) => name);

/** The names of the tables and indexes that a database has after `migrations`. */
const namesAfter = (migrations: readonly string[]): string[] => {
  const database = new Database(':memory:', { strict: true });
  try {
    for (const migration of migrations) {
      database.run(migration);
    }
    return namesIn(database);
  } finally {
    database.close();
  }
};

/**
 * Fails when the database lacks a table or an index of its version, or has one of a later version. It
 * is then the database of another program, or its version is damaged. What a person added is left alone,
 * except at version 0, where a database that lif is making has nothing yet. Every commit of lif that
 * records something comes with the tables or after them, so one without any is not whole when its log
 * `hasCommit`.
 */
const requireSchema = (database: Database, hasCommit: boolean): void => {
  const row = database.query<{ user_version: number }, []>('PRAGMA user_version').get();
  const version = row?.user_version ?? 0;
  if (version === RELOCATED_VERSION) {
    return;
  }
  if (hasCommit && isWithoutTables(database)) {
    throw damaged(database.filename, NO_TABLES);
  }
  const names = namesIn(database);
  const found = new Set(names);
  // Of a newer lif, only the first table is known.
  const known = version > MIGRATIONS.length ? MIGRATIONS.slice(0, 1) : MIGRATIONS;
  const expected = new Set(namesAfter(known.slice(0, version)));
  const wrong =
    version === 0
      ? names[0]
      : namesAfter(known).find((name) => found.has(name) !== expected.has(name));
  if (wrong !== undefined) {
    const fault = found.has(wrong) ? 'should not have' : 'lacks';
    throw damaged(database.filename, `at version ${version}, it ${fault} "${wrong}"`);
  }
};

/** Whether the file system lets lif write what is at `path`. */
const isWritable = async (path: string): Promise<boolean> => {
  try {
    await access(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
};

/** Whether these bytes make a whole lif database. */
const isWhole = (bytes: Buffer): boolean => {
  let database: Database | undefined;
  try {
    database = openInMemory(bytes);
    if (database === undefined) {
      return false;
    }
    requireWhole(database);
    requireSchema(database, true);
    return true;
  } catch (error) {
    if (error instanceof DatabaseError || error instanceof SQLiteError) {
      return false;
    }
    throw error;
  } finally {
    database?.close();
  }
};

/**
 * The command that sets the log of the database at `path` aside. Another program can have both open. It
 * would write into a log that was only renamed, and when it closes, SQLite can write the damage into
 * the database. So the command copies the log and puts a copy of the database in its place, and that
 * program keeps the old files. The copies go beside the database, or into a new folder that is named
 * after `folder`.
 */
const setLogAside = async (path: string, folder: string | undefined): Promise<string> => {
  const log = `${path}-wal`;
  const aside = folder === undefined ? undefined : await unusedName(folder);
  const nameFor = (file: string) =>
    aside === undefined ? unusedName(file) : Promise.resolve(join(aside, basename(file)));
  const [logCopy, copy] = [await nameFor(log), await nameFor(path)];
  const [from, to, file, fresh] = [log, logCopy, path, copy].map(shellWord);
  const start = aside === undefined ? '' : `mkdir ${shellWord(aside)} && `;
  return commandOr(
    [log, logCopy, copy],
    `${start}cp ${from} ${to} && cp -p ${file} ${fresh} && mv ${fresh} ${file} && rm ${from}`,
    escapeControlCharacters(
      `copy ${log} to another folder, put a copy of ${path} in its place, and then remove that log`,
    ),
  );
};

/**
 * The failure for a log that SQLite would pass over a part of, beside the database at `path`. What can
 * be read of the log is not offered to be kept: the database can have been written since, and older
 * pages would damage it. The advice to close other programs comes last, because the last one that
 * closes the database empties the log.
 */
const damagedLog = async (
  path: string,
  log: string,
  damage: string,
  folder: string | undefined,
): Promise<DatabaseError> => {
  const problem = `The database log at ${escapeControlCharacters(log)} is damaged (${damage}). It can hold recent tasks.`;
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    return new DatabaseError(
      `${problem} lif cannot read the database beside it (${storageCode(error) ?? 'unknown error'}).`,
      `Let lif read ${escapeControlCharacters(path)}, then run the command again.`,
      { cause: error },
    );
  }
  if (!isWhole(bytes)) {
    return new DatabaseError(
      problem,
      `The database beside it is not whole without it, so ${setAside(path)}`,
    );
  }
  return new DatabaseError(
    problem,
    `Set it aside and keep it: ${await setLogAside(path, folder)}. Then close every other program that has the board open, and run the command again. The board can lack what only the log holds.`,
  );
};

/**
 * Asks `question` about the database file at `path` with its log `log`, without opening either. Answers
 * `undefined` for what lif cannot read.
 */
const askTogether = async (
  path: string,
  log: string,
  question: (bytes: Buffer) => boolean,
): Promise<boolean | undefined> => {
  try {
    return question(joinLog(await readFile(path), await readFile(log)));
  } catch (error) {
    if (storageCode(error) === undefined) {
      throw error;
    }
    return undefined;
  }
};

/** Whether these bytes make a whole database without any table. */
const isTableless = (bytes: Buffer): boolean => {
  const database = openInMemory(bytes);
  try {
    return database !== undefined && isWithoutTables(database);
  } finally {
    database?.close();
  }
};

/** What the log of the database at `file` says. One that lif cannot read is met again when it is opened. */
const stateOfLogOf = async (file: string): Promise<LogState> => {
  try {
    return await readLog(file);
  } catch (error) {
    if (storageCode(error) === undefined) {
      throw error;
    }
    return { hasCommit: false };
  }
};

/**
 * Fails when the database has a damaged write-ahead log, or is damaged beside one that holds something. SQLite writes that
 * log into the database when the last connection closes, also when it found damage, unless that
 * connection only reads. The two are read together, because the log can hold a whole copy of what is
 * damaged in the file.
 */
const requireWholeBesideLog = async (
  path: string,
  folder: string | undefined,
): Promise<boolean> => {
  const file = (await endOfLink(path)) ?? path;
  const log = `${file}-wal`;
  const { damage, hasCommit, hasLeftover } = await stateOfLogOf(file);
  if (damage !== undefined) {
    throw await damagedLog(file, log, damage, folder);
  }
  if (((await sizeOf(log)) ?? 0) === 0) {
    return false;
  }
  // SQLite makes the index of the log as read-only as the database, and then nothing can write it.
  if (!(await isWritable(path))) {
    if (hasCommit && (await askTogether(file, log, isTableless)) === true) {
      throw damaged(path, NO_TABLES);
    }
    return false;
  }
  // The first connection would take away the proof that nothing was lost, and a check after this one
  // would stop. When the two are not whole, or another process writes them now, SQLite says so below.
  if (hasLeftover && (await askTogether(file, log, isWhole)) === true) {
    return true;
  }
  let database: Database | undefined;
  try {
    database = new Database(path, { readonly: true, strict: true });
    database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    const opened = database;
    // In one transaction, because another lif can upgrade the database meanwhile.
    opened.transaction(() => {
      requireWhole(opened);
      requireSchema(opened, hasCommit);
    })();
  } catch (error) {
    if (error instanceof DatabaseError || isDamage(error)) {
      throw databaseFailure(path, error, false);
    }
    const code = storageCode(error);
    if (code === undefined) {
      throw error;
    }
    // Nothing that is asked here fails like this in a whole database. An unknown schema format does.
    if (error instanceof SQLiteError && code === 'SQLITE_ERROR') {
      throw damaged(path, `${code}: ${error.message}`, { cause: error });
    }
    // Any other fault is met again, and named, when the database is opened to be used.
  } finally {
    database?.close();
  }
  return false;
};

/**
 * Fails when the database is an empty file, or is missing beside a log that holds something, or
 * is damaged beside a write-ahead log that does, or has a damaged one. It is asked before SQLite opens the file to write, because SQLite deletes the
 * log beside an empty database, which can hold the only copy of recent tasks, and takes a file of one
 * byte for an empty one. Where the file system has hard links, lif itself never leaves an empty one:
 * see `publishNew`. For `folder`, see `setLogAside`. Answers whether the log has a commit that was never
 * counted, for `emptyLog`.
 */
const requireContent = async (path: string, folder?: string): Promise<boolean> => {
  const size = await sizeOf(path);
  if (size === 0) {
    throw damaged(path, 'it is empty');
  }
  if (size === 1) {
    throw damaged(path, 'it holds only one byte');
  }
  const alone = size === undefined ? await loneLog(path) : undefined;
  if (alone !== undefined) {
    throw missingDatabase(path, alone);
  }
  return size !== undefined && (await requireWholeBesideLog(path, folder));
};

/**
 * Asks `requireContent` about the board's database. When it is left behind, a log is set aside under the
 * git directory, where git never sees it, whatever the board's ignore file says.
 */
const requireLeftContent = ({ database, databaseHome }: Board): Promise<boolean> =>
  requireContent(database, database === databaseHome ? undefined : dirname(databaseHome));

/**
 * Asks `requireContent` about the board's database, and about the place where it belongs when it is
 * left behind, where only the log of another database can be.
 */
export const requireBoardContent = async (board: Board): Promise<boolean> => {
  const { database, databaseHome } = board;
  const hasLeftover = await requireLeftContent(board);
  if (database !== databaseHome) {
    await requireContent(databaseHome);
  }
  return hasLeftover;
};

/**
 * Empties the log of a database that lif just opened, where a commit is left that was never counted. This
 * connection took the proof of that away, and without it every later command would stop for the
 * log. lif is not always the last to close the database, which would empty the log too.
 */
const emptyLog = (database: Database): void => {
  database.run('PRAGMA wal_checkpoint(TRUNCATE)');
};

/** A board, with what stands in the way of relocating its database, when that is known. */
type OpenableBoard = Board & Pick<FoundBoard, 'checkoutFault'>;

/** Removes a database with the files SQLite keeps beside it, which go first: no log stays alone. */
const removeDatabase = async (path: string): Promise<void> => {
  await Promise.all(
    ['-journal', '-wal', '-shm'].map((suffix) => rm(`${path}${suffix}`, { force: true })),
  );
  await rm(path, { force: true });
};

/** Readies an open database for use: its waits, its log, and its schema. */
const prepare = async (database: Database, hasLeftover = false): Promise<void> => {
  database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  if (hasLeftover) {
    emptyLog(database);
  }
  await useWriteAheadLog(database);
  database.run('PRAGMA foreign_keys = ON');
  migrate(database);
};

/**
 * Makes a new database whole under another name, and then gives it the name `path`, so that no other
 * process and no killed run leaves a half-made one there. It never replaces one that is there.
 * Answers `false` where the file system cannot do this, and SQLite must make the database itself.
 */
const publishNew = async (path: string): Promise<boolean> => {
  const temporary = `${path}.${crypto.randomUUID()}`;
  try {
    const database = new Database(temporary, { create: true, readwrite: true, strict: true });
    try {
      await prepare(database);
      // The log does not go with the file when it is linked.
      database.run('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      database.close();
    }
    await link(temporary, path);
    return true;
  } catch (error) {
    const code = storageCode(error) ?? '';
    if (code === 'EEXIST') {
      // A link that leads nowhere has the name too. SQLite makes the file that it leads to.
      return await exists(path);
    }
    if (NO_LINKS.has(code)) {
      return false;
    }
    throw error;
  } finally {
    await removeDatabase(temporary);
  }
};

/** What `publishNew` and `copyTo` put after the name of a database that they make. */
const MADE_UNDER = /^\.[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/**
 * Removes the name that a new database was made under, when the run that made it has not done so yet. macOS
 * fails the writes of a process that has a database open when any name of the file is removed, so
 * this comes before the database is opened.
 */
const dropOtherName = async (path: string): Promise<void> => {
  const { ino, nlink } = await stat(path, { bigint: true });
  if (nlink === 1n) {
    return;
  }
  const own = basename(path);
  const names = await readdir(dirname(path));
  await Promise.all(
    names
      .filter((name) => name.startsWith(own) && MADE_UNDER.test(name.slice(own.length)))
      .map(async (name) => {
        const other = join(dirname(path), name);
        try {
          const found = await stat(other, { bigint: true });
          if (found.ino === ino) {
            await rm(other, { force: true });
          }
        } catch (error) {
          if (storageCode(error) !== 'ENOENT') {
            throw error;
          }
        }
      }),
  );
};

/**
 * Opens the board's database, creating it on first use. A database that is left behind is never
 * created, because it goes away when it is relocated. The caller closes it.
 */
export const openStore = async (board: OpenableBoard): Promise<Database> => {
  const isLeftBehind = board.database !== board.databaseHome;
  const canMove = isLeftBehind && board.checkoutFault?.kind !== 'unlinked';
  let database: Database | undefined;
  try {
    await mkdir(dirname(board.database), { recursive: true });
    const hasLeftover = await requireBoardContent(board);
    const isNew = !isLeftBehind && !(await exists(board.database));
    const create = isNew && !(await publishNew(board.database));
    if (!create) {
      await dropOtherName(board.database);
    }
    database = new Database(board.database, { create, readwrite: true, strict: true });
    if (isLeftBehind) {
      leftBehind.set(database, { canMove, home: board.databaseHome });
    }
    await prepare(database, hasLeftover);
    return database;
  } catch (error) {
    database?.close();
    if (isLeftBehind && !(await exists(board.database)) && (await exists(board.databaseHome))) {
      throw relocatedMeanwhile(board.database);
    }
    throw databaseFailure(board.database, error, canMove);
  }
};

/** The nearest thing at or above `path` that is there. */
const nearest = async (path: string): Promise<string> =>
  (await exists(path)) || dirname(path) === path ? path : nearest(dirname(path));

/** Fails unless lif can make the database that is not there yet. It makes nothing. */
const requireCreatable = async (path: string): Promise<void> => {
  const found = await nearest(dirname(path));
  const at = await stat(found);
  if (!at.isDirectory()) {
    throw new DatabaseError(
      `lif cannot create the database at ${escapeControlCharacters(path)}, because ${escapeControlCharacters(found)} is not a folder.`,
      'Move it elsewhere, then run the command again.',
    );
  }
  try {
    await access(found, constants.W_OK | constants.X_OK);
  } catch (error) {
    throw databaseFailure(path, error, false, found);
  }
};

/** Fails unless the file system lets lif write `file`, which is `what`. */
const requireWritableFile = async (file: string, what: string): Promise<void> => {
  try {
    await access(file, constants.W_OK);
  } catch (error) {
    throw new DatabaseError(
      `lif cannot write ${what} at ${escapeControlCharacters(file)} (${storageCode(error) ?? 'unknown error'}).`,
      'Let lif write that file, then run the command again.',
      { cause: error },
    );
  }
};

/**
 * Fails unless the file system lets lif write the database, the files SQLite keeps beside it, and
 * its folder. It is asked before the database is opened, because SQLite would leave files beside one
 * it cannot write, as read-only as the database, which then stay in the way.
 */
const requireWritable = async (path: string): Promise<void> => {
  await requireWritableFile(path, 'the database');
  for (const file of [`${path}-wal`, `${path}-shm`]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- The first file that fails is the one named.
    if (await exists(file)) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
      await requireWritableFile(file, 'a file of the database');
    }
  }
  // SQLite makes files of its own beside the database.
  await access(dirname(path), constants.W_OK);
};

/**
 * Looks into the board's database without changing it: `work` runs on it as this lif would see it,
 * in a transaction that holds the write lock and is always rolled back, so an older database is
 * upgraded for `work` alone. Answers `undefined` when there is no database yet. Throws what a task
 * command would say when the database cannot be used or written.
 */
export const inspectDatabase = async <Result>(
  board: OpenableBoard,
  work: (database: Database) => Result,
): Promise<Result | undefined> => {
  const path = board.database;
  const canMove = path !== board.databaseHome && board.checkoutFault?.kind !== 'unlinked';
  const hasLeftover = await requireBoardContent(board);
  if (!(await exists(path)) && !(await canBeFile(path))) {
    await requireCreatable(path);
    return undefined;
  }
  let database: Database | undefined;
  try {
    await requireWritable(path);
    await dropOtherName(path);
    database = new Database(path, { create: false, readwrite: true, strict: true });
    database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    if (hasLeftover) {
      emptyLog(database);
    }
    database.run('PRAGMA foreign_keys = ON');
    database.run('BEGIN IMMEDIATE');
    requireWhole(database);
    applyMigrations(database);
    // The lock is granted on a file that is read-only, so something is written.
    database.run(`PRAGMA user_version = ${MIGRATIONS.length}`);
    return work(database);
  } catch (error) {
    throw databaseFailure(path, error, canMove);
  } finally {
    // SQLite ends the transaction itself after some errors.
    if (database?.inTransaction === true) {
      database.run('ROLLBACK');
    }
    database?.close();
  }
};

/**
 * Empties a database that was copied elsewhere and marks it relocated, so that a process that
 * opened it earlier fails when it writes, and does not write into a file that nobody reads.
 */
const retire = (database: Database): void => {
  write(database, () => {
    const tables = database
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      )
      .all();
    for (const { name } of tables) {
      database.run(`DROP TABLE "${name.replaceAll('"', '""')}"`);
    }
    database.run(`PRAGMA user_version = ${RELOCATED_VERSION}`);
  });
};

/**
 * Copies the database to `to` whole or not at all. Answers `false`, and leaves what is there, when
 * another process made a database there meanwhile.
 */
export const copyTo = async (database: Database, to: string): Promise<boolean> => {
  const temporary = `${to}.${crypto.randomUUID()}`;
  try {
    database.run('VACUUM INTO ?', [temporary]);
    try {
      // Unlike a rename, a link never replaces what is there.
      await link(temporary, to);
      return true;
    } catch (error) {
      const code = storageCode(error) ?? '';
      if (code !== 'EEXIST' && !NO_LINKS.has(code)) {
        throw error;
      }
      if (await exists(to)) {
        return false;
      }
      await rename(temporary, to);
      return true;
    }
  } finally {
    await removeDatabase(temporary);
  }
};

export type Relocation = 'relocated' | 'already-relocated';

/**
 * Relocates a database that is left behind to where it belongs. It holds the old database's lock
 * from before the copy until the old one is retired, so no write falls between the two.
 */
export const relocateDatabase = async (board: Board): Promise<Relocation> => {
  const { database: from, databaseHome: to } = board;
  await requireLeftContent(board);
  // A copy put beside an old log would take in what the log holds.
  await requireContent(to);
  let database: Database | undefined;
  let copied = false;
  try {
    await mkdir(dirname(to), { recursive: true });
    database = new Database(from, { create: false, readwrite: true, strict: true });
    database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    database.run('PRAGMA locking_mode = EXCLUSIVE');
    // Rewriting the version takes the lock, which this mode then keeps.
    const held = database;
    const version = write(held, () => {
      const row = held.query<{ user_version: number }, []>('PRAGMA user_version').get();
      held.run(`PRAGMA user_version = ${row?.user_version ?? 0}`);
      return row?.user_version;
    });
    // Another run may have relocated it while this one waited for the lock.
    if (await exists(to)) {
      return 'already-relocated';
    }
    // It was retired since the board was found, and a copy would carry the mark along.
    if (version === RELOCATED_VERSION) {
      throw relocatedMeanwhile(from);
    }
    if (!(await copyTo(database, to))) {
      return 'already-relocated';
    }
    copied = true;
    retire(database);
    database.close();
    await removeDatabase(from);
    return 'relocated';
  } catch (error) {
    if (!copied && !(await exists(from)) && (await exists(to))) {
      return 'already-relocated';
    }
    const code = storageCode(error);
    if (code === undefined && !(error instanceof DatabaseError)) {
      throw error;
    }
    const known = isDamage(error) ? databaseFailure(from, error, false) : error;
    const reason = known instanceof DatabaseError ? known.message : `The error is ${code}.`;
    const old = escapeControlCharacters(from);
    const home = escapeControlCharacters(to);
    throw new RelocationError(
      copied
        ? `lif relocated the board's database to ${home}, but could not remove the old one at ${old}. Delete it. ${reason}`
        : `lif could not relocate the board's database from ${old} to ${home}, so it is still in use where it was. ${reason}`,
      { cause: error },
    );
  } finally {
    database?.close();
  }
};

/** A path as a message to the person shows it. */
export const shownPath = (path: string, { style }: Pick<BoardContext, 'style'>): string =>
  style.escape(escapeControlCharacters(path));

/** What offering to relocate reads from a run. */
export type BoardContext = PromptContext<unknown> &
  Pick<ActionContext<unknown, unknown>, 'out' | 'style'>;

/** Records that the database stays where it is. Without the record, lif only asks again. */
const keepHere = async ({ directory }: Board, context: BoardContext): Promise<void> => {
  const marker = join(directory, KEEP_MARKER);
  try {
    await writeFile(marker, '', { flag: 'wx' });
  } catch (error) {
    const code = storageCode(error);
    if (code === undefined) {
      throw error;
    }
    if (code !== 'EEXIST') {
      await context.out.warn(
        `lif could not record your answer in ${shownPath(marker, context)} (${code}), so it will ask again.`,
      );
    }
  }
};

/**
 * Relocates a left-behind database, asking first when the run is interactive. Answers what became
 * of it. A run that cannot ask takes the default, which is to relocate.
 */
export const offerRelocation = async (
  board: Board,
  context: BoardContext,
): Promise<Relocation | 'left'> => {
  const { interactive, out } = context;
  // An empty database is not one to ask about.
  await requireLeftContent(board);
  if (interactive) {
    const from = shownPath(board.database, context);
    const folder = shownPath(dirname(board.databaseHome), context);
    await out.info(
      `The board's database is still in ${from}, from before this folder was a git repository. A sandboxed agent in a linked worktree cannot write it there. lif can relocate it to ${folder}.`,
    );
    const yes = await confirm(context, { default: true, message: 'Relocate the database now?' });
    if (!yes) {
      await keepHere(board, context);
      return 'left';
    }
  }
  const relocation = await relocateDatabase(board);
  if (relocation === 'already-relocated') {
    // The database that is there now can be another one, started while this run waited.
    await requireBoard(context.host);
  }
  await rm(join(board.directory, KEEP_MARKER), { force: true });
  return relocation;
};

/** The board as a task command uses it, after what a left-behind database calls for. */
const settleDatabase = async (board: FoundBoard, context: BoardContext): Promise<OpenableBoard> => {
  const { interactive, out, style } = context;
  if (board.database === board.databaseHome || (await exists(join(board.directory, KEEP_MARKER)))) {
    return board;
  }
  // Before anything is said about relocating it.
  await requireBoardContent(board);
  if (board.checkoutFault?.kind === 'unlinked') {
    // Relocated, it would be out of reach of the checkout it was recorded in.
    const reason = await linkCheckout(board, board.checkoutFault.setting);
    await out.warn(style.escape(reason));
    return board;
  }
  if (!interactive) {
    await out.warn(
      `The board's database is still in ${shownPath(board.database, context)}, where a sandboxed agent in a linked worktree cannot write it. Run \`lif init\` to relocate it.`,
    );
    return board;
  }
  if ((await offerRelocation(board, context)) === 'left') {
    await out.info(
      'Left the database where it is. lif will not ask again, and `lif init` relocates it later.',
    );
    return board;
  }
  return { ...board, database: board.databaseHome };
};

/**
 * What every task command does first. The config is read before the database is touched, so an
 * invalid one stops lif. The caller closes the database.
 */
export const openBoard = async (context: BoardContext) => {
  const found = await requireBoard(context.host);
  const config = await readConfig(found);
  const board = await settleDatabase(found, context);
  const database = await openStore(board);
  return { board, config, database };
};
