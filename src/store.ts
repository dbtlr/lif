import { Database, SQLiteError } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { access, constants, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { escapeControlCharacters, FatalError } from '@loomcli/core';
import type { ActionContext } from '@loomcli/core';
import { confirm } from '@loomcli/prompts';
import type { PromptContext } from '@loomcli/prompts';

import { KEEP_MARKER, requireBoard } from './board';
import type { Board, FoundBoard } from './board';
import { readConfig } from './config';
import { MIGRATIONS } from './migrations';
import { linkCheckout } from './refusals';

/** How long a writer waits for another one before it gives up. */
const BUSY_TIMEOUT_MS = 5000;

/** The `user_version` of a database that was relocated, so that nothing writes it again. */
const RELOCATED_VERSION = 2_147_483_647;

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

const relocatedMeanwhile = (path: string): RelocatedDatabaseError =>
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

/** The failure for a database that is no lif database, or no longer a whole one. */
const damaged = (path: string, detail: string, options?: ErrorOptions): DatabaseError =>
  new DatabaseError(
    `The database at ${escapeControlCharacters(path)} is damaged (${escapeControlCharacters(detail)}).`,
    `Restore it from a copy. Without one, move it and the files beside it whose names start with ${escapeControlCharacters(basename(path))} elsewhere, and lif starts an empty one.`,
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

/** A board, with what stands in the way of relocating its database, when that is known. */
type OpenableBoard = Board & Pick<FoundBoard, 'checkoutFault'>;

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
    database = new Database(board.database, {
      create: !isLeftBehind,
      readwrite: true,
      strict: true,
    });
    if (isLeftBehind) {
      leftBehind.set(database, { canMove, home: board.databaseHome });
    }
    database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    await useWriteAheadLog(database);
    database.run('PRAGMA foreign_keys = ON');
    migrate(database);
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

/** Fails when any page of the database is damaged, also one that nothing else here reads. */
const requireWhole = (database: Database): void => {
  const row = database.query<{ quick_check: string }, []>('PRAGMA quick_check(1)').get();
  const answer = row?.quick_check ?? 'no answer';
  if (answer !== 'ok') {
    // SQLite puts a heading with the database's name on a line above the fault.
    throw damaged(database.filename, answer.split('\n').at(-1) ?? answer);
  }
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
  if (!(await exists(path))) {
    await requireCreatable(path);
    return undefined;
  }
  let database: Database | undefined;
  try {
    await requireWritable(path);
    database = new Database(path, { create: false, readwrite: true, strict: true });
    database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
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

/** Removes a database file with the files SQLite keeps beside it. */
const removeDatabase = async (path: string): Promise<void> => {
  await Promise.all(
    ['', '-journal', '-wal', '-shm'].map((suffix) => rm(`${path}${suffix}`, { force: true })),
  );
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

/** Copies the database to `to` whole or not at all. */
const copyTo = async (database: Database, to: string): Promise<void> => {
  const temporary = `${to}.${crypto.randomUUID()}`;
  try {
    database.run('VACUUM INTO ?', [temporary]);
    await rename(temporary, to);
  } catch (error) {
    await removeDatabase(temporary);
    throw error;
  }
};

export type Relocation = 'relocated' | 'already-relocated';

/**
 * Relocates a database that is left behind to where it belongs. It holds the old database's lock
 * from before the copy until the old one is retired, so no write falls between the two.
 */
export const relocateDatabase = async ({
  database: from,
  databaseHome: to,
}: Board): Promise<Relocation> => {
  let database: Database | undefined;
  let copied = false;
  try {
    await mkdir(dirname(to), { recursive: true });
    database = new Database(from, { create: false, readwrite: true, strict: true });
    database.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    database.run('PRAGMA locking_mode = EXCLUSIVE');
    // Rewriting the version takes the lock, which this mode then keeps.
    const held = database;
    write(held, () => {
      const row = held.query<{ user_version: number }, []>('PRAGMA user_version').get();
      held.run(`PRAGMA user_version = ${row?.user_version ?? 0}`);
    });
    // Another run may have relocated it while this one waited for the lock.
    if (await exists(to)) {
      return 'already-relocated';
    }
    await copyTo(database, to);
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
  await rm(join(board.directory, KEEP_MARKER), { force: true });
  return relocation;
};

/** The board as a task command uses it, after what a left-behind database calls for. */
const settleDatabase = async (board: FoundBoard, context: BoardContext): Promise<OpenableBoard> => {
  const { interactive, out, style } = context;
  if (board.database === board.databaseHome || (await exists(join(board.directory, KEEP_MARKER)))) {
    return board;
  }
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
