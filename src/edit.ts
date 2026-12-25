import { Command } from '@loomcli/core';

import { bodyFrom } from './body';
import { foundGroup } from './group-rule';
import { listGroups } from './groups';
import { parseGroupId, parseId } from './id';
import { openBoard, write } from './store';
import { found, taskRecord, validTitle } from './task';
import type { Task } from './task';
import { editTask } from './tasks';

export const edit = new Command('edit', {
  description: "Change a task's title, body, or group.",
})
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .option('title', { description: 'The new title.', type: 'string', validate: validTitle })
  .option('body', { description: 'The new body. "-" reads it from stdin.', type: 'string' })
  .option('group', { description: 'The group to put the task in, such as g3.', type: 'string' })
  .option('no-group', { description: 'Take the task out of its group.', type: 'boolean' })
  .oneRequired('title', 'body', 'group', 'no-group')
  .exclusive('group', 'no-group')
  .result<Task>({ views: { record: taskRecord } })
  .action(async (context) => {
    const { args, host, options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      const body = options.body === undefined ? undefined : await bodyFrom(options.body, host);
      const named =
        options.group === undefined ? undefined : parseGroupId(config.prefix, options.group);
      const group = options['no-group'] ? null : named;
      // One transaction, so that the group is still there when the task goes in it.
      const task = write(database, () => {
        if (named !== undefined) {
          foundGroup(config, listGroups(database), named);
        }
        return editTask(database, number, { body, group, title: options.title });
      });
      await out.results(found(config, number, task));
    } finally {
      database.close();
    }
  });
