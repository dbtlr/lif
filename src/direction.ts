import type { Database } from 'bun:sqlite';

import { Command, FatalError } from '@loomcli/core';
import type { Host } from '@loomcli/core';

import { bodyFrom } from './body';
import type { Config } from './config';
import { readProjectDirection, writeGroupDirection, writeProjectDirection } from './directions';
import { foundGroup } from './group-rule';
import { listGroups } from './groups';
import { formatGroupId, groupNumberIn, isWrittenAsId, parseGroupId } from './id';
import { openBoard, read, write } from './store';
import { printedText } from './task';

export class EmptyDirectionError extends FatalError {
  static override readonly code: string = 'empty-direction';
  override name = 'EmptyDirectionError';
}

export class ClearWithTextError extends FatalError {
  static override readonly code: string = 'clear-with-text';
  override name = 'ClearWithTextError';
}

export class TaskDirectionError extends FatalError {
  static override readonly code: string = 'direction-of-task';
  override name = 'TaskDirectionError';
}

/** The text that stdin holds, for a `-` in place of the text. */
const textFromStdin = async (host: Pick<Host, 'stdin' | 'terminal'>): Promise<string> => {
  if (host.terminal.stdin.isTTY) {
    throw new FatalError(
      '`-` reads the direction from stdin, and stdin is a terminal. Pipe the text in, or give it in place of `-`.',
    );
  }
  return await bodyFrom('-', host);
};

/** Whose direction a run names, where a `null` group is the project, and the new text if one is. */
type Request = { readonly group: number | null; readonly text: string | undefined };

/** A group ID with a prefix, of this board or another. */
const PREFIXED_GROUP_ID = /^[a-z][a-z0-9]{0,9}-g[0-9]+$/;

/** One argument written as a group ID names the group. Any other single one is the project's text. */
const requestFrom = (
  { prefix }: Config,
  first: string | undefined,
  second: string | undefined,
): Request => {
  if (first === undefined) {
    return { group: null, text: undefined };
  }
  // A group ID with another prefix is refused: before a config edit, it may have named a group here.
  if (second !== undefined || PREFIXED_GROUP_ID.test(first)) {
    return { group: parseGroupId(prefix, first), text: second };
  }
  const group = groupNumberIn(prefix, first);
  return group === undefined ? { group: null, text: first } : { group, text: undefined };
};

/** What the run did. A symbol keeps it out of the JSON, which holds only the group and the text. */
const OUTCOME: unique symbol = Symbol('outcome');

type Answer = {
  readonly group: string | null;
  readonly direction: string | null;
  readonly [OUTCOME]: 'read' | 'set' | 'cleared' | 'nothing-to-clear';
};

/** The direction of the project or of a group, which must be on the board. */
const directionOf = (database: Database, config: Config, group: number | null): string | null =>
  group === null
    ? readProjectDirection(database)
    : foundGroup(config, listGroups(database), group).direction;

/** Sets, with a text, or clears, with `null`, and answers what became of it. */
const changeDirection = (
  database: Database,
  config: Config,
  group: number | null,
  text: string | null,
): Answer[typeof OUTCOME] =>
  write(database, () => {
    const before = directionOf(database, config, group);
    if (text === null && before === null) {
      return 'nothing-to-clear';
    }
    if (group === null) {
      writeProjectDirection(database, text);
    } else {
      writeGroupDirection(database, group, text);
    }
    return text === null ? 'cleared' : 'set';
  });

/** Refuses a text with nothing to read in it, naming the command that removes the direction. */
const requireText = (text: string, id: string | null): void => {
  if (text.trim() !== '') {
    return;
  }
  const clear = id === null ? 'lif direction --clear' : `lif direction ${id} --clear`;
  throw new EmptyDirectionError(
    `The direction is empty, so lif stored nothing. Give it some text, or remove it with \`${clear}\`.`,
  );
};

/** Refuses a task ID in place of the project's text, which would replace the text by mistake. */
const requireNoTaskId = ({ prefix }: Config, text: string): void => {
  if (isWrittenAsId(prefix, text)) {
    throw new TaskDirectionError(
      `${text} names a task, and only the project and groups have a direction. Nothing was changed. Name a group by its ID, such as ${formatGroupId(prefix, 2)}. To store ${text} as the project's text, pipe it in with \`-\`.`,
    );
  }
};

export const direction = new Command('direction', {
  description: 'Print, set, or clear where the project, or one group, is headed.',
})
  .argument('group', {
    description:
      'The group ID, such as g3. Given alone, text that is no ID is the new project text.',
  })
  .argument('text', { description: 'The new text. "-" reads it from stdin.' })
  .option('clear', { description: 'Remove the direction.', type: 'boolean' })
  .result<Answer>({
    views: {
      text: {
        render: ({ direction: text, group, [OUTCOME]: outcome }, context) => {
          const whose = group ?? 'the project';
          const subject = group ?? 'The project';
          if (outcome === 'set') {
            return `Set the direction of ${whose}\n`;
          }
          if (outcome === 'cleared') {
            return `Cleared the direction of ${whose}\n`;
          }
          if (text === null) {
            const unchanged = outcome === 'nothing-to-clear' ? ' Nothing changed.' : '';
            return `${subject} has no direction.${unchanged}\n`;
          }
          const printed = printedText(text, context);
          // A text that ends in a line break, as piped text does, gets no second one.
          return printed.endsWith('\n') ? printed : `${printed}\n`;
        },
      },
    },
  })
  .action(async (context) => {
    const { args, host, options, out } = context;
    const hasText = args.text !== undefined;
    const given = args.text ?? args.group;
    // Before the config is read: a text on stdin can take a long time to end.
    const piped = given === '-' && !options.clear ? await textFromStdin(host) : undefined;
    const { config, database } = await openBoard(context);
    try {
      const request = requestFrom(config, args.group, args.text);
      const { group } = request;
      const text = piped ?? request.text;
      if (options.clear && hasText) {
        throw new ClearWithTextError(
          '--clear removes the direction and takes no text. Leave out the text, or leave out --clear.',
        );
      }
      if (options.clear && args.group !== undefined) {
        // Refuses a word that is no group ID. To advise leaving it out would clear the project's.
        parseGroupId(config.prefix, args.group);
      }
      const id = group === null ? null : formatGroupId(config.prefix, group);
      if (options.clear) {
        const outcome = changeDirection(database, config, group, null);
        await out.results({ [OUTCOME]: outcome, direction: null, group: id });
        return;
      }
      if (text === undefined) {
        const current = read(database, () => directionOf(database, config, group));
        await out.results({ [OUTCOME]: 'read', direction: current, group: id });
        return;
      }
      if (group === null && piped === undefined) {
        requireNoTaskId(config, text);
      }
      requireText(text, id);
      const outcome = changeDirection(database, config, group, text);
      await out.results({ [OUTCOME]: outcome, direction: text, group: id });
    } finally {
      database.close();
    }
  });
