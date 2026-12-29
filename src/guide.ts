/** `lif guide`: the project's rules for a coding agent, and what a session-start hook prints. */
import { readdir } from 'node:fs/promises';

import { Command, escapeControlCharacters, FatalError } from '@loomcli/core';

import { CONFIG_FILE, resolveBoard } from './board';
import type { BoardHost, FoundBoard } from './board';
import { ConfigError, readConfig } from './config';
import { readProjectDirection } from './directions';
import { isFile } from './files';
import { guideText, HOOK_LIMIT, hookGuide } from './guide-text';
import { refuseSplitBoard } from './refusals';
import { openBoard, openStore, read } from './store';

const explained = (problem: string, detail: string): string =>
  `This project tracks its work on a lif board, but lif ${problem}, so lif commands will not work yet.\n\n${detail}\n\nTell the user, and do not guess at the rules.\n`;

/** The explanation of a config with faults, listing as many as fit and counting the rest. */
const explainedFaults = ({ faults, file }: ConfigError): string => {
  const path = escapeControlCharacters(file);
  const lines = faults.map(({ line, message }) => `${path}, line ${line}: ${message}`);
  const listing = (count: number): string => {
    const rest = lines.length - count;
    const more = rest === 0 ? [] : [`And ${rest} more ${rest === 1 ? 'fault' : 'faults'}.`];
    return explained('cannot read its config', [...lines.slice(0, count), ...more].join('\n'));
  };
  let count = lines.length;
  while (count > 0 && listing(count).length > HOOK_LIMIT) {
    count -= 1;
  }
  return listing(count);
};

const explanation = (failure: FatalError): string => {
  if (!(failure instanceof ConfigError)) {
    return explained('cannot use it', failure.message);
  }
  return failure.faults.length > 0
    ? explainedFaults(failure)
    : explained('cannot read its config', failure.message);
};

/**
 * Whether the board directory is known to hold neither a config nor a database, which is no board,
 * whatever made it. One that cannot be listed, or a config that cannot be read, can be a board.
 */
const isEmptyBoard = async ({ configured, database, directory }: FoundBoard): Promise<boolean> => {
  if (configured || (await isFile(database))) {
    return false;
  }
  try {
    const entries = await readdir(directory);
    return !entries.includes(CONFIG_FILE);
  } catch {
    return false;
  }
};

/**
 * The guide of the board that was found, or `undefined` when there is none. It uses a database that
 * was left behind where it is, and never asks, warns, or relocates.
 */
const foundGuide = async (host: BoardHost, board: FoundBoard): Promise<string | undefined> => {
  if (board.hiddenBoard === undefined && (!board.exists || (await isEmptyBoard(board)))) {
    return undefined;
  }
  await refuseSplitBoard(host, board, { creating: false });
  const config = await readConfig(board);
  const database = await openStore(board);
  try {
    const direction = read(database, () => readProjectDirection(database));
    return hookGuide(config, direction).text;
  } finally {
    database.close();
  }
};

/** What the hook prints: the guide, why there is none, or nothing where there is no board. */
const hookText = async (host: BoardHost): Promise<string | undefined> => {
  let board: FoundBoard;
  try {
    board = await resolveBoard(host);
  } catch {
    // lif cannot tell that a board is there, and the hook runs in every project.
    return undefined;
  }
  try {
    return await foundGuide(host, board);
  } catch (error) {
    if (error instanceof FatalError) {
      return explanation(error);
    }
    throw error;
  }
};

export const guide = new Command('guide', {
  description: "Print the project's rules and direction for a coding agent.",
})
  .option('hook', {
    description: 'Print for a session-start hook: a limited length, and nothing without a board.',
    type: 'boolean',
  })
  .action(async (context) => {
    const { host, options, out, style } = context;
    if (options.hook) {
      const text = await hookText(host);
      if (text !== undefined) {
        await out.print(style.escape(text));
      }
      return;
    }
    const { config, database } = await openBoard(context);
    try {
      const direction = read(database, () => readProjectDirection(database));
      await out.print(style.escape(guideText(config, direction)));
    } finally {
      database.close();
    }
  });
