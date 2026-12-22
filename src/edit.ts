import { Command } from '@loomcli/core';

import { bodyFrom } from './body';
import { parseId } from './id';
import { openBoard } from './store';
import { found, taskRecord, validTitle } from './task';
import type { Task } from './task';
import { editTask } from './tasks';

export const edit = new Command('edit', { description: "Change a task's title or body." })
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .option('title', { description: 'The new title.', type: 'string', validate: validTitle })
  .option('body', { description: 'The new body. "-" reads it from stdin.', type: 'string' })
  .oneRequired('title', 'body')
  .result<Task>({ views: { record: taskRecord } })
  .action(async (context) => {
    const { args, host, options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      const body = options.body === undefined ? undefined : await bodyFrom(options.body, host);
      const task = editTask(database, number, { body, title: options.title });
      await out.results(found(config, number, task));
    } finally {
      database.close();
    }
  });
