import { Command } from '@loomcli/core';

import { parseId } from './id';
import { openBoard, write } from './store';
import { validTag } from './tag-rule';
import { found, taskRecord } from './task';
import type { Task } from './task';
import { addTags } from './task-tags';
import { readTask } from './tasks';

export const tag = new Command('tag', { description: 'Add tags to a task.' })
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .argument('tag', {
    description: 'A tag to add. Any tag is accepted.',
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
        if (readTask(database, number) !== undefined) {
          addTags(database, number, args.tag);
        }
        return readTask(database, number);
      });
      await out.results(found(config, number, task));
    } finally {
      database.close();
    }
  });
