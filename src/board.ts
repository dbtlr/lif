import { realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { escapeControlCharacters, FatalError } from '@loomcli/core';
import type { Host } from '@loomcli/core';

const BOARD_DIRECTORY = '.lif';
const DATABASE_FILE = 'lif.db';

/** In the board directory, records that the person chose to leave the database there. */
export const KEEP_MARKER = 'keep-database-here';

/**
 * The files whose names an ignore file must cover to hide the board, beside the temporary copy of the
 * config. The database's journal and the temporary copy of the ignore file are left out.
 */
const BOARD_FILES = [
  'config.yaml',
  DATABASE_FILE,
  `${DATABASE_FILE}-wal`,
  `${DATABASE_FILE}-shm`,
  KEEP_MARKER,
];

/** What the resolver reads from a run. */
export type BoardHost = Pick<Host, 'cwd' | 'env' | 'spawn'>;

export type Board = {
  /** The board directory, or where it would be. */
  readonly directory: string;
  readonly exists: boolean;
  /** The database file that commands use, which may not be there yet. */
  readonly database: string;
  /**
   * Where the database belongs. `database` differs from it while the database is left behind: in
   * the board directory, by a board made before its folder was a repository.
   */
  readonly databaseHome: string;
};

export class NoBoardError extends FatalError {
  static override readonly code: string = 'no-board';
  override name = 'NoBoardError';
}

/** Runs `git` for the working directory, ignoring variables that would point it elsewhere. */
const git = async ({ cwd, env, spawn }: BoardHost, args: readonly string[]) => {
  const exit = await spawn('git', args, {
    cwd,
    // A git hook sets these, and the board is a fact of the working directory. `LC_ALL` keeps
    // git's messages in the words read below.
    env: {
      ...env,
      GIT_COMMON_DIR: undefined,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      LC_ALL: 'C',
    },
  }).exited;
  if (exit.kind !== 'exited') {
    throw new FatalError('lif cannot run git. Install git, then run the command again.');
  }
  return { code: exit.code, stderr: exit.stderr.text.trim(), stdout: exit.stdout.text };
};

const gitFailure = (stderr: string) =>
  new FatalError(`git could not read the repository: ${stderr}`);

/**
 * The primary checkout, seen from a linked worktree or from inside a git directory. Git lists it
 * first, except for a submodule, a separate git directory, or a repository with `core.worktree` set.
 * There git can list the git directory, and only `core.worktree` can name the checkout.
 */
const listedPrimaryCheckout = async (
  host: BoardHost,
  gitDirectory: string,
): Promise<string | undefined> => {
  const list = await git(host, ['worktree', 'list', '--porcelain', '-z']);
  if (list.code !== 0) {
    throw gitFailure(list.stderr);
  }
  // The first record ends at the first empty field.
  const fields = list.stdout.split('\0');
  const record = fields.slice(0, fields.indexOf(''));
  const path = record[0]?.slice('worktree '.length);
  if (path === undefined || record.includes('bare')) {
    return undefined;
  }
  if (resolve(path) !== gitDirectory) {
    return resolve(path);
  }
  const configured = await git(host, [
    '--git-dir',
    gitDirectory,
    'config',
    '--get',
    'core.worktree',
  ]);
  return configured.code === 0
    ? resolve(gitDirectory, configured.stdout.replace(/\n$/, ''))
    : undefined;
};

/** The primary checkout and the shared git directory, or `undefined` outside git. */
const repository = async (host: BoardHost) => {
  const found = await git(host, [
    'rev-parse',
    '--path-format=absolute',
    '--git-dir',
    '--git-common-dir',
  ]);
  if (found.code !== 0) {
    if (found.stderr.includes('not a git repository (or any')) {
      return undefined;
    }
    throw gitFailure(found.stderr);
  }
  const [own = '', common = ''] = found.stdout.split('\n');
  const gitDirectory = resolve(common);
  // In the primary checkout git names it directly, which also covers a separate git directory.
  const top =
    resolve(own) === gitDirectory
      ? await git(host, ['rev-parse', '--path-format=absolute', '--show-toplevel'])
      : undefined;
  const primaryCheckout =
    top?.code === 0
      ? resolve(top.stdout.replace(/\n$/, ''))
      : await listedPrimaryCheckout(host, gitDirectory);
  if (primaryCheckout === undefined) {
    throw new FatalError(
      `The repository at ${escapeControlCharacters(gitDirectory)} has no primary checkout that git can name, so there is nowhere for the board. Run lif from a primary checkout.`,
    );
  }
  return { gitDirectory, primaryCheckout };
};

const isDirectory = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(path);
    return found.isDirectory();
  } catch {
    return false;
  }
};

const isFile = async (path: string): Promise<boolean> => {
  try {
    const found = await stat(path);
    return found.isFile();
  } catch {
    return false;
  }
};

/** The nearest directory at or above `start` that holds a board. */
const boardAbove = async (start: string): Promise<string | undefined> => {
  if (await isDirectory(join(start, BOARD_DIRECTORY))) {
    return start;
  }
  const parent = dirname(start);
  return parent === start ? undefined : boardAbove(parent);
};

/** The one way to find the board. Every command that reads or writes it starts here. */
export const resolveBoard = async (host: BoardHost): Promise<Board> => {
  const found = await repository(host);
  const root = found?.primaryCheckout ?? (await boardAbove(host.cwd)) ?? host.cwd;
  const directory = join(root, BOARD_DIRECTORY);
  // A sandboxed agent in a linked worktree can write the shared git directory, and not the
  // primary checkout.
  const beside = join(directory, DATABASE_FILE);
  const databaseHome = found ? join(found.gitDirectory, 'lif', DATABASE_FILE) : beside;
  const leftBehind = found !== undefined && !(await isFile(databaseHome)) && (await isFile(beside));
  const database = leftBehind ? beside : databaseHome;
  return { database, databaseHome, directory, exists: await isDirectory(directory) };
};

/**
 * Whether git's ignore rules hide the files in `BOARD_FILES` and `temporaryConfig`, the name in the
 * board directory that the config is first written under. Answers `undefined` outside git, where
 * there is nobody to ask. The board directory must exist.
 */
export const hiddenFromGit = async (
  { env, spawn }: BoardHost,
  { databaseHome, directory }: Board,
  temporaryConfig: string,
): Promise<boolean | undefined> => {
  if (dirname(databaseHome) === directory) {
    return undefined;
  }
  const checkout = await realpath(dirname(directory));
  // Git does not follow a symbolic link, so the board is asked about by its real path.
  const inside = relative(checkout, await realpath(directory));
  const steps = inside.split(sep);
  if (isAbsolute(inside) || steps[0] === '..' || steps.includes('.git')) {
    return true;
  }
  // The `./` keeps git from reading a name that starts with a colon as pathspec magic.
  const paths = [...BOARD_FILES, temporaryConfig].map((name) => `./${join(inside, name)}`);
  // Both options, because git run in the checkout may find another repository, or none.
  // `--no-index` asks about the rules alone.
  const checked = await git({ cwd: checkout, env, spawn }, [
    '--git-dir',
    dirname(dirname(databaseHome)),
    '--work-tree',
    checkout,
    'check-ignore',
    '--no-index',
    '--',
    ...paths,
  ]);
  // 1 means that no path is ignored.
  if (checked.code > 1) {
    throw gitFailure(checked.stderr);
  }
  return checked.stdout.split('\n').filter(Boolean).length === paths.length;
};

/** The board, for a command that cannot work without one. */
export const requireBoard = async (host: BoardHost): Promise<Board> => {
  const board = await resolveBoard(host);
  if (!board.exists) {
    throw new NoBoardError('No board here. Run `lif init` to create one.');
  }
  return board;
};
