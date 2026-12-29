/**
 * `lif doctor`: what disagrees with the config, what is wrong with the installation, and how to fix
 * each thing. It changes nothing.
 */
import type { Database } from 'bun:sqlite';

import { Command, FatalError } from '@loomcli/core';
import type { View, ViewContext } from '@loomcli/core';

import { configFile, requireBoard, resolveBoard } from './board';
import type { BoardHost, FoundBoard } from './board';
import { groupFaults, taskFaults } from './board-faults';
import { ConfigError, readConfig } from './config';
import type { Config } from './config';
import { readDependencies } from './dependencies';
import { readProjectDirection } from './directions';
import { codeOf, isTaken } from './files';
import { shown } from './findings';
import type { Finding } from './findings';
import { listGroups } from './groups';
import { buildOutline } from './outline';
import { HiddenRecordsError, LogWithoutDatabaseError, TwoDatabasesError } from './refusals';
import {
  gitFaults,
  hookAdvice,
  leftBehindAdvice,
  leftoverAdvice,
  sizeAdvice,
} from './setup-faults';
import { DatabaseError, inspectDatabase } from './store';
import { describeTask } from './task';
import { listTasks } from './tasks';

/** A run of `lif doctor` that found a problem. */
export class ProblemsError extends FatalError {
  static override readonly code: string = 'problems-found';
  override name = 'ProblemsError';
}

export type Report = {
  readonly problems: readonly Finding[];
  readonly advice: readonly Finding[];
};

/** The finding for a config that cannot be read at all. */
const unreadable = async ({ cause, file }: ConfigError): Promise<Finding> => {
  const code = 'config-unreadable';
  const path = shown(file);
  const system = codeOf(cause);
  if (system !== 'ENOENT') {
    return {
      code,
      fix: 'Make it a file you can read.',
      message: `lif cannot read the config at ${path} (${system}).`,
    };
  }
  // `lif init` leaves what is there, so it cannot replace such a link.
  return (await isTaken(file))
    ? {
        code,
        fix: 'Point it at a config, or remove it and run `lif init`.',
        message: `The config at ${path} is a link that leads nowhere.`,
      }
    : { code, fix: 'Run `lif init` to create it.', message: `There is no config at ${path}.` };
};

/**
 * The board, also when it has two databases, or a log without its database. Either stops every other
 * command, and is a finding here.
 */
const checkedBoard = async (
  host: BoardHost,
): Promise<{ readonly board: FoundBoard; readonly problems: readonly Finding[] }> => {
  try {
    return { board: await requireBoard(host), problems: [] };
  } catch (error) {
    if (error instanceof DatabaseError) {
      // `checkedDatabase` finds the same.
      return { board: await resolveBoard(host), problems: [] };
    }
    if (!(error instanceof HiddenRecordsError)) {
      throw error;
    }
    const { board, problem, remedy } = error;
    const { code } =
      error instanceof TwoDatabasesError ? TwoDatabasesError : LogWithoutDatabaseError;
    return { board, problems: [{ code, fix: remedy, message: problem }] };
  }
};

const checkedConfig = async (
  board: FoundBoard,
): Promise<{ readonly config?: Config; readonly problems: readonly Finding[] }> => {
  try {
    return { config: await readConfig(board), problems: [] };
  } catch (error) {
    if (!(error instanceof ConfigError)) {
      throw error;
    }
    const path = shown(error.file);
    const problems = error.faults.map(({ line, message }) => ({
      code: 'config-fault',
      fix: message,
      message: `The config at ${path} has a fault on line ${line}.`,
    }));
    return { problems: problems.length > 0 ? problems : [await unreadable(error)] };
  }
};

/** What inside the database disagrees with the config, and the project's direction. */
const contentsOf = (database: Database, board: FoundBoard, config: Config | undefined) => {
  const stored = listTasks(database);
  const groups = listGroups(database);
  const direction = readProjectDirection(database);
  if (config === undefined) {
    return { direction, problems: [] };
  }
  const dependencies = readDependencies(database, config);
  const tasks = stored.map((task) => describeTask(config, task));
  // A group's fit does not depend on the tasks in it.
  const { byNumber } = buildOutline(config, groups, []);
  return {
    direction,
    problems: [
      ...taskFaults(config, tasks, dependencies),
      ...groupFaults({ byNumber, config, file: configFile(board), stored: groups }),
    ],
  };
};

const checkedDatabase = async (board: FoundBoard, config: Config | undefined) => {
  // The advice can be to move this database back, so it stays closed: opening it leaves files there.
  if (board.logPassedOver !== undefined) {
    return { direction: null, problems: [] };
  }
  try {
    const contents = await inspectDatabase(board, (database) =>
      contentsOf(database, board, config),
    );
    return contents ?? { direction: null, problems: [] };
  } catch (error) {
    if (!(error instanceof DatabaseError)) {
      throw error;
    }
    const unusable = { code: 'database-unusable', fix: error.remedy, message: error.problem };
    return { direction: null, problems: [unusable] };
  }
};

const listText = (heading: string, findings: readonly Finding[], { style }: ViewContext) =>
  findings.length === 0
    ? ''
    : `${heading}\n${findings.map(({ fix, message }) => `  ${style.escape(message)} ${style.escape(fix)}\n`).join('')}`;

const reportView: View<Report> = {
  render: ({ advice, problems }, context) =>
    problems.length === 0 && advice.length === 0
      ? 'Nothing to fix.\n'
      : `${listText('Problems', problems, context)}${listText('Advice', advice, context)}`,
};

export const doctor = new Command('doctor', {
  description: 'Report what is wrong with the board and its setup, and how to fix it.',
})
  .result<Report>({ views: { text: reportView } })
  .action(async (context) => {
    const { host, out } = context;
    const { board, problems: boardProblems } = await checkedBoard(host);
    const { config, problems: configProblems } = await checkedConfig(board);
    const { direction, problems: databaseProblems } = await checkedDatabase(board, config);
    const { approval, states } = await hookAdvice(context);
    const report = {
      advice: [
        ...states,
        ...(await leftBehindAdvice(board)),
        ...(config === undefined ? [] : sizeAdvice(board, config, direction)),
        ...approval,
        ...(await leftoverAdvice(board)),
      ],
      problems: [
        ...boardProblems,
        // `lif init`, the advice on a missing config, stops while a log is alone.
        ...(board.logAlone
          ? [...databaseProblems, ...configProblems]
          : [...configProblems, ...databaseProblems]),
        ...(board.exists ? await gitFaults(host, board) : []),
      ],
    };
    await out.results(report);
    const count = report.problems.length;
    if (count > 0) {
      throw new ProblemsError(`lif doctor found ${count} ${count === 1 ? 'problem' : 'problems'}.`);
    }
  });
