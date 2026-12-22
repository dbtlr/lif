import { Command } from '@loomcli/core';

import { bodyFrom } from './body';
import { openBoard } from './store';
import { describeTask, validTitle } from './task';
import type { Task } from './task';
import { createTask } from './tasks';

export const add = new Command('add', { description: 'Create a task.' })
  .argument('title', {
    description: 'One line that names the work.',
    required: true,
    validate: validTitle,
  })
  .option('body', {
    description: 'The text of the task. "-" reads it from stdin.',
    type: 'string',
  })
  .result<Task>({
    views: { text: { render: ({ id }) => `Created ${id}\n` } },
  })
  .action(async (context) => {
    const { args, host, options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const body = await bodyFrom(options.body ?? '', host);
      const task = createTask(database, { body, state: config.initial, title: args.title });
      await out.results(describeTask(config, task));
    } finally {
      database.close();
    }
  });
