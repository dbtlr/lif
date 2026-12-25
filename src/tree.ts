import { Command } from '@loomcli/core';

import { outlineView } from './group-view';
import { readOutline, unfinished } from './outline';
import type { Outline } from './outline';
import { openBoard } from './store';

export const tree = new Command('tree', {
  description: 'Show the groups and their tasks. Finished ones are left out unless asked for.',
})
  .option('all', { description: 'Show finished groups and tasks too.', type: 'boolean' })
  .result<Pick<Outline, 'groups' | 'tasks'>>({ views: { outline: outlineView } })
  .action(async (context) => {
    const { options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const outline = readOutline(database, config);
      const { groups, tasks } = options.all ? outline : unfinished(outline);
      await out.results({ groups, tasks });
    } finally {
      database.close();
    }
  });
