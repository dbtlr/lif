import { Command, FatalError } from '@loomcli/core';
import type { Host } from '@loomcli/core';

import { bodyFrom } from './body';
import { parseId } from './id';
import { addNote } from './moves';
import { openBoard } from './store';
import { found } from './task';
import type { Task } from './task';

/** The note that `value` names: the value itself, or all of stdin for `-`. */
export const noteFrom = async (
  value: string,
  host: Pick<Host, 'stdin' | 'terminal'>,
): Promise<string> => {
  if (value === '-' && host.terminal.stdin.isTTY) {
    throw new FatalError(
      '`-` reads the note from stdin, and stdin is a terminal. Pipe the note in, or give its text in place of `-`.',
    );
  }
  return await bodyFrom(value, host);
};

export const note = new Command('note', { description: "Add a note to a task's log." })
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .argument('text', { description: 'The note. "-" reads it from stdin.', required: true })
  .result<Task>({
    views: { text: { render: ({ id }) => `Added a note to ${id}\n` } },
  })
  .action(async (context) => {
    const { args, host, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      const text = await noteFrom(args.text, host);
      await out.results(found(config, number, addNote(database, number, text)));
    } finally {
      database.close();
    }
  });
