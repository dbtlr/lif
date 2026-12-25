import type { Database } from 'bun:sqlite';

import { Command } from '@loomcli/core';

import type { Config } from './config';
import { addGroup, editGroup, removeGroup } from './group-changes';
import { foundGroup } from './group-rule';
import { groupContentsRecord, groupRecord } from './group-view';
import { listGroups } from './groups';
import { formatGroupId, formatId, parseGroupId } from './id';
import { readOutline } from './outline';
import type { Group } from './outline';
import { openBoard } from './store';
import { printedLine, validGroupName } from './task';
import type { GroupRef } from './task';

/** The group numbered `number` as the commands answer it. */
const answeredGroup = (database: Database, config: Config, number: number): Group => {
  const group = readOutline(database, config).byNumber.get(number);
  if (group === undefined) {
    // Fails with the message for a group that is not there.
    foundGroup(config, listGroups(database), number);
    throw new Error('The group cannot be read.');
  }
  return group;
};

const add = new Command('add', { description: 'Create a group.' })
  .argument('name', {
    description: 'One line that names the group.',
    required: true,
    validate: validGroupName,
  })
  .option('level', {
    description: 'The level of the group, as the config names it.',
    required: true,
    type: 'string',
  })
  .option('in', {
    description: 'The parent group, of the level above. The outermost level takes none.',
    type: 'string',
  })
  .result<Group>({
    views: { text: { render: ({ id }) => `Created ${id}\n` } },
  })
  .action(async (context) => {
    const { args, options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const parent = options.in === undefined ? null : parseGroupId(config.prefix, options.in);
      const number = addGroup(database, config, { level: options.level, name: args.name, parent });
      await out.results(answeredGroup(database, config, number));
    } finally {
      database.close();
    }
  });

const show = new Command('show', { description: 'Show one group and what it holds.' })
  .argument('group', { description: 'The group ID, such as g3.', required: true })
  .result<Group>({ views: { record: groupContentsRecord } })
  .action(async (context) => {
    const { args, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseGroupId(config.prefix, args.group);
      await out.results(answeredGroup(database, config, number));
    } finally {
      database.close();
    }
  });

const edit = new Command('edit', { description: "Change a group's name, parent, or level." })
  .argument('group', { description: 'The group ID, such as g3.', required: true })
  .option('name', { description: 'The new name.', type: 'string', validate: validGroupName })
  .option('in', { description: 'The new parent group.', type: 'string' })
  .option('level', { description: 'The new level.', type: 'string' })
  .oneRequired('name', 'in', 'level')
  .result<Group>({ views: { record: groupRecord } })
  .action(async (context) => {
    const { args, options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseGroupId(config.prefix, args.group);
      const parent = options.in === undefined ? undefined : parseGroupId(config.prefix, options.in);
      editGroup(database, config, number, { level: options.level, name: options.name, parent });
      await out.results(answeredGroup(database, config, number));
    } finally {
      database.close();
    }
  });

/** What `lif group remove` answers: the group that is gone, and where each of its tasks is now. */
type Removed = {
  readonly removed: GroupRef;
  readonly tasks: readonly { readonly id: string; readonly group: GroupRef | null }[];
};

const remove = new Command('remove', { description: 'Remove a group that holds nothing.' })
  .argument('group', { description: 'The group ID, such as g3.', required: true })
  .option('force', {
    description: 'Remove a group that holds tasks, and put them in its parent group, or in none.',
    type: 'boolean',
  })
  .result<Removed>({
    views: {
      text: {
        render: ({ removed, tasks }, context) => {
          const lines = tasks.map(({ group, id }) => {
            const where =
              group === null ? 'no group' : `${group.id}  ${printedLine(group.name, context)}`;
            return `  ${id} is now in ${where}\n`;
          });
          return `Removed ${removed.id}\n${lines.join('')}`;
        },
      },
    },
  })
  .action(async (context) => {
    const { args, options, out } = context;
    const { config, database } = await openBoard(context);
    try {
      const number = parseGroupId(config.prefix, args.group);
      const { group, parent, tasks } = removeGroup(database, config, number, options.force);
      const ref = (of: { number: number; name: string }): GroupRef => ({
        id: formatGroupId(config.prefix, of.number),
        name: of.name,
      });
      const now = parent === null ? null : ref(parent);
      await out.results({
        removed: ref(group),
        tasks: tasks.map((task) => ({ group: now, id: formatId(config.prefix, task) })),
      });
    } finally {
      database.close();
    }
  });

export const group = new Command('group', { description: 'Add and change groups of tasks.' })
  .command(add)
  .command(show)
  .command(edit)
  .command(remove);
