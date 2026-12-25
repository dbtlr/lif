/**
 * Where lif stops because going on would give a clone two boards, or hide the tasks of one. Each
 * message says how to go on, with a command where one command does it.
 */
import { realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { escapeControlCharacters, FatalError } from '@loomcli/core';

import type { FoundBoard } from './board';
import { isDirectory, isFile, isSymbolicLink, isTaken } from './files';
import { shellWord } from './shell';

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

/** Upper-cases the first letter, for advice that starts a sentence. */
export const sentence = (advice: string): string =>
  advice.charAt(0).toUpperCase() + advice.slice(1);

/** Says that a board waits for the next run, when the checkout must be put right before it moves. */
const boardWaiting = ({ configured, hiddenBoard }: FoundBoard): string =>
  configured || hiddenBoard === undefined
    ? ''
    : ` That run says how to bring over the board at ${hiddenBoard.directory}.`;

const checkoutOf = ({ directory }: FoundBoard): string => dirname(directory);

const recordCheckout = (board: FoundBoard, option: string): string => {
  const checkout = checkoutOf(board);
  const record = `git config${option} core.worktree`;
  const advice = commandOr(
    [checkout],
    `${record} ${shellWord(checkout)}`,
    `in the top folder of that checkout, run \`${record} "$(pwd)"\``,
  );
  return `lif stopped, because git does not record that ${checkout} is the primary checkout, so linked worktrees would not find a board here. Nothing was changed. ${sentence(advice)}, then run the command again.${boardWaiting(board)}`;
};

/** Why git, and so lif, does not find the repository from inside the checkout, and what helps. */
export const linkCheckout = async (board: FoundBoard, setting: string): Promise<string> => {
  const checkout = checkoutOf(board);
  const gitDirectory = dirname(dirname(board.databaseHome));
  const link = join(checkout, '.git');
  const next = `then run the command again.${boardWaiting(board)}`;
  if (!(await isDirectory(checkout))) {
    return escapeControlCharacters(
      `core.worktree in ${setting} names ${checkout} as the primary checkout, and that folder is not there. Correct it, ${next}`,
    );
  }
  const problem = `git does not find the repository at ${gitDirectory} from inside its primary checkout at ${checkout}, so lif there cannot share a database with the rest of the clone.`;
  if (await isTaken(link)) {
    return escapeControlCharacters(
      `${problem} The .git in that folder leads elsewhere. Either it is out of date, or core.worktree in ${setting} names the wrong folder. Correct the one that is wrong, ${next}`,
    );
  }
  const advice = commandOr(
    [checkout, gitDirectory],
    `printf 'gitdir: %s\\n' ${shellWord(gitDirectory)} > ${shellWord(link)}`,
    `put a file named .git in that checkout that holds the line "gitdir: " and then the path of the repository`,
  );
  return escapeControlCharacters(`${problem} ${sentence(advice)}, ${next}`);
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

/**
 * How to go on when the only board is the hidden one. A board directory that is already there must
 * go first, because `mv` would put the board inside it. So must a database of the repository, which
 * can hold tasks that only lack a config.
 */
const moveBoard = async (
  { directory: hidden, place }: NonNullable<FoundBoard['hiddenBoard']>,
  { database, directory, exists }: FoundBoard,
): Promise<string> => {
  const bring = await bringBoard(hidden, directory);
  const start = `This repository has no board in its primary checkout, but there is one at ${hidden}. lif uses only a board in the primary checkout, where every worktree finds it. Nothing was changed.`;
  const checkout = dirname(directory);
  if (place === 'below' && (await isFile(database))) {
    const inTheWay = [...new Set([...(exists ? [directory] : []), dirname(database)])].join(
      ' and ',
    );
    return `${start} The repository also has a database at ${database}, which can hold tasks. To use those tasks, run \`lif init\` in ${checkout}. To use the board at ${hidden} instead, first move ${inTheWay} out of the way, which sets those tasks aside. Then ${bring}, and run the command again.`;
  }
  const move = exists ? `First move ${directory} out of the way. Then ${bring}` : sentence(bring);
  const another =
    place === 'below' ? ` To start another board instead, run \`lif init\` in ${checkout}.` : '';
  return `${start} ${move}, and run the command again.${another}`;
};

/**
 * Stops when the board must not be used as it was found, or when `creating` one here would split the
 * clone. A board that has a config stays in use in an unusual checkout, as it was before.
 */
export const refuseSplitBoard = async (
  board: FoundBoard,
  { creating }: { readonly creating: boolean },
): Promise<void> => {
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
      escapeControlCharacters(recordCheckout(board, checkoutFault.option)),
    );
  }
  if (checkoutFault?.kind === 'unlinked') {
    throw await unlinkedCheckout(board, checkoutFault.setting);
  }
  if (hiddenBoard !== undefined) {
    throw new HiddenBoardError(escapeControlCharacters(await moveBoard(hiddenBoard, board)));
  }
};
