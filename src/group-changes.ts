/** Adding, editing, and removing a group, each checked and written in one transaction. */
import type { Database } from 'bun:sqlite';

import { FatalError } from '@loomcli/core';

import type { Config } from './config';
import {
  fitOf,
  foundGroup,
  isOutermost,
  NestingError,
  requireLevel,
  requireParent,
} from './group-rule';
import {
  deleteGroup,
  insertGroup,
  listGroups,
  reassignTasks,
  tasksIn,
  updateGroup,
} from './groups';
import type { GroupFields, StoredGroup } from './groups';
import { formatGroupId, formatId } from './id';
import { write } from './store';

export class GroupNotEmptyError extends FatalError {
  static override readonly code: string = 'group-not-empty';
  override name = 'GroupNotEmptyError';
}

/** Adds a group and answers its number. */
export const addGroup = (
  database: Database,
  config: Config,
  { level, name, parent }: GroupFields,
): number =>
  write(database, () => {
    requireLevel(config, level);
    const above = parent === null ? null : foundGroup(config, listGroups(database), parent);
    requireParent(config, level, above);
    return insertGroup(database, { level, name, parent });
  });

/** Whether `group` is `ancestor` or sits beneath it. Ends on any data. */
export const isWithin = (
  groups: readonly StoredGroup[],
  group: number,
  ancestor: number,
): boolean => {
  const seen = new Set<number>();
  let current: number | null = group;
  while (current !== null && !seen.has(current)) {
    if (current === ancestor) {
      return true;
    }
    seen.add(current);
    const number: number = current;
    current = groups.find((known) => known.number === number)?.parent ?? null;
  }
  return false;
};

/** Refuses an edit of `before` to `after` that would stop a nested group from fitting. */
const keepNestedFitting = (
  config: Config,
  groups: readonly StoredGroup[],
  before: StoredGroup,
  after: StoredGroup,
): void => {
  const broken = groups.filter(
    ({ level, parent }) =>
      parent === before.number &&
      fitOf(config, level, before) === 'fits' &&
      fitOf(config, level, after) !== 'fits',
  );
  if (broken.length > 0) {
    const ids = broken.map(({ number }) => formatGroupId(config.prefix, number)).join(', ');
    throw new NestingError(
      `${formatGroupId(config.prefix, before.number)} cannot be of level ${after.level}, because these groups under it would no longer fit: ${ids}. Put each under another group, or remove it, first.`,
    );
  }
};

export type GroupChanges = {
  readonly name?: string | undefined;
  readonly level?: string | undefined;
  readonly parent?: number | undefined;
};

/** The parent after the edit. A group that becomes, or stays, outermost loses the one it had. */
const parentAfter = (config: Config, group: StoredGroup, changes: GroupChanges): number | null => {
  if (changes.parent !== undefined) {
    return changes.parent;
  }
  return changes.level !== undefined && isOutermost(config, changes.level) ? null : group.parent;
};

/**
 * Changes a group. A change of level or parent must leave the group fitting the config, and must
 * not stop a nested group from fitting. A change of name alone checks neither.
 */
export const editGroup = (
  database: Database,
  config: Config,
  number: number,
  changes: GroupChanges,
): void => {
  write(database, () => {
    const groups = listGroups(database);
    const before = foundGroup(config, groups, number);
    const after = {
      ...before,
      level: changes.level ?? before.level,
      name: changes.name ?? before.name,
      parent: parentAfter(config, before, changes),
    };
    if (changes.level !== undefined || changes.parent !== undefined) {
      requireLevel(config, after.level);
      const above = after.parent === null ? null : foundGroup(config, groups, after.parent);
      if (above !== null && isWithin(groups, above.number, number)) {
        throw new NestingError(
          `${formatGroupId(config.prefix, number)} cannot go under ${formatGroupId(config.prefix, above.number)}, which is the group itself or sits beneath it. Name another group with --in.`,
        );
      }
      requireParent(config, after.level, above);
      keepNestedFitting(config, groups, before, after);
    }
    updateGroup(database, number, after);
  });
};

/**
 * How to clear nested groups out of the way. An edited config can leave one that `--in` alone cannot
 * put anywhere: its level is now the outermost, or is gone.
 */
const waysOut = (config: Config, nested: readonly StoredGroup[]): string => {
  if (config.levels.length === 0) {
    return 'Remove each group first with `lif group remove GROUP`. The config defines no group levels, so they cannot go under another group.';
  }
  const levels = config.levels.map(({ name }) => name);
  const special = nested.flatMap(({ level, number }) => {
    const id = formatGroupId(config.prefix, number);
    if (isOutermost(config, level)) {
      return [
        ` ${id} is of the outermost level now: take it out with \`lif group edit ${id} --level ${level}\`.`,
      ];
    }
    return levels.includes(level)
      ? []
      : [
          ` The level of ${id} is not in the config: give it one with \`--level LEVEL\` as well, from: ${levels.join(', ')}. With ${levels[0]}, the outermost, leave out --in.`,
        ];
  });
  return `Put each group under another group of the right level with \`lif group edit GROUP --in OTHER\`, or remove it first with \`lif group remove GROUP\`.${special.join('')}`;
};

/** The refusal to remove a group that holds groups or tasks, with the ways out. */
const refusal = (
  config: Config,
  group: StoredGroup,
  nested: readonly StoredGroup[],
  tasks: readonly number[],
): GroupNotEmptyError => {
  const id = formatGroupId(config.prefix, group.number);
  const taskIds = tasks.map((number) => formatId(config.prefix, number)).join(', ');
  const takeOut = '`lif edit TASK --group GROUP` or `lif edit TASK --no-group`';
  if (nested.length > 0) {
    const ids = nested.map(({ number }) => formatGroupId(config.prefix, number)).join(', ');
    const held = tasks.length === 0 ? '' : ` It also holds these tasks: ${taskIds}.`;
    return new GroupNotEmptyError(
      `${id} holds these groups: ${ids}.${held} ${waysOut(config, nested)} --force does not remove a group that holds groups.`,
    );
  }
  return new GroupNotEmptyError(
    `${id} holds these tasks: ${taskIds}. Take each one out with ${takeOut}, or run \`lif group remove ${id} --force\`, which puts them in the parent group, or in no group when there is none.`,
  );
};

export type Removal = {
  readonly group: StoredGroup;
  /** The tasks the group held, by number, now in `parent`. */
  readonly tasks: readonly number[];
  readonly parent: StoredGroup | null;
};

/**
 * Removes a group. One that holds tasks is removed only with `force`, which puts them in its parent.
 * One that holds groups is never removed.
 */
export const removeGroup = (
  database: Database,
  config: Config,
  number: number,
  force: boolean,
): Removal =>
  write(database, () => {
    const groups = listGroups(database);
    const group = foundGroup(config, groups, number);
    const nested = groups.filter((other) => other.parent === number);
    const tasks = tasksIn(database, number);
    if (nested.length > 0 || (tasks.length > 0 && !force)) {
      throw refusal(config, group, nested, tasks);
    }
    const parent = groups.find((other) => other.number === group.parent) ?? null;
    reassignTasks(database, number, parent?.number ?? null);
    deleteGroup(database, number);
    return { group, parent, tasks };
  });
