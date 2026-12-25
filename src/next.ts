/** `lif next`: what is ready, in the order of the board. All of it is computed when read. */
import type { Database } from 'bun:sqlite';

import { Command } from '@loomcli/core';
import type { View, ViewContext } from '@loomcli/core';

import type { Config } from './config';
import { readDependencies, unmetIn, waitsOnText } from './dependencies';
import type { Dependency } from './dependencies';
import { readProjectDirection } from './directions';
import { firstLineOf, padding, widest } from './layout';
import { openBoard } from './store';
import { describeTask, printedLine } from './task';
import type { Task } from './task';
import { listTasks } from './tasks';

/** A task that could be started but for what it waits on. */
type Waiting = Task & { readonly waitsOn: readonly Dependency[] };

export type Next = {
  /** The whole text of the project's direction, or `null` when it has none. */
  readonly direction: string | null;
  /** The tasks of kind `open` whose dependencies are all done, in order. */
  readonly ready: readonly Task[];
  /** The other tasks of kind `open`, each with its unmet dependencies, in order. */
  readonly waiting: readonly Waiting[];
  /** The tasks whose state the config no longer defines, in order. They are never ready. */
  readonly needsMove: readonly Task[];
};

/** The answer, read in one transaction so that all of it is from the same moment. */
const readNext = (database: Database, config: Config): Next => {
  const { dependencies, direction, stored } = database.transaction(() => ({
    dependencies: readDependencies(database, config),
    direction: readProjectDirection(database),
    stored: listTasks(database),
  }))();
  const tasks = stored.map((task) => describeTask(config, task));
  const open = tasks
    .filter(({ kind }) => kind === 'open')
    .map((task) => ({ task, waitsOn: unmetIn(dependencies.get(task.number)) }));
  return {
    direction,
    needsMove: tasks.filter(({ kind }) => kind === null),
    ready: open.filter(({ waitsOn }) => waitsOn.length === 0).map(({ task }) => task),
    waiting: open
      .filter(({ waitsOn }) => waitsOn.length > 0)
      .map(({ task, waitsOn }) => Object.assign(task, { waitsOn })),
  };
};

/** One task's line: its ID, its title, and what its section says about it, which may be nothing. */
type Row = { readonly id: string; readonly title: string; readonly detail: string };

type Section = { readonly heading: string; readonly rows: readonly Row[] };

const sectionsOf = ({ needsMove, ready, waiting }: Next): Section[] => [
  {
    heading: 'Ready',
    rows: ready.map(({ group, id, title }) => ({ detail: group?.name ?? '', id, title })),
  },
  {
    heading: 'Waiting',
    rows: waiting.map(({ id, title, waitsOn }) => ({
      detail: waitsOnText(waitsOn.map((one) => one.id)),
      id,
      title,
    })),
  },
  {
    heading: 'Needs a move to a valid state',
    rows: needsMove.map(({ id, state, title }) => ({
      detail: `${state} is not in the config`,
      id,
      title,
    })),
  },
];

/** The sections that hold a task, with the columns padded to one width across all of them. */
const sectionLines = (sections: readonly Section[], context: ViewContext): string[] => {
  const rows = sections.flatMap((section) => section.rows);
  const idWidth = widest(rows.map(({ id }) => id));
  const titleWidth = widest(rows.map(({ title }) => title));
  const rowLine = ({ detail, id, title }: Row): string => {
    const head = `  ${id}${padding(id, idWidth)}  ${printedLine(title, context)}`;
    return detail === ''
      ? head
      : `${head}${padding(title, titleWidth)}  ${printedLine(detail, context)}`;
  };
  const lines: string[] = [];
  for (const section of sections) {
    if (section.rows.length > 0) {
      lines.push(section.heading, ...section.rows.map((row) => rowLine(row)));
    }
  }
  return lines;
};

const nextView: View<Next> = {
  render: (answer, context) => {
    const first = answer.direction === null ? undefined : firstLineOf(answer.direction);
    const head = first === undefined ? [] : [`> ${printedLine(first.trimEnd(), context)}`, ''];
    const listed = sectionLines(sectionsOf(answer), context);
    const body = listed.length === 0 ? ['No task is ready.'] : listed;
    return [...head, ...body].map((line) => `${line}\n`).join('');
  },
};

export const next = new Command('next', { description: 'List what is ready to start, in order.' })
  .result<Next>({ views: { text: nextView } })
  .action(async (context) => {
    const { out } = context;
    const { config, database } = await openBoard(context);
    try {
      await out.results(readNext(database, config));
    } finally {
      database.close();
    }
  });
