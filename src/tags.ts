import { Command } from '@loomcli/core';
import { table } from '@loomcli/plugins/table';

import { openBoard, read } from './store';
import { printedLine } from './task';
import { countTags } from './task-tags';

/** One tag as `lif tags` answers it. */
type TagCount = {
  readonly name: string;
  readonly count: number;
  readonly known: boolean;
  /** `null` when the config does not define the tag. */
  readonly means: string | null;
};

export const tags = new Command('tags', {
  description: 'List the known tags and the tags in use, with the number of tasks that carry each.',
})
  .rows<TagCount>({
    views: {
      table: table({
        columns: [
          { format: (name, _, context) => printedLine(name, context), header: 'TAG', key: 'name' },
          { header: 'TASKS', key: 'count' },
          {
            format: (means, _, context) =>
              means === null ? '(not in the config)' : printedLine(means, context),
            header: 'MEANS',
            key: 'means',
          },
        ],
      }),
    },
  })
  .action(async (context) => {
    const { out } = context;
    const { config, database } = await openBoard(context);
    try {
      const rows = read(database, () => countTags(database, [...config.tags.keys()])).map(
        ({ count, name }) => {
          const known = config.tags.get(name);
          return { count, known: known !== undefined, means: known?.means ?? null, name };
        },
      );
      await out.results(rows);
    } finally {
      database.close();
    }
  });
