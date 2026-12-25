/** What in the board's database disagrees with the config. Pure: it reads what it is given. */
import type { Config } from './config';
import type { Dependency } from './dependencies';
import { shown } from './findings';
import type { Finding } from './findings';
import { isWithin } from './group-changes';
import { isOutermost } from './group-rule';
import type { StoredGroup } from './groups';
import { formatGroupId } from './id';
import type { Group } from './outline';
import { isFinishedTask } from './outline';
import { shellWord } from './shell';
import type { Task } from './task';

const unknownState = ({ id, state }: Task): Finding => ({
  code: 'unknown-state',
  fix: `Run \`lif move ${id} STATE\` with a state it defines.`,
  message: `${id} is in state ${shown(state)}, which the config does not define.`,
});

/** The first state of kind `dropped` that the move path lets a task move to. */
const dropStateFor = (config: Config, { kind, state }: Task): string | undefined => {
  const open = kind === null ? [...config.states.keys()] : (config.moves.get(state) ?? []);
  return open.find((name) => config.states.get(name)?.kind === 'dropped');
};

const waitsOnDropped = (config: Config, task: Task, on: Dependency): Finding => {
  const undepend = `Run \`lif undepend ${task.id} ${on.id}\``;
  const state = dropStateFor(config, task);
  return {
    code: 'waits-on-dropped',
    fix:
      state === undefined
        ? `${undepend}.`
        : `${undepend}, or drop ${task.id} with \`lif move ${task.id} ${shellWord(state)}\`.`,
    message: `${task.id} waits on ${on.id}, which is dropped (state ${shown(on.state)}).`,
  };
};

/** The faults of the tasks, those of their states first. */
export const taskFaults = (
  config: Config,
  tasks: readonly Task[],
  dependencies: ReadonlyMap<number, readonly Dependency[]>,
): Finding[] => [
  ...tasks.filter(({ kind }) => kind === null).map((task) => unknownState(task)),
  ...tasks
    .filter((task) => !isFinishedTask(task))
    .flatMap((task) =>
      (dependencies.get(task.number) ?? [])
        .filter(({ unmet }) => unmet === 'dropped')
        .map((on) => waitsOnDropped(config, task, on)),
    ),
];

type Groups = {
  readonly config: Config;
  readonly stored: readonly StoredGroup[];
  readonly byNumber: ReadonlyMap<number, Group>;
  /** The config's path. */
  readonly file: string;
};

/** The groups of `level` that `group` can be put under. */
const parentsFor = ({ config, stored }: Groups, group: Group, level: string): string[] =>
  stored
    .filter((other) => other.level === level && !isWithin(stored, other.number, group.number))
    .map(({ number }) => formatGroupId(config.prefix, number));

const edit = (group: Group, level: string): string => `lif group edit ${group.id} --level ${level}`;

/** For a group whose level is gone: each level it can be given, with the parents for each. */
const giveLevel = (groups: Groups, group: Group): string => {
  const { levels } = groups.config;
  const [outermost, ...inner] = levels.map(({ name }) => name);
  if (outermost === undefined) {
    const nested = group.groups.length > 0 ? 'remove the groups in it, then ' : '';
    return `List level ${shown(group.level)} under \`groups\` in ${shown(groups.file)}, or ${nested}remove it with \`lif group remove ${group.id} --force\`.`;
  }
  const others = inner.flatMap((level, index) => {
    const parents = parentsFor(groups, group, levels[index]?.name ?? '');
    return parents.length === 0
      ? []
      : [
          ` Or run \`${edit(group, level)} --in GROUP\` where GROUP is one of ${parents.join(', ')}.`,
        ];
  });
  return `Run \`${edit(group, outermost)}\`.${others.join('')}`;
};

/**
 * For a group that needs a parent when there is none to take: the groups to add, from the innermost
 * level that has one, or from the outermost.
 */
const addParents = (groups: Groups, group: Group): string => {
  const names = groups.config.levels.map(({ name }) => name);
  const needed = names.slice(0, names.indexOf(group.level));
  const from = needed.findLastIndex((level) => parentsFor(groups, group, level).length > 0);
  const above = from === -1 ? [] : parentsFor(groups, group, needed[from] ?? '');
  const added = needed.slice(from + 1).map((level, index) => {
    const nested = from === -1 && index === 0 ? '' : ' --in GROUP';
    const which = index === 0 && from !== -1 ? ` where GROUP is one of ${above.join(', ')}` : '';
    return `\`lif group add NAME --level ${level}${nested}\`${which}`;
  });
  const several =
    added.length === 1 ? 'the missing group' : 'the missing groups, each in the one before,';
  return `Add ${several} with ${added.join(', then ')}, then run \`lif group edit ${group.id} --in GROUP\`, where GROUP is the group added last.`;
};

const moveGroup = (groups: Groups, group: Group, parentLevel: string): string => {
  const parents = parentsFor(groups, group, parentLevel);
  return parents.length === 0
    ? addParents(groups, group)
    : `Run \`lif group edit ${group.id} --in GROUP\` where GROUP is one of ${parents.join(', ')}.`;
};

/**
 * The fix for a group whose parent is of a level the config does not define, or `undefined` for any
 * other. What this group needs shows only once the parent has a level again, and it can be nothing.
 */
const waitForParent = ({ byNumber, config, stored }: Groups, group: Group): string | undefined => {
  const above = stored.find(({ number }) => number === group.number)?.parent ?? null;
  const parent = above === null ? undefined : byNumber.get(above);
  return parent?.fit === 'unknown-level' && config.levels.length > 0
    ? `Give ${parent.id} a level the config defines first, then run \`lif doctor\` again.`
    : undefined;
};

const groupFault = (groups: Groups, group: Group): Finding => {
  const { fit, id, level, parent, parentLevel } = group;
  const code = 'group-misfit';
  const of = `${id} is of level ${shown(level)}`;
  const parentFirst = waitForParent(groups, group);
  if (fit === 'unknown-level') {
    return {
      code,
      fix: parentFirst ?? giveLevel(groups, group),
      message: `${of}, which the config does not define.`,
    };
  }
  if (parentLevel === null || isOutermost(groups.config, level)) {
    return {
      code,
      fix: `Run \`${edit(group, level)}\`, which takes it out of its parent.`,
      message: `${of}, the outermost, and is under ${parent?.id ?? 'another group'}.`,
    };
  }
  const where = parent === null ? 'has no parent' : `is under ${parent.id}`;
  return {
    code,
    fix: parentFirst ?? moveGroup(groups, group, parentLevel),
    message: `${of} and ${where}, and that level goes under a group of level ${parentLevel}.`,
  };
};

/** Each group that does not fit the config, in order of creation. */
export const groupFaults = (groups: Groups): Finding[] =>
  groups.stored.flatMap(({ number }) => {
    const group = groups.byNumber.get(number);
    return group === undefined || group.fit === 'fits' ? [] : [groupFault(groups, group)];
  });
