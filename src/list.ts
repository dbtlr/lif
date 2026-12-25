import { Command, escapeControlCharacters, FatalError } from '@loomcli/core';
import type { StandardSchemaV1 } from '@loomcli/core';
import { table } from '@loomcli/plugins/table';

import { KINDS } from './config';
import type { Config, Kind } from './config';
import { openBoard, read } from './store';
import { validTag } from './tag-rule';
import { describeTask, printedLine, stateText, tagsText } from './task';
import type { Task } from './task';
import { listTasks } from './tasks';
import type { StateFilter } from './tasks';

export class UnknownStateError extends FatalError {
  static override readonly code: string = 'unknown-state';
  override name = 'UnknownStateError';
}

const validKind: StandardSchemaV1<string, Kind> = {
  '~standard': {
    validate: (value) => {
      const kind = KINDS.find((known) => known === value);
      return kind === undefined
        ? { issues: [{ message: `Expected one of: ${KINDS.join(', ')}.` }] }
        : { value: kind };
    },
    vendor: 'lif',
    version: 1,
  },
};

const statesOfKinds = (config: Config, kinds: readonly Kind[]): string[] =>
  [...config.states.values()].filter(({ kind }) => kinds.includes(kind)).map(({ name }) => name);

/** Refuses the first of `names` that the config does not define, naming the states it does. */
export const requireDefined = (config: Config, names: readonly string[]): void => {
  const unknown = names.find((name) => !config.states.has(name));
  if (unknown !== undefined) {
    throw new UnknownStateError(
      `No state is named "${escapeControlCharacters(unknown)}". Use one of: ${[...config.states.keys()].join(', ')}.`,
    );
  }
};

/**
 * Which tasks to list. With nothing named, the finished kinds are left out, so a task whose state
 * the config no longer defines stays in the list.
 */
const filterFor = (
  config: Config,
  { all, kind, state }: { all: boolean; kind: readonly Kind[]; state: readonly string[] },
): StateFilter | undefined => {
  requireDefined(config, state);
  if (all) {
    return undefined;
  }
  return state.length === 0 && kind.length === 0
    ? { among: false, states: statesOfKinds(config, ['done', 'dropped']) }
    : { among: true, states: [...state, ...statesOfKinds(config, kind)] };
};

export const list = new Command('list', {
  description: 'List tasks in order. Done and dropped tasks are left out unless asked for.',
})
  .option('all', { description: 'List every task.', type: 'boolean' })
  .option('state', { description: 'List the tasks in this state.', multiple: true, type: 'string' })
  .option('kind', {
    description: `List the tasks whose state has this kind: ${KINDS.join(', ')}.`,
    multiple: true,
    type: 'string',
    validate: validKind,
  })
  .option('tag', {
    description: 'List the tasks that carry this tag, and every other one named.',
    multiple: true,
    type: 'string',
    validate: validTag,
  })
  .exclusive('all', 'state')
  .exclusive('all', 'kind')
  .rows<Task>({
    views: {
      table: table({
        columns: [
          { header: 'ID', key: 'id' },
          {
            format: (_, task, context) => stateText(task, context),
            header: 'STATE',
            key: 'state',
          },
          {
            format: (title, _, context) => printedLine(title, context),
            header: 'TITLE',
            key: 'title',
          },
          { format: (tags, _, context) => tagsText(tags, context), header: 'TAGS', key: 'tags' },
        ],
      }),
    },
  })
  .action(async (context) => {
    const { options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const filter = filterFor(config, options);
      const tasks = read(database, () => listTasks(database, filter, options.tag));
      await out.results(tasks.map((task) => describeTask(config, task)));
    } finally {
      database.close();
    }
  });
