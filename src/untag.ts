import { Command } from '@loomcli/core';

import { parseId } from './id';
import { openBoard, write } from './store';
import { validTag } from './tag-rule';
import { found, taskRecord } from './task';
import type { Task } from './task';
import { removeTags } from './task-tags';
import { readTask } from './tasks';

export const untag = new Command('untag', { description: 'Remove tags from a task.' })
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .argument('tag', {
    description: 'A tag to remove.',
    required: true,
    validate: validTag,
    variadic: true,
  })
  .result<Task>({ views: { record: taskRecord } })
  .action(async (context) => {
    const { args, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      const task = write(database, () => {
        removeTags(database, number, args.tag);
        return readTask(database, number);
      });
      await out.results(found(config, number, task));
    } finally {
      database.close();
    }
  });
