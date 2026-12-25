import { escapeControlCharacters, FatalError } from '@loomcli/core';
import type { StandardSchemaV1, View, ViewContext } from '@loomcli/core';
import { records } from '@loomcli/plugins/records';

import type { Config, Kind } from './config';
import { formatGroupId, formatId } from './id';
import type { StoredTask } from './tasks';

/** A group as another record names it. */
export type GroupRef = { readonly id: string; readonly name: string };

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
  /** Sorted by name, and empty when the task has none. */
  readonly tags: readonly string[];
  /** `null` when the task is in no group. */
  readonly group: GroupRef | null;
};

/** One entry of a task's log: a note, a move, or both. */
export type LogEntry = {
  /** UTC, in ISO 8601. */
  readonly at: string;
  /** The states of a move. Both are `null` for a note alone. */
  readonly from: string | null;
  readonly to: string | null;
  readonly note: string | null;
};

/** A task with its log, oldest entry first. */
export type LoggedTask = Task & { readonly log: readonly LogEntry[] };

export class UnknownTaskError extends FatalError {
  static override readonly code: string = 'unknown-task';
  override name = 'UnknownTaskError';
}

export const describeTask = (config: Config, stored: StoredTask): Task => ({
  body: stored.body,
  createdAt: stored.createdAt,
  group:
    stored.group === null
      ? null
      : { id: formatGroupId(config.prefix, stored.group.number), name: stored.group.name },
  id: formatId(config.prefix, stored.number),
  kind: config.states.get(stored.state)?.kind ?? null,
  number: stored.number,
  position: stored.position,
  state: stored.state,
  tags: stored.tags,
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

/** A task's tags as one line of text. */
export const tagsText = (tags: readonly string[], context: ViewContext): string =>
  tags.map((tag) => printedLine(tag, context)).join(', ');

/** A state as text, marked when the config no longer defines it. */
export const stateText = ({ kind, state }: Task, { style }: ViewContext): string =>
  `${style.escape(state)}${kind === null ? ' (not in the config)' : ''}`;

type Fields = {
  readonly id: string;
  readonly title: string;
  readonly state: Task;
  readonly group: GroupRef | null;
  readonly tags: readonly string[];
  readonly created: string;
  readonly body: string;
};

/** A group as a record names it: its ID, then its name. */
export const groupRefText = ({ id, name }: GroupRef, context: ViewContext): string =>
  `${id}  ${printedLine(name, context)}`;

/** The record of a task, with lines for its group and its tags only when it has them. */
const layout = ({ grouped, tagged }: { readonly grouped: boolean; readonly tagged: boolean }) =>
  records<Fields>({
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
      ...(grouped
        ? [
            {
              format: (group: GroupRef | null, _: Fields, context: ViewContext) =>
                group === null ? '' : groupRefText(group, context),
              key: 'group' as const,
            },
          ]
        : []),
      ...(tagged
        ? [
            {
              format: (tags: readonly string[], _: Fields, context: ViewContext) =>
                tagsText(tags, context),
              key: 'tags' as const,
            },
          ]
        : []),
      'created',
      { format: (body, _, context) => printedText(body, context), key: 'body' },
    ],
    identifier: 'id',
  });

/** One task as a record. */
export const taskRecord: View<Task> = {
  render: (task, context) => {
    const { body, createdAt: created, group, id, tags, title } = task;
    const view = layout({ grouped: group !== null, tagged: tags.length > 0 });
    return view.row({ body, created, group, id, state: task, tags, title }, 0, context);
  },
};

const logEntry = ({ at, from, note, to }: LogEntry, context: ViewContext): string[] => {
  const move =
    from === null || to === null
      ? ''
      : `  ${printedLine(from, context)} -> ${printedLine(to, context)}`;
  const lines = note?.split(/\r\n|[\n\r]/) ?? [];
  return [`  ${at}${move}`, ...lines.map((line) => `    ${printedLine(line, context)}`)];
};

/** One task as a record, followed by its log when it has one. */
export const loggedTaskRecord: View<LoggedTask> = {
  render: (task, context) => {
    const record = taskRecord.render(task, context);
    if (task.log.length === 0) {
      return record;
    }
    const entries = task.log.flatMap((entry) => logEntry(entry, context));
    return `${record}\nlog\n${entries.join('\n')}\n`;
  },
};

const lineIssue = (noun: string, text: string): string | undefined => {
  if (text === '') {
    return `Expected a ${noun} that is not empty.`;
  }
  return /[\n\r\u2028\u2029]/.test(text) ? `Expected a ${noun} of one line.` : undefined;
};

/** Trims a value and checks that one line of text is left, naming it `noun` in the failure. */
const oneLine = (noun: string): StandardSchemaV1<string, string> => ({
  '~standard': {
    validate: (value) => {
      const text = String(value).trim();
      const message = lineIssue(noun, text);
      return message === undefined ? { value: text } : { issues: [{ message }] };
    },
    vendor: 'lif',
    version: 1,
  },
});

export const validTitle = oneLine('title');

export const validGroupName = oneLine('name');
