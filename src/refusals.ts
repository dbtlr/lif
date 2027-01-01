/**
 * Where lif stops because going on would give a clone two boards, or hide what one of them records. Each
 * message says how to go on, with a command where one command does it.
 */
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { escapeControlCharacters, FatalError } from '@loomcli/core';

import { CONFIG_FILE, resolveBoard } from './board';
import type { BoardHost, FoundBoard } from './board';
import { canBeFile, isDirectory, isFile, isSymbolicLink, isTaken } from './files';
import { shellWord } from './shell';
import { relocatedMeanwhile, requireBoardContent } from './store';
import { canBelongTogether, canRejoin, countTasks, isRetired, loneLog } from './task-count';
import type { LogBesideLink, LoneLog, TaskCount } from './task-count';

/** Joins names in a message. */
export const LIST = new Intl.ListFormat('en');

const emptied = (path: string): string =>
  `The database at ${path} holds no tasks: a relocation copied them to another database and emptied this one.`;

/** How long both databases of a relocation that is under way can hold its tasks. */
const RELOCATION_GRACE_MS = 2000;

export class HiddenBoardError extends FatalError {
  static override readonly code: string = 'hidden-board';
  override name = 'HiddenBoardError';
}

export class UnrecordedCheckoutError extends FatalError {
  static override readonly code: string = 'unrecorded-checkout';
  override name = 'UnrecordedCheckoutError';
}

export class UnlinkedCheckoutError extends FatalError {
  static override readonly code: string = 'unlinked-checkout';
  override name = 'UnlinkedCheckoutError';
}

/**
 * A command to run on `paths`, or `words` that say the same. A message shows a control character by
 * its code, so a command that holds one would name another path.
 */
export const commandOr = (paths: readonly string[], command: string, words: string): string =>
  paths.some((path) => escapeControlCharacters(path) !== path) ? words : `run \`${command}\``;

const gitDirectoryOf = ({ databaseHome }: FoundBoard): string => dirname(dirname(databaseHome));

/** The variables that point git at another repository, index, or config than the folder it runs in. */
export const GIT_POINTERS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_CONFIG',
];

/**
 * A git command to print, with `args` as the shell reads them. lif ignores `GIT_POINTERS` in its own
 * runs of git, so where this run has one, the command clears them for the shell it is pasted into.
 */
export const gitCommand = ({ env }: Pick<BoardHost, 'env'>, args: string): string =>
  GIT_POINTERS.some((name) => env[name] !== undefined)
    ? `env ${GIT_POINTERS.map((name) => `-u ${name}`).join(' ')} git ${args}`
    : `git ${args}`;

/** What hides a symbolic link at `.lif` from git, which no ignore file inside the folder can do. */
export const hideLink = (board: FoundBoard): string =>
  `Add a line that holds only /.lif to ${join(gitDirectoryOf(board), 'info', 'exclude')}. If a .gitignore of the project still shows the link, put a folder there in its place.`;

/** Upper-cases the first letter, for advice that starts a sentence. */
export const sentence = (advice: string): string =>
  advice.charAt(0).toUpperCase() + advice.slice(1);

/** A stop that `lif doctor` lists as a problem and then goes on with its other checks. */
export abstract class HiddenRecordsError extends FatalError {
  /** The code of the finding, which is the code of the error too. */
  abstract readonly finding: string;
  override name = 'HiddenRecordsError';
  /** The board as it was found. */
  readonly board: FoundBoard;
  readonly problem: string;
  readonly remedy: string;

  constructor(board: FoundBoard, problem: string, remedy: string) {
    super(`${problem} Nothing was changed. ${remedy}`);
    this.board = board;
    this.problem = problem;
    this.remedy = remedy;
  }
}

/** Two databases of one board, where using one can hide what the other holds. */
export class TwoDatabasesError extends HiddenRecordsError {
  static override readonly code = 'two-databases';
  readonly finding = TwoDatabasesError.code;
  override name = 'TwoDatabasesError';
}

/** A log that the database in use does not read, where going on can hide its tasks. */
export class LogWithoutDatabaseError extends HiddenRecordsError {
  static override readonly code = 'log-without-database';
  readonly finding = LogWithoutDatabaseError.code;
  override name = 'LogWithoutDatabaseError';
}

/** A database that a relocation emptied, where lif would use it. The tasks are somewhere else. */
export class EmptiedDatabaseError extends HiddenRecordsError {
  static override readonly code = 'database-emptied';
  readonly finding = EmptiedDatabaseError.code;
  override name = 'EmptiedDatabaseError';
}

/** Says that a board waits for the next run, when the checkout must be put right before it moves. */
const boardWaiting = ({ configured, hiddenBoard }: FoundBoard): string =>
  configured || hiddenBoard === undefined
    ? ''
    : ` That run says how to bring over the board at ${hiddenBoard.directory}.`;

const checkoutOf = ({ directory }: FoundBoard): string => dirname(directory);

const recordAdvice = (host: BoardHost, checkout: string, option: string): string => {
  const record = gitCommand(host, `config${option} core.worktree`);
  return commandOr(
    [checkout],
    `${record} ${shellWord(checkout)}`,
    `in the top folder of the primary checkout, run \`${record} "$(pwd)"\``,
  );
};

const recordCheckout = (host: BoardHost, board: FoundBoard, option: string): string => {
  const checkout = checkoutOf(board);
  const advice = recordAdvice(host, checkout, option);
  return `lif stopped, because git does not record that ${checkout} is the primary checkout, so linked worktrees would not find a board here. Nothing was changed. ${sentence(advice)}, then run the command again.${boardWaiting(board)}`;
};

const linkOf = (board: FoundBoard): string => join(checkoutOf(board), '.git');

/** What makes git find the repository from inside a checkout that has no `.git`. */
const linkAdvice = (board: FoundBoard): string => {
  const gitDirectory = gitDirectoryOf(board);
  const link = linkOf(board);
  return commandOr(
    [link, gitDirectory],
    `printf 'gitdir: %s\\n' ${shellWord(gitDirectory)} > ${shellWord(link)}`,
    `put a file named .git in that checkout that holds the line "gitdir: " and then the path of the repository`,
  );
};

/** Why git, and so lif, does not find the repository from inside the checkout, and what helps. */
export const linkCheckout = async (board: FoundBoard, setting: string): Promise<string> => {
  const checkout = checkoutOf(board);
  const next = `then run the command again.${boardWaiting(board)}`;
  if (!(await isDirectory(checkout))) {
    return escapeControlCharacters(
      `core.worktree in ${setting} names ${checkout} as the primary checkout, and that folder is not there. Correct it, ${next}`,
    );
  }
  const problem = `git does not find the repository at ${gitDirectoryOf(board)} from inside its primary checkout at ${checkout}, so lif there cannot share a database with the rest of the clone.`;
  if (await isTaken(linkOf(board))) {
    return escapeControlCharacters(
      `${problem} The .git in that folder leads elsewhere. Either it is out of date, or core.worktree in ${setting} names the wrong folder. Correct the one that is wrong, ${next}`,
    );
  }
  return escapeControlCharacters(`${problem} ${sentence(linkAdvice(board))}, ${next}`);
};

const unlinkedCheckout = async (
  board: FoundBoard,
  setting: string,
): Promise<UnlinkedCheckoutError> => {
  const reason = await linkCheckout(board, setting);
  return new UnlinkedCheckoutError(`lif stopped and changed nothing, because ${reason}`);
};

/** How to go on when the repository has its own board beside the hidden one. */
const chooseBoard = (hidden: string, { directory }: FoundBoard): string => {
  const aside = `${hidden}-unused`;
  const advice = commandOr(
    [hidden],
    `mv ${shellWord(hidden)} ${shellWord(aside)}`,
    `rename ${hidden}`,
  );
  return `There are two boards here: one at ${hidden}, and the repository's own at ${directory}. A repository has one board, and lif cannot merge two. Nothing was changed. To use the repository's board here, set the other aside: ${advice}. To use the other one, move ${dirname(hidden)} out of the repository.`;
};

/** Brings the board at `hidden` to `directory`. A link is made again, because a moved one can break. */
const bringBoard = async (hidden: string, directory: string): Promise<string> => {
  if (await isSymbolicLink(hidden)) {
    const target = await realpath(hidden);
    return commandOr(
      [target, directory],
      `ln -s ${shellWord(target)} ${shellWord(directory)}`,
      `make ${directory} a symbolic link to ${target}`,
    );
  }
  return commandOr(
    [hidden, directory],
    `mv ${shellWord(hidden)} ${shellWord(directory)}`,
    `move ${hidden} to ${directory}`,
  );
};

/** Brings only the config at `config` to `directory`, beside a database that is already there. */
const bringConfig = (config: string, directory: string): string =>
  commandOr(
    [config, directory],
    `mv ${shellWord(config)} ${shellWord(directory)}/`,
    `move ${config} to ${directory}`,
  );

/** What stays behind in the board directory `hidden` when only its config is taken, as a sentence. */
const leftWith = async (hidden: string, name: string): Promise<string> => {
  const place = join(hidden, name);
  if (await canBeFile(place)) {
    return ` The board at ${hidden} has a database of its own, which can hold other tasks, and this sets those aside.`;
  }
  const alone = await loneLog(place);
  return alone === undefined
    ? ''
    : ` The board at ${hidden} has a database log at ${alone.log} without its database, which can hold recent tasks, and this leaves it behind.`;
};

/**
 * How to go on when the only board is the hidden one. A board directory that is already there must
 * go first, because `mv` would put the board inside it. So must a database of the repository, which
 * can hold tasks that only lack a config. A database in that directory can stay instead, when the
 * config of the hidden board is brought to it.
 */
const moveBoard = async (
  { directory: hidden, place }: NonNullable<FoundBoard['hiddenBoard']>,
  { database, directory, exists }: FoundBoard,
): Promise<string> => {
  const bring = await bringBoard(hidden, directory);
  const start = `This repository has no board in its primary checkout, but there is one at ${hidden}. lif uses only a board in the primary checkout, where every worktree finds it. Nothing was changed.`;
  const checkout = dirname(directory);
  if (place === 'below' && (await canBeFile(database))) {
    const inTheWay = [...new Set([...(exists ? [directory] : []), dirname(database)])].join(
      ' and ',
    );
    return `${start} The repository also has a database at ${database}, which can hold tasks. To use those tasks, run \`lif init\` in ${checkout}. To use the board at ${hidden} instead, first move ${inTheWay} out of the way, which sets those tasks aside. Then ${bring}, and run the command again.`;
  }
  // Beside the git directory, where the database here lacks only the config that is there.
  if (dirname(database) === directory && (await canBeFile(database))) {
    const bringOnly = bringConfig(join(hidden, CONFIG_FILE), directory);
    const others = await leftWith(hidden, basename(database));
    return `${start} The primary checkout also has a database at ${database}, which can hold tasks. To use those tasks, ${bringOnly}, and run the command again.${others} To use the board at ${hidden} instead, first move ${directory} out of the way, which sets those tasks aside. Then ${bring}, and run the command again.`;
  }
  const move = exists ? `First move ${directory} out of the way. Then ${bring}` : sentence(bring);
  const another =
    place === 'below' ? ` To start another board instead, run \`lif init\` in ${checkout}.` : '';
  return `${start} ${move}, and run the command again.${another}`;
};

/** A name beside `folder` for what is set aside, which nothing has yet. */
const unusedName = async (folder: string, attempt = 1): Promise<string> => {
  const name = `${folder}-unused${attempt === 1 ? '' : `-${attempt}`}`;
  return (await isTaken(name)) ? unusedName(folder, attempt + 1) : name;
};

/** How to keep either of two databases, once git leads every worktree to both. An emptied one is not offered. */
const chooseDatabase = async (
  { configured, databaseHome, directory }: FoundBoard,
  { database, otherConfig }: NonNullable<FoundBoard['passedOver']>,
  isHomeEmptied: boolean,
): Promise<string> => {
  const folder = dirname(databaseHome);
  const aside = await unusedName(folder);
  const keepBeside = commandOr(
    [folder],
    `mv ${shellWord(folder)} ${shellWord(aside)}`,
    `rename the folder ${folder}`,
  );
  // Under the git directory, where git never sees it, whatever the board's ignore file says.
  const keepHome = commandOr(
    [database, aside],
    `mkdir ${shellWord(aside)} && mv ${shellWord(database)}* ${shellWord(aside)}/`,
    `move ${database}, and the files beside it whose names start with ${basename(database)}, to another folder`,
  );
  const choices = isHomeEmptied
    ? `keep the one at ${database} and set the emptied one aside: ${keepBeside}.`
    : `keep one and set the other aside. To keep the one at ${database}, ${keepBeside}. To keep the one at ${databaseHome}, ${keepHome}.`;
  if (otherConfig === undefined) {
    return choices;
  }
  const also = `${choices} ${isHomeEmptied ? 'Also' : 'Either way'},`;
  return configured
    ? `${also} lif uses the config in ${directory} and not the one at ${otherConfig}, so copy over what you need from that one.`
    : `${also} bring the board's config to the primary checkout: ${bringConfig(otherConfig, directory)}.`;
};

/** How to end with one database that every worktree finds. */
const oneDatabase = async (
  host: BoardHost,
  board: FoundBoard,
  passedOver: NonNullable<FoundBoard['passedOver']>,
  isHomeEmptied: boolean,
): Promise<string> => {
  const { checkoutFault } = board;
  if (checkoutFault?.kind === 'unlinked' && (await isTaken(linkOf(board)))) {
    // Which folder is the checkout is open, and so is which databases there are.
    const reason = await linkCheckout(board, checkoutFault.setting);
    return `${sentence(reason)} If there are still two, that run says how to keep either.`;
  }
  const choices = await chooseDatabase(board, passedOver, isHomeEmptied);
  const again = 'Then run the command again.';
  if (checkoutFault === undefined) {
    return `${sentence(choices)} ${again}`;
  }
  const first =
    checkoutFault.kind === 'unlinked'
      ? `${linkAdvice(board)}, so that git finds the repository from the primary checkout`
      : `${recordAdvice(host, checkoutOf(board), checkoutFault.option)}, so that linked worktrees find the board here`;
  return `First ${first}. Then ${choices} ${again}`;
};

/** When the file was last written, or 0 when it is gone. */
const writtenAt = async (path: string): Promise<number> => {
  try {
    const { mtimeMs } = await stat(path);
    return mtimeMs;
  } catch {
    return 0;
  }
};

const holding = (path: string, count: TaskCount): string => {
  if ('unknown' in count) {
    return `lif cannot tell whether the one at ${path} holds anything, because ${count.unknown}.`;
  }
  if (count.isEmptyFile) {
    return `The one at ${path} is damaged (it is empty).`;
  }
  const { isKept, tasks } = count;
  const others = tasks === 0 && isKept ? ', but it holds groups or a direction' : '';
  return `The one at ${path} holds ${tasks === 0 ? 'no' : tasks} ${tasks === 1 ? 'task' : 'tasks'}${others}.`;
};

/** Stops when using the board's database would pass over one that holds something, or that may. */
const refuseTwoDatabases = async (host: BoardHost, board: FoundBoard): Promise<void> => {
  const { databaseHome, passedOver } = board;
  if (passedOver === undefined) {
    return;
  }
  // A relocation puts the new database in place a moment before it empties the old one.
  const started = Date.now();
  const deadline = Math.min(await writtenAt(databaseHome), started) + RELOCATION_GRACE_MS;
  let count = await countTasks(host, passedOver.database);
  while (('unknown' in count || count.isKept) && Date.now() < deadline) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each look waits for the one before it.
    await Bun.sleep(50);
    // oxlint-disable-next-line eslint/no-await-in-loop -- As above.
    count = await countTasks(host, passedOver.database);
  }
  if (!('unknown' in count) && !count.isKept) {
    return;
  }
  const used = await countTasks(host, databaseHome);
  const isHomeEmptied = 'tasks' in used && used.isRetired === true;
  // Where git leads to both, a relocation that was killed is the usual cause.
  const copied =
    board.checkoutFault === undefined &&
    passedOver.otherConfig === undefined &&
    'tasks' in used &&
    !used.isEmptyFile &&
    !isHomeEmptied
      ? ` If a relocation was cut short, the one at ${databaseHome} is the copy, and any later work is in it.`
      : '';
  const start = isHomeEmptied
    ? emptied(databaseHome)
    : `This board has two databases, and lif cannot merge them. ${holding(databaseHome, used)}`;
  const problem = `${start} ${holding(passedOver.database, count)}${copied}`;
  const tell =
    'remedy' in count
      ? `So that lif can tell, ${count.remedy}, then run the command again. Or choose now. `
      : '';
  const Refusal = isHomeEmptied ? EmptiedDatabaseError : TwoDatabasesError;
  throw new Refusal(
    board,
    escapeControlCharacters(problem),
    escapeControlCharacters(`${tell}${await oneDatabase(host, board, passedOver, isHomeEmptied)}`),
  );
};

/** Stops when the only database is one that a relocation emptied, where a new one would hide the tasks. */
const refuseEmptied = async (host: BoardHost, board: FoundBoard): Promise<void> => {
  const { database, databaseHome, directory } = board;
  // When one that is left behind has the mark, it came since the board was found. See `openStore`.
  if (database !== databaseHome || !(await isRetired(host, database))) {
    return;
  }
  // Outside git the folder can have become a repository since, and the tasks are where they belong.
  const now = await resolveBoard(host);
  if (now.database !== database) {
    throw relocatedMeanwhile(database);
  }
  const name = basename(database);
  const git =
    dirname(database) === directory
      ? 'If you moved the .git of this folder, put it back.'
      : 'If you moved a Git directory that has them, put it back.';
  throw new EmptiedDatabaseError(
    board,
    escapeControlCharacters(emptied(database)),
    // Everything goes first, because the log of the emptied file would empty the one put there. SQLite
    // finds a log by the name of its database, and tells the two kinds apart by the ending.
    `${git} Otherwise, first move every file in that folder whose name starts with ${name} elsewhere. Then put the database that has them there as ${name}, or a copy of it. If it has a log, put that there too and keep its ending: ${name}-wal or ${name}-journal. Without a database, lif starts an empty one.`,
  );
};

/** The advice to move the shared database back beside its log, where that would bring the tasks back. */
const moveBackAdvice = async (
  host: BoardHost,
  databaseHome: string,
  database: string,
): Promise<string> => {
  // The file and not a link to it, because SQLite looks for the log beside the file.
  const moved = await realpath(databaseHome);
  // Into a folder, `mv` would put it inside.
  if ((await isTaken(database)) || !(await canRejoin(host, moved, database))) {
    return '';
  }
  const moveBack = commandOr(
    [moved, database],
    `mv -n ${shellWord(moved)} ${shellWord(database)}`,
    `move ${moved} to ${database}`,
  );
  return `If you moved that database from ${database} and have not used lif since, move it back: ${moveBack}. If \`lif init\` put it there, leave it: it is a copy, and the log does not belong to it. Otherwise, `;
};

/** Stops for a log in the board directory that can hold tasks the shared database lacks. */
const refuseLogPassedOver = async (
  host: BoardHost,
  board: FoundBoard,
  { database, files, log }: LoneLog,
): Promise<never> => {
  const { databaseHome } = board;
  const advice = await moveBackAdvice(host, databaseHome, database);
  const aside = `move ${LIST.format(files)} elsewhere and keep the log.`;
  throw new LogWithoutDatabaseError(
    board,
    escapeControlCharacters(
      `The database log at ${log} has no database beside it, and can hold recent tasks. The board uses the database at ${databaseHome}.`,
    ),
    escapeControlCharacters(
      `${advice}${advice === '' ? sentence(aside) : aside} Do not put it beside a database that was used since, because it can damage that one. Then run the command again.`,
    ),
  );
};

/** Stops for a log beside a link at `lif.db`, which SQLite does not read with the database there. */
const refuseLogBesideLink = async (
  host: BoardHost,
  board: FoundBoard,
  { database, files, log, target }: LogBesideLink,
): Promise<never> => {
  const place = `${target}${log.slice(database.length)}`;
  // An empty log can be there, which `mv -n` would not replace.
  const mv = (await isTaken(place)) ? 'mv' : 'mv -n';
  const moveBeside = commandOr(
    [log, place],
    `${mv} ${shellWord(log)} ${shellWord(place)}`,
    `move ${log} to ${place}`,
  );
  const aside = `move ${LIST.format(files)} elsewhere and keep the log.`;
  const advice =
    (await canBelongTogether(host, target, database)) === true
      ? `If that is the database that you moved from beside the log, and you have not used lif since, move the log beside it: ${moveBeside}. Otherwise, ${aside}`
      : sentence(aside);
  throw new LogWithoutDatabaseError(
    board,
    escapeControlCharacters(
      `The database log at ${log} is beside a link to the database at ${target}, which does not use it. The log can hold recent tasks.`,
    ),
    escapeControlCharacters(
      `${advice} Do not put it beside another database, or one that was used since, because it can damage that one. Then run the command again.`,
    ),
  );
};

/**
 * Stops when the board must not be used as it was found, or when `creating` one here would split the
 * clone. A board that has a config stays in use in an unusual checkout, as it was before.
 */
export const refuseSplitBoard = async (
  host: BoardHost,
  board: FoundBoard,
  { creating }: { readonly creating: boolean },
): Promise<void> => {
  // First, because the advice on a hidden board can move the board directory out of the way, and the
  // advice on a missing config is to run `lif init`, which makes none beside a log left alone.
  if (board.logAlone) {
    await requireBoardContent(board);
  }
  if (board.logPassedOver !== undefined) {
    await refuseLogPassedOver(host, board, board.logPassedOver);
  }
  if (board.logBesideLink !== undefined) {
    await refuseLogBesideLink(host, board, board.logBesideLink);
  }
  await refuseTwoDatabases(host, board);
  await refuseEmptied(host, board);
  const { checkoutFault, configured, hiddenBoard } = board;
  if (configured) {
    if (hiddenBoard !== undefined) {
      throw new HiddenBoardError(
        escapeControlCharacters(chooseBoard(hiddenBoard.directory, board)),
      );
    }
    // Such a checkout and the rest of the clone use the same database only while there is one, and
    // a relocation would take it out of reach of the checkout.
    if (
      checkoutFault?.kind === 'unlinked' &&
      ((creating && board.database !== board.databaseHome) || !(await isFile(board.database)))
    ) {
      throw await unlinkedCheckout(board, checkoutFault.setting);
    }
    return;
  }
  if (hiddenBoard === undefined && !creating) {
    return;
  }
  if (checkoutFault?.kind === 'unrecorded') {
    throw new UnrecordedCheckoutError(
      escapeControlCharacters(recordCheckout(host, board, checkoutFault.option)),
    );
  }
  if (checkoutFault?.kind === 'unlinked') {
    throw await unlinkedCheckout(board, checkoutFault.setting);
  }
  if (hiddenBoard !== undefined) {
    throw new HiddenBoardError(escapeControlCharacters(await moveBoard(hiddenBoard, board)));
  }
};
