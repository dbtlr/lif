import { Command, escapeControlCharacters } from '@loomcli/core';

import { parseId } from './id';
import { moveTask } from './moves';
import { noteFrom } from './note';
import { openBoard } from './store';
import type { Task } from './task';

/** The task after a move, and the state it left. */
type Moved = Task & { readonly from: string };

export const move = new Command('move', { description: 'Move a task to another state.' })
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .argument('state', { description: 'The state to move the task to.', required: true })
  .option('note', {
    description: 'A note to record with the move. "-" reads it from stdin.',
    type: 'string',
  })
  .result<Moved>({
    views: {
      text: {
        render: ({ from, id, state }, { style }) => {
          const text = (name: string) => style.escape(escapeControlCharacters(name));
          return `Moved ${id} from ${text(from)} to ${text(state)}\n`;
        },
      },
    },
  })
  .action(async (context) => {
    const { args, host, options, out } = context;
    // Before the config is read: a note on stdin can take a long time to end, and the move is
    // checked against the config as it is then.
    const note = options.note === undefined ? undefined : await noteFrom(options.note, host);
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      const { from, task } = moveTask(database, config, number, args.state, note);
      await out.results({ ...task, from });
    } finally {
      database.close();
    }
  });
