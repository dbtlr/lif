import type { Database } from 'bun:sqlite';

import { Command, FatalError } from '@loomcli/core';

import type { Config } from './config';
import { parseId } from './id';
import { openBoard, write } from './store';
import { found } from './task';
import type { Task } from './task';
import { placeTask, readTask } from './tasks';
import type { Place } from './tasks';

export class BesideItselfError extends FatalError {
  static override readonly code: string = 'beside-itself';
  override name = 'BesideItselfError';
}

/** The place the options name. The command's option rules leave exactly one of them filled. */
const placeFrom = (
  { prefix }: Config,
  {
    after,
    before,
    top,
  }: { after: string | undefined; before: string | undefined; top: boolean | undefined },
): Place => {
  if (before !== undefined) {
    return { at: 'before', task: parseId(prefix, before) };
  }
  if (after !== undefined) {
    return { at: 'after', task: parseId(prefix, after) };
  }
  return { at: top ? 'top' : 'bottom' };
};

/** What a run did, for the line it prints. A symbol keeps it out of the JSON, which is the task. */
const PLACED: unique symbol = Symbol('placed');

type Ordered = Task & { readonly [PLACED]: string };

/** Checks that both tasks are on the board and are two, then places the first one. */
const orderTask = (database: Database, config: Config, number: number, place: Place): Ordered =>
  write(database, () => {
    const read = (wanted: number) => found(config, wanted, readTask(database, wanted));
    const task = read(number);
    let placed = `at the ${place.at}`;
    if ('task' in place) {
      const other = read(place.task);
      if (other.number === task.number) {
        throw new BesideItselfError(
          `${task.id} cannot go beside itself, so nothing was written. Name another task.`,
        );
      }
      placed = `${place.at} ${other.id}`;
    }
    placeTask(database, number, place);
    return { ...read(number), [PLACED]: placed };
  });

export const order = new Command('order', {
  description: 'Put a task at another place in the order of the board.',
})
  .argument('id', { description: 'The task ID, or its number.', required: true })
  .option('top', { description: 'Put it before every other task.', type: 'boolean' })
  .option('bottom', { description: 'Put it after every other task.', type: 'boolean' })
  .option('before', { description: 'Put it just before this task.', type: 'string' })
  .option('after', { description: 'Put it just after this task.', type: 'string' })
  .oneRequired('top', 'bottom', 'before', 'after')
  .exclusive('top', 'bottom', 'before', 'after')
  .result<Ordered>({
    views: { text: { render: ({ id, [PLACED]: placed }) => `Put ${id} ${placed}\n` } },
  })
  .action(async (context) => {
    const { args, options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseId(config.prefix, args.id);
      const place = placeFrom(config, options);
      await out.results(orderTask(database, config, number, place));
    } finally {
      database.close();
    }
  });
