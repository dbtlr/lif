import { Command } from '@loomcli/core';

import { bodyFrom } from './body';
import { openBoard } from './store';
import { validTag } from './tag-rule';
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
  .option('tag', {
    description: 'A tag for the task. Any tag is accepted.',
    multiple: true,
    type: 'string',
    validate: validTag,
  })
  .result<Task>({
    views: { text: { render: ({ id }) => `Created ${id}\n` } },
  })
  .action(async (context) => {
    const { args, host, options, out } = context;
    // Before the config is read: a body on stdin can take a long time to end, and the task
    // starts in the initial state of the config as it is then.
    const body = await bodyFrom(options.body ?? '', host);
    const { config, database } = await openBoard(context);
    try {
      const task = createTask(database, {
        body,
        state: config.initial,
        tags: options.tag,
        title: args.title,
      });
      await out.results(describeTask(config, task));
    } finally {
      database.close();
    }
  });
