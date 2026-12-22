import { link, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

import { Command, FatalError } from '@loomcli/core';
import { text } from '@loomcli/prompts';

import { resolveBoard } from './board';
import type { Board } from './board';
import { defaultConfig } from './config';
import { prefixFrom, validPrefix } from './prefix';
import { offerRelocation, shownPath } from './store';
import type { BoardContext } from './store';

const exists = async (path: string): Promise<boolean> => {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
};

/** Creates `file` whole or not at all. Answers `false` when it is already there. */
const publish = async (file: string, content: string): Promise<boolean> => {
  const temporary = `${file}.${crypto.randomUUID()}`;
  try {
    await writeFile(temporary, content);
    await link(temporary, file);
    return true;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      return false;
    }
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
};

/**
 * Puts `content` at `file` in one step. It replaces whatever entry is there and never writes
 * through it, so a symbolic link a repository ships at `file` cannot aim the write elsewhere.
 */
const replace = async (file: string, content: string): Promise<void> => {
  const temporary = `${file}.${crypto.randomUUID()}`;
  try {
    await writeFile(temporary, content, { flag: 'wx' });
    await rename(temporary, file);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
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
    const { host, interactive, options, out, style } = context;
    const board = await resolveBoard(host);
    const config = join(board.directory, 'config.yaml');
    const alreadyExists = `A board already exists at ${style.escape(board.directory)}. Nothing changed.`;
    // A board directory without a config is left by an `init` that failed, so it is completed.
    if (await exists(config)) {
      await (board.database === board.databaseHome
        ? out.print(alreadyExists)
        : relocate(board, context));
      return;
    }
    const offered = prefixFrom(basename(dirname(board.directory)));
    const prefix =
      options.prefix ??
      (interactive
        ? await text(context, { default: offered, message: 'ID prefix', validate: validPrefix })
        : offered);
    try {
      await mkdir(board.directory, { recursive: true });
    } catch (error) {
      throw new FatalError(`lif cannot create ${board.directory}: ${String(error)}`, {
        cause: error,
      });
    }
    // Before the config, so that git never sees it. A `.gitignore` here outranks the project's own.
    await replace(join(board.directory, '.gitignore'), '*\n');
    // Another `init` may have published the config since the check above.
    const created = await publish(config, defaultConfig(prefix));
    await out.print(
      created ? `Created the board's config at ${style.escape(config)}` : alreadyExists,
    );
  });
