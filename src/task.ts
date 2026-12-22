import { escapeControlCharacters, FatalError } from '@loomcli/core';
import type { StandardSchemaV1, View, ViewContext } from '@loomcli/core';
import { records } from '@loomcli/plugins/records';

import type { Config, Kind } from './config';
import { formatId } from './id';
import type { StoredTask } from './tasks';

/** A task as the commands answer it, and as `--format json` prints it. */
export type Task = {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly body: string;
  readonly state: string;
  /** `null` when the config no longer defines the state. */
  readonly kind: Kind | null;
  readonly position: number;
  readonly createdAt: string;
};

export class UnknownTaskError extends FatalError {
  static override readonly code: string = 'unknown-task';
  override name = 'UnknownTaskError';
}

export const describeTask = (config: Config, stored: StoredTask): Task => ({
  body: stored.body,
  createdAt: stored.createdAt,
  id: formatId(config.prefix, stored.number),
  kind: config.states.get(stored.state)?.kind ?? null,
  number: stored.number,
  position: stored.position,
  state: stored.state,
  title: stored.title,
});

/** The task that a query for `number` found, or the failure that names its ID. */
export const found = (config: Config, number: number, stored: StoredTask | undefined): Task => {
  if (stored === undefined) {
    throw new UnknownTaskError(
      `No task ${formatId(config.prefix, number)} on this board. Run \`lif list --all\` to see the tasks.`,
    );
  }
  return describeTask(config, stored);
};

/**
 * One line of text from a task, safe to print: a control character shows as its escape, so text
 * that holds a terminal sequence cannot hide or restyle what a person reads. A tab shows as two
 * spaces.
 */
export const printedLine = (text: string, { style }: ViewContext): string =>
  style.escape(escapeControlCharacters(text.replaceAll('\t', '  ')));

/** Text of several lines from a task, each line safe to print. */
export const printedText = (text: string, context: ViewContext): string =>
  text
    .split(/\r\n|[\n\r]/)
    .map((line) => printedLine(line, context))
    .join('\n');

/** A state as text, marked when the config no longer defines it. */
export const stateText = ({ kind, state }: Task, { style }: ViewContext): string =>
  `${style.escape(state)}${kind === null ? ' (not in the config)' : ''}`;

type Fields = {
  readonly id: string;
  readonly title: string;
  readonly state: Task;
  readonly created: string;
  readonly body: string;
};

const layout = records<Fields>({
  fields: [
    'id',
    { format: (title, _, context) => printedLine(title, context), key: 'title' },
    {
      format: (task, _, context) =>
        task.kind === null
          ? stateText(task, context)
          : `${stateText(task, context)} (${task.kind})`,
      key: 'state',
    },
    'created',
    { format: (body, _, context) => printedText(body, context), key: 'body' },
  ],
  identifier: 'id',
});

/** One task as a record. */
export const taskRecord: View<Task> = {
  render: (task, context) => {
    const { body, createdAt: created, id, title } = task;
    return layout.row({ body, created, id, state: task, title }, 0, context);
  },
};

const titleIssue = (title: string): string | undefined => {
  if (title === '') {
    return 'Expected a title that is not empty.';
  }
  return /[\n\r\u2028\u2029]/.test(title) ? 'Expected a title of one line.' : undefined;
};

/** Trims a title and checks that one line of text is left. */
export const validTitle: StandardSchemaV1<string, string> = {
  '~standard': {
    validate: (value) => {
      const title = String(value).trim();
      const message = titleIssue(title);
      return message === undefined ? { value: title } : { issues: [{ message }] };
    },
    vendor: 'lif',
    version: 1,
  },
};
