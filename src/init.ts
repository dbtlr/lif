import { link, lstat, mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { Command, escapeControlCharacters, FatalError } from '@loomcli/core';
import { text } from '@loomcli/prompts';

import { hiddenFromGit, IGNORE_ALL, isLinkSeenByGit, missingTracked, resolveBoard } from './board';
import type { Board, BoardHost, FoundBoard } from './board';
import { defaultConfig } from './config';
import { codeOf, isSymbolicLink } from './files';
import { offerHook } from './hook-offer';
import { prefixFrom, validPrefix } from './prefix';
import { publish, temporaryFor, writing } from './publish';
import { commandOr, gitCommand, hideLink, refuseSplitBoard } from './refusals';
import { shellWord } from './shell';
import { offerRelocation, requireBoardContent, shownPath } from './store';
import type { BoardContext } from './store';

export class BoardNotIgnoredError extends FatalError {
  static override readonly code: string = 'board-not-ignored';
  override name = 'BoardNotIgnoredError';
}

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

/**
 * Removes the symbolic link seen at `file`, and never the file it names. The entry is set aside
 * before it is looked at again, so a regular file saved over the link in between is put back.
 */
export const removeLink = (file: string): Promise<void> =>
  writing(file, async () => {
    const aside = temporaryFor(file);
    try {
      await rename(file, aside);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') {
        return;
      }
      throw error;
    }
    if (!(await isSymbolicLink(aside))) {
      try {
        // Unlike a rename, a link never replaces what is there.
        await link(aside, file);
      } catch (error) {
        throw new FatalError(
          escapeControlCharacters(
            `lif stopped, because ${file} changed while lif was reading it. The file that was there is kept at ${aside}.`,
          ),
          { cause: error },
        );
      }
    }
    await rm(aside);
  });

/** Whether an ignore file ignores everything beside it, with no later rule that takes some back. */
const ignoresAll = (content: string): boolean => {
  const rules = content.split(/\r?\n/).map((line) => line.replace(/ +$/, ''));
  const last = rules.lastIndexOf('*');
  return last !== -1 && !rules.slice(last).some((rule) => rule.startsWith('!'));
};

/** The text of the ignore file that is there. */
const ignoreText = async (file: string): Promise<string> => {
  const refuse = (reason: string, options?: ErrorOptions) =>
    new FatalError(
      `lif stopped, because it cannot read ${escapeControlCharacters(file)} (${reason}), so it cannot tell whether git would see the board. Nothing was changed. Make it a file you can read, then run \`lif init\` again.`,
      options,
    );
  try {
    const entry = await lstat(file);
    if (entry.isFile()) {
      return await readFile(file, 'utf8');
    }
  } catch (error) {
    throw refuse(codeOf(error), { cause: error });
  }
  // Reading a named pipe would wait for a writer.
  throw refuse('not a regular file');
};

/**
 * Makes sure an ignore file keeps the board out of git. A symbolic link is replaced, because a
 * repository can ship one that names a file elsewhere. A regular file that is already there is never
 * changed: one that would let git see the board stops the run, or draws a warning outside git.
 */
const settleIgnoreFile = async (
  board: Board,
  temporaryConfig: string,
  context: BoardContext & { readonly host: BoardHost },
): Promise<void> => {
  const file = join(board.directory, '.gitignore');
  if (await isSymbolicLink(file)) {
    await removeLink(file);
  }
  if (await publish(file, IGNORE_ALL)) {
    return;
  }
  const rules = await ignoreText(file);
  const hidden = await hiddenFromGit(context.host, board, basename(temporaryConfig));
  if (hidden === false) {
    throw new BoardNotIgnoredError(
      `lif stopped, because git would see the board with the rules in ${escapeControlCharacters(file)}. Nothing was changed. Add a last line that holds only * to that file, then run \`lif init\` again.`,
    );
  }
  if (hidden === undefined && !ignoresAll(rules)) {
    await context.out.warn(
      `lif kept ${shownPath(file, context)} as it is. If this folder becomes a git repository, git may see the board. To hide it, add a last line that holds only * to that file.`,
    );
  }
};

/** Stops when git would see a new board whatever its ignore file says. */
const refuseSeenBoard = async (host: BoardHost, board: FoundBoard): Promise<void> => {
  if (await isLinkSeenByGit(host, board)) {
    throw new BoardNotIgnoredError(
      escapeControlCharacters(
        `lif stopped, because ${board.directory} is a symbolic link that git can see, and an ignore file inside the folder cannot hide the link. Nothing was changed. ${hideLink(board)} Then run \`lif init\` again.`,
      ),
    );
  }
  const missing = await missingTracked(host, board);
  if (missing === undefined) {
    return;
  }
  const { checkout, files } = missing;
  const advice = (args: string) =>
    commandOr(
      [checkout, ...files],
      gitCommand(
        host,
        `-C ${shellWord(checkout)} --literal-pathspecs ${args} -- ${files.map(shellWord).join(' ')}`,
      ),
      `in ${checkout}, run \`${gitCommand(host, `--literal-pathspecs ${args}`)}\` on ${files.join(' and ')}`,
    );
  throw new BoardNotIgnoredError(
    escapeControlCharacters(
      `lif stopped, because git tracks ${files.join(' and ')}, missing from ${checkout}, and would show what lif writes there as a change. Nothing was changed. To bring back what git tracks, ${advice('-c index.sparse=false restore --ignore-skip-worktree-bits')}. To start without it, ${advice('rm --cached --sparse')}. Then run \`lif init\` again.`,
    ),
  );
};

/** Offers to relocate a left-behind database, and says what became of it. */
const relocate = async (board: Board, context: BoardContext): Promise<void> => {
  const outcome = await offerRelocation(board, context);
  await context.out.print(
    {
      'already-relocated': `The board's database is already relocated to ${shownPath(board.databaseHome, context)}`,
      left: `Left the board's database at ${shownPath(board.database, context)}. Run \`lif init\` again to relocate it.`,
      relocated: `Relocated the board's database to ${shownPath(board.databaseHome, context)}`,
    }[outcome],
  );
};

export const init = new Command('init', { description: 'Create the board for this project.' })
  .option('prefix', {
    description: 'The start of every task ID. The default comes from the folder name.',
    type: 'string',
    validate: validPrefix,
  })
  .action(async (context) => {
    const { host, interactive, options, out } = context;
    const board = await resolveBoard(host);
    await refuseSplitBoard(host, board, { creating: true });
    const config = join(board.directory, 'config.yaml');
    const alreadyExists = `A board already exists at ${shownPath(board.directory, context)}. Nothing changed.`;
    // A board directory without a config is left by an `init` that failed, so it is completed.
    if (await exists(config)) {
      if (board.database !== board.databaseHome) {
        await relocate(board, context);
        return;
      }
      await requireBoardContent(board);
      await out.print(alreadyExists);
      return;
    }
    await refuseSeenBoard(host, board);
    const offered = prefixFrom(basename(dirname(board.directory)));
    const prefix =
      options.prefix ??
      (interactive
        ? await text(context, { default: offered, message: 'ID prefix', validate: validPrefix })
        : offered);
    try {
      await mkdir(board.directory, { recursive: true });
    } catch (error) {
      throw new FatalError(
        escapeControlCharacters(`lif cannot create ${board.directory}: ${String(error)}`),
        { cause: error },
      );
    }
    // Before the config, so that git never sees it. A `.gitignore` here outranks the project's own.
    // Named now, so that git is asked about the name that is used. A killed run leaves it behind.
    const temporary = temporaryFor(config);
    await settleIgnoreFile(board, temporary, context);
    // Another `init` may have published the config since the check above.
    const created = await publish(config, defaultConfig(prefix), { temporary });
    await out.print(
      created ? `Created the board's config at ${shownPath(config, context)}` : alreadyExists,
    );
    if (created) {
      await offerHook(context);
    }
  });
