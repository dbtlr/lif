import { Command } from '@loomcli/core';

import { removeDependency } from './dependencies';
import type { DependentTask } from './dependencies';
import { formatId, parseId } from './id';
import { openBoard } from './store';

/** What a run names, for the line it prints. A symbol keeps it out of the JSON, which is the task. */
const ON: unique symbol = Symbol('on');

type Depending = DependentTask & { readonly [ON]: string };

export const undepend = new Command('undepend', {
  description: 'Stop a task waiting on another one.',
})
  .argument('id', { description: 'The task that waits: its ID, or its number.', required: true })
  .argument('on', { description: 'The task it waits on: its ID, or its number.', required: true })
  .result<Depending>({
    views: { text: { render: ({ id, [ON]: on }) => `${id} does not depend on ${on}\n` } },
  })
  .action(async (context) => {
    const { args, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      const on = parseId(config.prefix, args.on);
      const task = removeDependency(database, config, number, on);
      await out.results({ ...task, [ON]: formatId(config.prefix, on) });
    } finally {
      database.close();
    }
  });
