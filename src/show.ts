import { Command } from '@loomcli/core';

import { parseId } from './id';
import { openBoard } from './store';
import { found, taskRecord } from './task';
import type { Task } from './task';
import { readTask } from './tasks';

export const show = new Command('show', { description: 'Show one task.' })
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .result<Task>({ views: { record: taskRecord } })
  .action(async (context) => {
    const { args, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      await out.results(found(config, number, readTask(database, number)));
    } finally {
      database.close();
    }
  });
