import { Command } from '@loomcli/core';

import { readDependencies } from './dependencies';
import { parseId } from './id';
import { readLog } from './moves';
import { openBoard } from './store';
import { found, loggedTaskRecord } from './task';
import type { LoggedTask } from './task';
import { readTask } from './tasks';

export const show = new Command('show', { description: 'Show one task and its log.' })
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .result<LoggedTask>({ views: { record: loggedTaskRecord } })
  .action(async (context) => {
    const { args, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      // One read transaction, so that everything shown is from the same moment.
      const { dependencies, log, stored } = database.transaction(() => ({
        dependencies: readDependencies(database, config, number).get(number) ?? [],
        log: readLog(database, number),
        stored: readTask(database, number),
      }))();
      await out.results({ ...found(config, number, stored), dependencies, log });
    } finally {
      database.close();
    }
  });
