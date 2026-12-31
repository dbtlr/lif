import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { escapeControlCharacters, FatalError } from '@loomcli/core';
import type { Host } from '@loomcli/core';

import { canBeFile, codeOf, isDirectory, isFile, isSame, isSymbolicLink, isTaken } from './files';
import { findGit } from './git-program';
import { GIT_POINTERS, gitCommand, refuseSplitBoard } from './refusals';
import { isRetired, logBesideLink, loneLog } from './task-count';
import type { LogBesideLink, LoneLog } from './task-count';

const BOARD_DIRECTORY = '.lif';
export const CONFIG_FILE = 'config.yaml';
const DATABASE_FILE = 'lif.db';
const IGNORE_FILE = '.gitignore';

/** The ignore file lif writes, which hides the whole board directory, itself included. */
export const IGNORE_ALL = '*\n';

/** The name `lif init` gives an ignore file that it sets aside, or writes before publishing it. */
const SET_ASIDE = /^\.gitignore\.[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;

/** In the board directory, records that the person chose to leave the database there. */
export const KEEP_MARKER = 'keep-database-here';

/**
 * The files whose names an ignore file must cover to hide the board, beside the temporary copy of the
 * config. The database's journal, the temporary copy of the ignore file, and the name that a new
 * database is made under are left out.
 */
const BOARD_FILES = [
  CONFIG_FILE,
  DATABASE_FILE,
  `${DATABASE_FILE}-wal`,
  `${DATABASE_FILE}-shm`,
  KEEP_MARKER,
];

/** What the resolver reads from a run. */
export type BoardHost = Pick<Host, 'cwd' | 'env' | 'spawn' | 'tmpdir'>;

export type Board = {
  /** The board directory, or where it would be. */
  readonly directory: string;
  readonly exists: boolean;
  /** The database file that commands use, which may not be there yet. */
  readonly database: string;
  /**
   * Where the database belongs. `database` differs from it while the database is left behind in the
   * board directory: by a board made before its folder was a repository, or by lif run in a checkout
   * that git does not find the repository from.
   */
  readonly databaseHome: string;
};

/** Why a checkout and the linked worktrees would not find the same board. */
export type CheckoutFault =
  /**
   * The git directory is a separate folder named `.git`, so git tells linked worktrees that the
   * folder around it is the checkout. `option` is what `git config` needs to record the real one.
   */
  | { readonly kind: 'unrecorded'; readonly option: string }
  /**
   * `core.worktree` names the checkout, but git does not find this repository from inside it.
   * `setting` is the config file it belongs in.
   */
  | { readonly kind: 'unlinked'; readonly setting: string };

/** A board with what the resolver noticed on the way to it. */
export type FoundBoard = Board & {
  /** Whether the board directory holds a config. */
  readonly configured: boolean;
  /**
   * A database is missing from the board directory, or from where it belongs, but its log is still
   * there and holds something. It is set only while there is no database where it belongs.
   */
  readonly logAlone?: true;
  /** Such a log in the board directory, while there is a database where it belongs. */
  readonly logPassedOver?: LoneLog;
  /** A log beside a link at `lif.db`, in either place, whose database is there and does not use it. */
  readonly logBesideLink?: LogBesideLink;
  readonly checkoutFault?: CheckoutFault;
  /**
   * A board that lif does not use. One `below` the top folder, at or above the working directory,
   * was made outside git, in a folder that is now in a repository. One `beside-git`, beside the git
   * directory, was made from a linked worktree that was not told where the checkout is. That one is
   * left out when the primary checkout has a config.
   */
  readonly hiddenBoard?: { readonly directory: string; readonly place: 'below' | 'beside-git' };
  /**
   * A database in the board directory that lif does not use, because there is one where it belongs.
   * It is also named when the system does not let lif tell whether the file is there.
   * `otherConfig` is the config beside the git directory, which was made with that one.
   */
  readonly passedOver?: { readonly database: string; readonly otherConfig?: string };
};

export class NoBoardError extends FatalError {
  static override readonly code: string = 'no-board';
  override name = 'NoBoardError';
}

/** The nearest directory at or above `start` that holds a board. */
const boardAbove = async (start: string): Promise<string | undefined> => {
  if (await isDirectory(join(start, BOARD_DIRECTORY))) {
    return start;
  }
  const parent = dirname(start);
  return parent === start ? undefined : boardAbove(parent);
};

const noGit = () =>
  new FatalError(
    'lif cannot run git. Install git outside this project, then run the command again.',
  );

/**
 * Runs `git` in `directory`, ignoring variables that would point it elsewhere. Which `git` goes by
 * the working directory of the run, whatever `directory` is.
 */
const git = async (host: BoardHost, args: readonly string[], directory = host.cwd) => {
  const { env, spawn } = host;
  const program = await findGit(host, boardAbove);
  if (program === undefined) {
    throw noGit();
  }
  const exit = await spawn(program, args, {
    cwd: directory,
    // A git hook sets these, and the board is a fact of the working directory. `LC_ALL` keeps
    // git's messages in the words read below.
    env: {
      ...env,
      ...Object.fromEntries(GIT_POINTERS.map((name) => [name, undefined])),
      LC_ALL: 'C',
    },
  }).exited;
  if (exit.kind !== 'exited') {
    throw noGit();
  }
  return { code: exit.code, stderr: exit.stderr.text.trim(), stdout: exit.stdout.text };
};

const gitFailure = (stderr: string) =>
  new FatalError(`git could not read the repository: ${stderr}`);

/** What git prints for one path. It ends the path with a line break, and a path can hold others. */
const pathIn = (stdout: string): string => resolve(stdout.replace(/\n$/, ''));

/** One path from `git rev-parse`, asked for alone because a line break can be part of a path. */
const revParse = (host: BoardHost, option: string) =>
  git(host, ['rev-parse', '--path-format=absolute', option]);

/**
 * A value from one file of the repository's own config, or `undefined` when it is not set there. Git
 * takes the checkout from nowhere else, so files of the person or the machine have no say.
 */
const ownConfig = async (host: BoardHost, file: string, key: string, type = 'path') => {
  const found = await git(host, ['config', '--file', file, `--type=${type}`, '--get', key]);
  // 1 means that the key, or the file, is not there.
  if (found.code > 1) {
    throw gitFailure(found.stderr);
  }
  return found.code === 0 ? found.stdout.trim() : undefined;
};

type CheckoutSetting = {
  /** The config file that `core.worktree` of the primary checkout belongs in. */
  readonly file: string;
  /** What `git config` needs to write it there. */
  readonly option: string;
  readonly isSet: boolean;
};

/**
 * Where `core.worktree` is kept. When worktrees have their own config, one in the shared config makes
 * git in every worktree act on that checkout, so it belongs in the config of the primary checkout.
 */
const checkoutSetting = async (host: BoardHost, gitDirectory: string): Promise<CheckoutSetting> => {
  const shared = join(gitDirectory, 'config');
  const inShared = await ownConfig(host, shared, 'core.worktree');
  const extension = await ownConfig(host, shared, 'extensions.worktreeConfig', 'bool');
  if (extension !== 'true') {
    return { file: shared, isSet: inShared !== undefined, option: '' };
  }
  const file = join(gitDirectory, 'config.worktree');
  const own = await ownConfig(host, file, 'core.worktree');
  return { file, isSet: (own ?? inShared) !== undefined, option: ' --worktree' };
};

/**
 * The checkout that `core.worktree` names. Git itself resolves the path, because it follows symbolic
 * links before it goes up from one.
 */
const namedCheckout = async (host: BoardHost, gitDirectory: string): Promise<string> => {
  const top = await git(host, [
    '--git-dir',
    gitDirectory,
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
  ]);
  if (top.code !== 0) {
    throw gitFailure(top.stderr);
  }
  return pathIn(top.stdout);
};

/**
 * The checkout that git lists first, for a repository without `core.worktree`. Git goes by the place
 * of the git directory. When that is a separate folder, git can list the git directory itself, which
 * is no checkout, or the folder that holds it, which nothing here can tell from one.
 */
const listedCheckout = async (
  host: BoardHost,
  gitDirectory: string,
  option: string,
): Promise<string> => {
  const list = await git(host, ['worktree', 'list', '--porcelain', '-z']);
  if (list.code !== 0) {
    throw gitFailure(list.stderr);
  }
  // The first record ends at the first empty field.
  const fields = list.stdout.split('\0');
  const record = fields.slice(0, fields.indexOf(''));
  const path = record[0]?.slice('worktree '.length);
  const noCheckout = `The repository at ${escapeControlCharacters(gitDirectory)} has no primary checkout that git can name, so there is nowhere for the board.`;
  if (path === undefined || record.includes('bare')) {
    throw new FatalError(`${noCheckout} Run lif from a primary checkout.`);
  }
  if (resolve(path) === gitDirectory) {
    throw new FatalError(
      `${noCheckout} If it has one, run \`${gitCommand(host, `config${option} core.worktree "$(pwd)"`)}\` in the top folder of that checkout, then run the command again.`,
    );
  }
  return resolve(path);
};

/** Whether git finds the repository from inside `checkout`. */
const isLinked = async (host: BoardHost, checkout: string, gitDirectory: string) => {
  const found = await git(host, [
    '-C',
    checkout,
    'rev-parse',
    '--path-format=absolute',
    '--git-common-dir',
  ]);
  return found.code === 0 && (await isSame(pathIn(found.stdout), gitDirectory));
};

/** Whether `path` is `folder` or lies below it. With `core.worktree` set, git can be run outside. */
const isInside = (path: string, folder: string): boolean => {
  const steps = relative(folder, path);
  return !isAbsolute(steps) && steps.split(sep)[0] !== '..';
};

/** Where git takes the primary checkout to be, by the place of the git directory alone. */
const folderAround = (gitDirectory: string): string | undefined =>
  basename(gitDirectory) === '.git' ? dirname(gitDirectory) : undefined;

type Repository = {
  /** The shared git directory. */
  readonly gitDirectory: string;
  readonly primaryCheckout: string;
  /** The top folder of the present checkout. There is none inside a git directory. */
  readonly top: string | undefined;
  readonly fault?: CheckoutFault;
};

/** The repository of the working directory, or `undefined` outside git. */
const repository = async (host: BoardHost): Promise<Repository | undefined> => {
  const [own, common, shown] = await Promise.all([
    revParse(host, '--git-dir'),
    revParse(host, '--git-common-dir'),
    revParse(host, '--show-toplevel'),
  ]);
  const failed = [own, common].find(({ code }) => code !== 0);
  if (failed !== undefined) {
    if (failed.stderr.includes('not a git repository (or any')) {
      return undefined;
    }
    throw gitFailure(failed.stderr);
  }
  const gitDirectory = pathIn(common.stdout);
  const top = shown.code === 0 ? pathIn(shown.stdout) : undefined;
  // In the primary checkout git names it directly, which also covers a separate git directory.
  const present = pathIn(own.stdout) === gitDirectory ? top : undefined;
  const around = folderAround(gitDirectory);
  if (present !== undefined && around !== undefined && (await isSame(present, around))) {
    return { gitDirectory, primaryCheckout: present, top };
  }
  const { file, isSet, option } = await checkoutSetting(host, gitDirectory);
  if (isSet) {
    const primaryCheckout = present ?? (await namedCheckout(host, gitDirectory));
    const found = { gitDirectory, primaryCheckout, top };
    return (await isLinked(host, primaryCheckout, gitDirectory))
      ? found
      : { ...found, fault: { kind: 'unlinked', setting: file } };
  }
  const primaryCheckout = present ?? (await listedCheckout(host, gitDirectory, option));
  const found = { gitDirectory, primaryCheckout, top };
  // Without a folder around it that looks like a checkout, linked worktrees stop by themselves.
  return present === undefined || around === undefined
    ? found
    : { ...found, fault: { kind: 'unrecorded', option } };
};

/** Whether `directory` holds a config or a database, and is not only an empty board directory. */
const holdsBoard = async (host: BoardHost, directory: string): Promise<boolean> => {
  if (await isFile(join(directory, CONFIG_FILE))) {
    return true;
  }
  const database = join(directory, DATABASE_FILE);
  return (await isFile(database)) && !(await isRetired(host, database));
};

/**
 * The nearest board directory from `start` up to `top` that is not `used`, the one lif uses. The top
 * folder is left out: lif makes no board in that of a linked worktree, but a tool that copies ignored
 * files into a new worktree can put a copy there.
 */
const hiddenBoardIn = async (
  host: BoardHost,
  start: string,
  top: string,
  used: string,
): Promise<string | undefined> => {
  if (start === top) {
    return undefined;
  }
  const directory = join(start, BOARD_DIRECTORY);
  if ((await holdsBoard(host, directory)) && !(await isSame(directory, used))) {
    return directory;
  }
  return hiddenBoardIn(host, dirname(start), top, used);
};

/** The board directory beside the git directory, when it holds a config and is not `used`. */
const boardBesideGit = async (gitDirectory: string, used: string): Promise<string | undefined> => {
  const around = folderAround(gitDirectory);
  if (around === undefined) {
    return undefined;
  }
  // In an ordinary clone this is the board directory in use. It had no config a moment ago, but
  // another `lif init` can have written one since.
  const beside = join(around, BOARD_DIRECTORY);
  return (await isFile(join(beside, CONFIG_FILE))) && !(await isSame(beside, used))
    ? beside
    : undefined;
};

/** The board that would be passed over by using the one at `used`. See `FoundBoard`. */
const hiddenBoardFrom = async (
  host: BoardHost,
  { gitDirectory, top }: Repository,
  used: string,
  configured: boolean,
): Promise<FoundBoard['hiddenBoard']> => {
  const { cwd } = host;
  const below =
    top !== undefined && isInside(cwd, top) ? await hiddenBoardIn(host, cwd, top, used) : undefined;
  if (below !== undefined) {
    return { directory: below, place: 'below' };
  }
  const beside = configured ? undefined : await boardBesideGit(gitDirectory, used);
  return beside === undefined ? undefined : { directory: beside, place: 'beside-git' };
};

/** The database at `beside`, in the board directory `used`, when lif uses the one at `home`. */
const passedOverFrom = async (
  { gitDirectory }: Repository,
  used: string,
  beside: string,
  home: string,
): Promise<FoundBoard['passedOver']> => {
  // A link can make both paths lead to one database.
  if (!(await canBeFile(beside)) || !(await isFile(home)) || (await isSame(beside, home))) {
    return undefined;
  }
  const other = await boardBesideGit(gitDirectory, used);
  return {
    database: beside,
    ...(other === undefined ? {} : { otherConfig: join(other, CONFIG_FILE) }),
  };
};

/** The one way to find the board. Every command that reads or writes it starts here. */
export const resolveBoard = async (host: BoardHost): Promise<FoundBoard> => {
  const found = await repository(host);
  const root = found?.primaryCheckout ?? (await boardAbove(host.cwd)) ?? host.cwd;
  const directory = join(root, BOARD_DIRECTORY);
  // A sandboxed agent in a linked worktree can write the shared git directory, and not the
  // primary checkout.
  const beside = join(directory, DATABASE_FILE);
  const databaseHome = found ? join(found.gitDirectory, 'lif', DATABASE_FILE) : beside;
  const isHome = found !== undefined && (await isFile(databaseHome));
  const besideAlone = await loneLog(beside);
  const logAlone =
    !isHome && (besideAlone !== undefined || (await loneLog(databaseHome)) !== undefined);
  const besideLink = (await logBesideLink(beside)) ?? (await logBesideLink(databaseHome));
  // The database is taken to be where its log is, so that every command stops for it.
  const leftBehind =
    found !== undefined &&
    !isHome &&
    (besideAlone !== undefined || ((await canBeFile(beside)) && !(await isRetired(host, beside))));
  const database = leftBehind ? beside : databaseHome;
  const configured = await isFile(join(directory, CONFIG_FILE));
  const hiddenBoard =
    found === undefined ? undefined : await hiddenBoardFrom(host, found, directory, configured);
  const passedOver =
    found === undefined || leftBehind
      ? undefined
      : await passedOverFrom(found, directory, beside, databaseHome);
  return {
    configured,
    database,
    databaseHome,
    directory,
    exists: await isDirectory(directory),
    ...(logAlone ? { logAlone } : {}),
    ...(isHome && besideAlone !== undefined ? { logPassedOver: besideAlone } : {}),
    ...(besideLink === undefined ? {} : { logBesideLink: besideLink }),
    ...(found?.fault === undefined ? {} : { checkoutFault: found.fault }),
    ...(hiddenBoard === undefined ? {} : { hiddenBoard }),
    ...(passedOver === undefined ? {} : { passedOver }),
  };
};

export const configFile = ({ directory }: Board): string => join(directory, CONFIG_FILE);

export const ignoreFile = ({ directory }: Board): string => join(directory, IGNORE_FILE);

const holdsOwnRules = async (file: string): Promise<boolean> => {
  try {
    return (await readFile(file, 'utf8')) === IGNORE_ALL;
  } catch {
    return false;
  }
};

/**
 * The ignore files that a killed `lif init` set aside and that hold more than lif's own rules. A
 * directory that cannot be listed has none to name.
 */
export const setAsideIgnoreFiles = async ({ directory }: Board): Promise<string[]> => {
  let names: string[];
  try {
    names = await readdir(directory);
  } catch {
    return [];
  }
  const found = await Promise.all(
    names
      .filter((name) => SET_ASIDE.test(name))
      .map(async (name) => {
        const file = join(directory, name);
        const entry = await lstat(file);
        return entry.isFile() && !(await holdsOwnRules(file)) ? file : undefined;
      }),
  );
  return found.filter((file) => file !== undefined).toSorted();
};

type GitView = {
  /** The primary checkout by its real path. */
  readonly checkout: string;
  readonly gitDirectory: string;
  /** The board directory's real path from the checkout. Git does not follow a symbolic link. */
  readonly inside: string;
  /** Whether git can have no file of the board directory, because it lies elsewhere. */
  readonly isOutside: boolean;
};

/** Codes of a path that leads nowhere, or nowhere that lif may look. */
const UNRESOLVED = new Set(['ENOENT', 'ELOOP', 'ENOTDIR', 'EACCES', 'EPERM']);

/** The real path of the board directory, or its place in `checkout` when it leads nowhere. */
const realDirectory = async (directory: string, checkout: string): Promise<string> => {
  try {
    return await realpath(directory);
  } catch (error) {
    if (UNRESOLVED.has(codeOf(error))) {
      return join(checkout, BOARD_DIRECTORY);
    }
    throw error;
  }
};

/** How git sees the board directory, or `undefined` outside git. */
const gitView = async ({ databaseHome, directory }: Board): Promise<GitView | undefined> => {
  if (dirname(databaseHome) === directory) {
    return undefined;
  }
  const checkout = await realpath(dirname(directory));
  const inside = relative(checkout, await realDirectory(directory, checkout));
  const steps = inside.split(sep);
  return {
    checkout,
    gitDirectory: dirname(dirname(databaseHome)),
    inside,
    isOutside: isAbsolute(inside) || steps[0] === '..' || steps.includes('.git'),
  };
};

/**
 * Whether git and the disk mean the same path. Git on macOS stores a name in its composed Unicode form,
 * whatever form the disk has.
 */
const isSameName = (one: string, other: string): boolean => one.normalize() === other.normalize();

/** Runs `git` on the primary checkout, because git run in it may find another repository, or none. */
const gitOn = (host: BoardHost, { checkout, gitDirectory }: GitView, args: readonly string[]) =>
  git(host, ['--git-dir', gitDirectory, '--work-tree', checkout, ...args], checkout);

/**
 * The files that git tracks at or below `places`, which are paths from the top of the checkout. The
 * `./` keeps git from reading a name that starts with a colon as pathspec magic.
 */
const trackedAt = async (
  host: BoardHost,
  view: GitView,
  places: readonly string[],
): Promise<string[]> => {
  const paths = places.map((place) => `./${place}`);
  const answer = await gitOn(host, view, ['ls-files', '-z', '--', ...paths]);
  if (answer.code !== 0) {
    throw gitFailure(answer.stderr);
  }
  return answer.stdout.split('\0').filter(Boolean);
};

/** How many of `paths`, from the top of the checkout, git's ignore rules cover. */
const countIgnored = async (
  host: BoardHost,
  view: GitView,
  paths: readonly string[],
): Promise<number> => {
  // `--no-index` asks about the rules alone.
  const checked = await gitOn(host, view, [
    'check-ignore',
    '--no-index',
    '--',
    ...paths.map((path) => `./${path}`),
  ]);
  // 1 means that no path is ignored.
  if (checked.code > 1) {
    throw gitFailure(checked.stderr);
  }
  return checked.stdout.split('\n').filter(Boolean).length;
};

/**
 * Whether `file`, which git tracks at or below the folder that a linked board directory leads to, is
 * the board's. That folder can hold files of the project too.
 */
const isBoardFile = async ({ checkout, inside }: GitView, file: string): Promise<boolean> => {
  if (!isSameName(join(dirname(file)), join(inside))) {
    return false;
  }
  const name = basename(file);
  return name === IGNORE_FILE
    ? await holdsOwnRules(join(checkout, file))
    : BOARD_FILES.includes(name) || SET_ASIDE.test(name);
};

export type Tracked = {
  /** The files git tracks, from the top of the checkout. */
  readonly files: readonly string[];
  /** The primary checkout, where the paths below are to be given to git. */
  readonly checkout: string;
  readonly gitDirectory: string;
  /** The paths that cover every one of `files`. */
  readonly roots: readonly string[];
};

/** The files of the board directory that git tracks, or `undefined` when there are none. */
export const trackedByGit = async (host: BoardHost, board: Board): Promise<Tracked | undefined> => {
  const view = await gitView(board);
  if (view === undefined) {
    return undefined;
  }
  const { checkout, gitDirectory, inside, isOutside } = view;
  const places = [...new Set([BOARD_DIRECTORY, ...(isOutside ? [] : [inside])])];
  const listed = await Promise.all(
    places.map(async (place) => {
      const files = await trackedAt(host, view, [place]);
      if (place === BOARD_DIRECTORY) {
        return { files, roots: files.length > 0 ? [place] : [] };
      }
      const owned = await Promise.all(files.map((file) => isBoardFile(view, file)));
      const own = files.filter((_, index) => owned[index] === true);
      return { files: own, roots: own };
    }),
  );
  const files = listed.flatMap((found) => found.files);
  return files.length === 0
    ? undefined
    : { checkout, files, gitDirectory, roots: listed.flatMap(({ roots }) => roots) };
};

/** Whether the ignore file is a symbolic link, which git does not read. */
export const isIgnoreFileLink = (board: Board): Promise<boolean> =>
  isSymbolicLink(ignoreFile(board));

/**
 * Whether git's ignore rules hide the files in `BOARD_FILES` and `temporaryConfig`, the name in the
 * board directory that the config is first written under. Answers `undefined` outside git, where
 * there is nobody to ask. The board directory must exist.
 */
export const hiddenFromGit = async (
  host: BoardHost,
  board: Board,
  temporaryConfig: string,
): Promise<boolean | undefined> => {
  const view = await gitView(board);
  if (view === undefined) {
    return undefined;
  }
  const { inside, isOutside } = view;
  if (isOutside) {
    return true;
  }
  const paths = [...BOARD_FILES, temporaryConfig].map((name) => join(inside, name));
  return (await countIgnored(host, view, paths)) === paths.length;
};

/**
 * Whether the board directory is a symbolic link that git's ignore rules do not cover. The ignore file
 * inside the folder it leads to has no say over the link.
 */
export const isLinkSeenByGit = async (host: BoardHost, board: Board): Promise<boolean> => {
  if (!(await isSymbolicLink(board.directory))) {
    return false;
  }
  const view = await gitView(board);
  return view !== undefined && (await countIgnored(host, view, [BOARD_DIRECTORY])) === 0;
};

/** The files that `lif init` creates and git tracks, where they are missing from the checkout. */
export const missingTracked = async (
  host: BoardHost,
  board: Board,
): Promise<Pick<Tracked, 'checkout' | 'files'> | undefined> => {
  const view = await gitView(board);
  if (view === undefined || view.isOutside) {
    return undefined;
  }
  const { checkout, inside } = view;
  const names = [CONFIG_FILE, IGNORE_FILE].map((name) => join(inside, name));
  const tracked = await trackedAt(host, view, names);
  const taken = await Promise.all(names.map((file) => isTaken(join(checkout, file))));
  // By name, because git reads a folder's name as a pattern, which can match other files.
  const files = names
    .filter((_, index) => taken[index] === false)
    .flatMap((name) => tracked.find((file) => isSameName(file, name)) ?? []);
  return files.length === 0 ? undefined : { checkout, files };
};

/** The board, for a command that cannot work without one. */
export const requireBoard = async (host: BoardHost): Promise<FoundBoard> => {
  const board = await resolveBoard(host);
  await refuseSplitBoard(host, board, { creating: false });
  if (!board.exists) {
    throw new NoBoardError('No board here. Run `lif init` to create one.');
  }
  return board;
};
