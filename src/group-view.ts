/** Groups as text: the outline of `lif tree`, and the record of one group. */
import type { View, ViewContext } from '@loomcli/core';
import { records } from '@loomcli/plugins/records';

import { waitsOnText } from './dependencies';
import type { Dependency } from './dependencies';
import { firstLineOf, padding, widest, widthOf } from './layout';
import type { Group, Outline, OutlineTask, Progress } from './outline';
import { groupRefText, printedLine, printedText, stateText } from './task';
import type { GroupRef } from './task';

const progressText = ({ active, done, dropped, open, unknown }: Progress): string => {
  const counts: (readonly [number, string])[] = [
    [done, 'done'],
    [active, 'active'],
    [open, 'open'],
    [dropped, 'dropped'],
    [unknown, 'not in the config'],
  ];
  const parts = counts.filter(([count]) => count > 0).map(([count, name]) => `${count} ${name}`);
  return parts.length === 0 ? 'no tasks' : parts.join(', ');
};

/** What is wrong with where a group sits, or `undefined` when it fits the config. */
const flagOf = ({ fit, parentLevel }: Group): string | undefined => {
  if (fit === 'fits') {
    return undefined;
  }
  if (fit === 'unknown-level') {
    return 'not in the config';
  }
  return parentLevel === null ? 'takes no parent' : `needs a parent of level ${parentLevel}`;
};

type Line =
  | { readonly group: Group; readonly indent: string }
  | { readonly task: OutlineTask; readonly indent: string }
  | { readonly direction: string; readonly indent: string }
  | { readonly heading: string };

/** What ends the line of a task that waits, such as `  (waits on app-9, app-12 dropped)`. */
const waitingText = (waitsOn: readonly Dependency[]): string => {
  const named = waitsOn.map(({ id, unmet }) => {
    if (unmet === 'dropped') {
      return `${id} dropped`;
    }
    return unmet === 'unknown-state' ? `${id} not in the config` : id;
  });
  return named.length === 0 ? '' : `  (${waitsOnText(named)})`;
};

/** The part of a group's line that its progress follows. */
const groupHead = (group: Group): string => {
  const flag = flagOf(group);
  return `${group.id}  ${group.name} (${group.level}${flag === undefined ? '' : `, ${flag}`})`;
};

/**
 * The lines as text. Progress starts in one column for all group lines, and IDs and states are
 * padded to one width. A state the config no longer defines is not padded to.
 */
const printedLines = (lines: readonly Line[], context: ViewContext): string[] => {
  const tasks = lines.flatMap((line) => ('task' in line ? [line.task] : []));
  const idWidth = widest(tasks.map(({ id }) => id));
  const stateWidth = widest(tasks.filter(({ kind }) => kind !== null).map(({ state }) => state));
  const column = widest(
    lines.flatMap((line) => ('group' in line ? [line.indent + groupHead(line.group)] : [])),
  );
  return lines.map((line) => {
    if ('heading' in line) {
      return line.heading;
    }
    if ('direction' in line) {
      return `${line.indent}> ${printedLine(line.direction, context)}`;
    }
    if ('group' in line) {
      const head = line.indent + groupHead(line.group);
      return `${printedLine(head, context)}${padding(head, column)}   ${progressText(line.group.progress)}`;
    }
    const { task } = line;
    const state = task.kind === null ? `${task.state} (not in the config)` : task.state;
    const id = `${task.id}${padding(task.id, idWidth)}`;
    return `${line.indent}${id}  ${stateText(task, context)}${padding(state, stateWidth)}  ${printedLine(task.title, context)}${waitingText(task.waitsOn)}`;
  });
};

/** The first line of a group's direction that has text, set where the group's name starts. */
const directionLines = ({ direction, id }: Group, indent: string): Line[] => {
  const first = direction === null ? undefined : firstLineOf(direction);
  return first === undefined
    ? []
    : [{ direction: first, indent: `${indent}${' '.repeat(widthOf(id) + 2)}` }];
};

const groupLines = (group: Group, indent: string): Line[] => [
  { group, indent },
  ...directionLines(group, indent),
  ...group.groups.flatMap((nested) => groupLines(nested, `${indent}  `)),
  ...group.tasks.map((task) => ({ indent: `${indent}  `, task })),
];

/** The groups with everything in them, then the tasks in no group. Empty when there is neither. */
export const outlineView: View<Pick<Outline, 'groups' | 'tasks'>> = {
  render: ({ groups, tasks }, context) => {
    const lines: Line[] = groups.flatMap((group) => groupLines(group, ''));
    if (tasks.length > 0) {
      lines.push({ heading: 'No group' }, ...tasks.map((task) => ({ indent: '  ', task })));
    }
    return printedLines(lines, context)
      .map((line) => `${line}\n`)
      .join('');
  },
};

type Fields = {
  readonly id: string;
  readonly name: string;
  readonly level: Group;
  readonly parent: GroupRef | null;
  readonly progress: Progress;
  readonly direction: string | null;
};

/** The record of a group, with lines for its parent and its direction only when it has them. */
const layout = ({ directed, nested }: { readonly directed: boolean; readonly nested: boolean }) =>
  records<Fields>({
    fields: [
      'id',
      { format: (name, _, context) => printedLine(name, context), key: 'name' },
      {
        format: (group, _, context) => {
          const flag = flagOf(group);
          const level = printedLine(group.level, context);
          return flag === undefined ? level : `${level} (${flag})`;
        },
        key: 'level',
      },
      ...(nested
        ? [
            {
              format: (parent: GroupRef | null, _: Fields, context: ViewContext) =>
                parent === null ? '' : groupRefText(parent, context),
              key: 'parent' as const,
            },
          ]
        : []),
      { format: (progress) => progressText(progress), key: 'progress' },
      ...(directed
        ? [
            {
              format: (direction: string | null, _: Fields, context: ViewContext) =>
                direction === null ? '' : printedText(direction, context),
              key: 'direction' as const,
            },
          ]
        : []),
    ],
    identifier: 'id',
  });

/** One group as a record. */
export const groupRecord: View<Group> = {
  render: (group, context) => {
    const { direction, id, name, parent, progress } = group;
    const view = layout({ directed: direction !== null, nested: parent !== null });
    return view.row({ direction, id, level: group, name, parent, progress }, 0, context);
  },
};

/** One group as a record, followed by the groups and then the tasks directly in it. */
export const groupContentsRecord: View<Group> = {
  render: (group, context) => {
    const section = (heading: string, lines: readonly Line[]): string[] =>
      lines.length === 0 ? [] : [heading, ...printedLines(lines, context)];
    const nested = group.groups.map((child) => ({ group: child, indent: '  ' }));
    const tasks = group.tasks.map((task) => ({ indent: '  ', task }));
    const printed = [...section('groups', nested), ...section('tasks', tasks)];
    const record = groupRecord.render(group, context);
    return printed.length === 0 ? record : `${record}\n${printed.join('\n')}\n`;
  },
};
