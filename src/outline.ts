/**
 * The groups of a board as a tree, with what is computed when read: how each group fits the config,
 * its progress, whether it is finished, and the order of groups. None of it is stored.
 */
import type { Database } from 'bun:sqlite';

import type { Config, Kind } from './config';
import { readDependencies, unmetIn } from './dependencies';
import type { Dependency } from './dependencies';
import { fitOf, parentLevel } from './group-rule';
import type { Fit } from './group-rule';
import { listGroups } from './groups';
import type { StoredGroup } from './groups';
import { formatGroupId } from './id';
import { read } from './store';
import { describeTask } from './task';
import type { GroupRef, Task } from './task';
import { listTasks } from './tasks';

/** The count of tasks by kind. `unknown` counts those whose state the config no longer defines. */
export type Progress = Readonly<Record<Kind | 'unknown', number>>;

/** A task in the tree, with what it still waits on. A finished task waits on nothing. */
export type OutlineTask = Task & { readonly waitsOn: readonly Dependency[] };

/** A group as the commands answer it, with everything beneath it. */
export type Group = {
  readonly id: string;
  readonly number: number;
  readonly name: string;
  readonly level: string;
  readonly parent: GroupRef | null;
  readonly fit: Fit;
  /** The level the config wants of the parent. `null` for none, and for an unknown level. */
  readonly parentLevel: string | null;
  /** The whole text, or `null` when the group has none. */
  readonly direction: string | null;
  /** Counts the tasks of nested groups too. */
  readonly progress: Progress;
  /** The groups directly in this one, in order. */
  readonly groups: readonly Group[];
  /** The tasks directly in this one, in order. */
  readonly tasks: readonly OutlineTask[];
};

export type Outline = {
  /** The groups with no parent, in order. */
  readonly groups: readonly Group[];
  /** The tasks in no group, in order. */
  readonly tasks: readonly OutlineTask[];
  readonly byNumber: ReadonlyMap<number, Group>;
};

export const isFinishedTask = ({ kind }: Task): boolean => kind === 'done' || kind === 'dropped';

const total = ({ active, done, dropped, open, unknown }: Progress): number =>
  active + done + dropped + open + unknown;

export const isFinishedGroup = ({ progress }: Group): boolean =>
  total(progress) > 0 && total(progress) === progress.done + progress.dropped;

const progressOf = (tasks: readonly Task[], nested: readonly Group[]): Progress => {
  const counts = { active: 0, done: 0, dropped: 0, open: 0, unknown: 0 };
  for (const { kind } of tasks) {
    counts[kind ?? 'unknown'] += 1;
  }
  for (const { progress } of nested) {
    counts.active += progress.active;
    counts.done += progress.done;
    counts.dropped += progress.dropped;
    counts.open += progress.open;
    counts.unknown += progress.unknown;
  }
  return counts;
};

/** A group with the place of its first unfinished task in the order of the board. */
type Ranked = { readonly group: Group; readonly rank: number };

const compare = (a: Ranked, b: Ranked): number => (a.rank < b.rank ? -1 : 1);

/** Groups by their first unfinished task, then those with none in order of creation. */
const inOrder = (ranked: readonly Ranked[]): readonly Ranked[] =>
  // Two groups with no unfinished task share the rank `Infinity`, which cannot be subtracted.
  ranked.toSorted((a, b) => (a.rank === b.rank ? a.group.number - b.group.number : compare(a, b)));

/** Pure: builds the tree from every group and every task, the tasks in the order of the board. */
export const buildOutline = (
  config: Config,
  stored: readonly StoredGroup[],
  tasks: readonly OutlineTask[],
): Outline => {
  const known = new Map(stored.map((group) => [group.number, group]));
  const places = new Map(tasks.map((task, place) => [task.id, place]));
  const byNumber = new Map<number, Group>();
  const visited = new Set<number>();

  const build = (group: StoredGroup): Ranked => {
    visited.add(group.number);
    const id = formatGroupId(config.prefix, group.number);
    const nested: Ranked[] = [];
    for (const child of stored) {
      if (child.parent === group.number && !visited.has(child.number)) {
        nested.push(build(child));
      }
    }
    const sorted = inOrder(nested);
    const own = tasks.filter((task) => task.group?.id === id);
    const groups = sorted.map((child) => child.group);
    const parent = group.parent === null ? undefined : known.get(group.parent);
    const built: Group = {
      direction: group.direction,
      fit: fitOf(config, group.level, parent ?? null),
      groups,
      id,
      level: group.level,
      name: group.name,
      number: group.number,
      parent:
        parent === undefined
          ? null
          : { id: formatGroupId(config.prefix, parent.number), name: parent.name },
      parentLevel: parentLevel(config, group.level),
      progress: progressOf(own, groups),
      tasks: own,
    };
    byNumber.set(group.number, built);
    const rank = Math.min(
      ...own.filter((task) => !isFinishedTask(task)).map((task) => places.get(task.id) ?? Infinity),
      ...sorted.map((child) => child.rank),
    );
    return { group: built, rank };
  };

  const roots = stored
    .filter(({ parent }) => parent === null || !known.has(parent))
    .map((group) => build(group));
  // Data can hold groups that are each other's parent. They are shown from any one of them.
  for (const group of stored) {
    if (!visited.has(group.number)) {
      roots.push(build(group));
    }
  }
  return {
    byNumber,
    groups: inOrder(roots).map(({ group }) => group),
    tasks: tasks.filter((task) => task.group === null),
  };
};

/** The outline of the board, read in one transaction so that all of it is from the same moment. */
export const readOutline = (database: Database, config: Config): Outline => {
  const { dependencies, groups, tasks } = read(database, () => ({
    dependencies: readDependencies(database, config),
    groups: listGroups(database),
    tasks: listTasks(database),
  }));
  const described = tasks.map((stored) => {
    const task = describeTask(config, stored);
    const waitsOn = isFinishedTask(task) ? [] : unmetIn(dependencies.get(task.number));
    return Object.assign(task, { waitsOn });
  });
  return buildOutline(config, groups, described);
};

const openGroup = (group: Group): Group => ({
  ...group,
  groups: openGroups(group.groups),
  tasks: group.tasks.filter((task) => !isFinishedTask(task)),
});

/** An empty group is not finished, so it stays in sight, and so do the groups it sits in. */
const openGroups = (groups: readonly Group[]): Group[] =>
  groups
    .map((group) => openGroup(group))
    .filter((group) => !isFinishedGroup(group) || group.groups.length > 0);

/**
 * The outline without finished tasks, and without finished groups unless one holds a group that
 * stays. Progress still counts what is left out.
 */
export const unfinished = ({ groups, tasks }: Outline): Pick<Outline, 'groups' | 'tasks'> => ({
  groups: openGroups(groups),
  tasks: tasks.filter((task) => !isFinishedTask(task)),
});
