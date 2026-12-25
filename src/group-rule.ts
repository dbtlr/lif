/**
 * Where a group may sit. A group of the outermost level has no parent, and any other sits under a
 * group of the level directly above. A config edit can leave a group that does not fit.
 */
import { escapeControlCharacters, FatalError } from '@loomcli/core';

import type { Config } from './config';
import type { StoredGroup } from './groups';
import { formatGroupId } from './id';

export class UnknownGroupError extends FatalError {
  static override readonly code: string = 'unknown-group';
  override name = 'UnknownGroupError';
}

export class UnknownLevelError extends FatalError {
  static override readonly code: string = 'unknown-level';
  override name = 'UnknownLevelError';
}

export class NestingError extends FatalError {
  static override readonly code: string = 'nesting-refused';
  override name = 'NestingError';
}

export type Fit = 'fits' | 'unknown-level' | 'wrong-parent';

/** The group numbered `number` among `groups`, or the failure that names its ID. */
export const foundGroup = (
  config: Config,
  groups: readonly StoredGroup[],
  number: number,
): StoredGroup => {
  const group = groups.find((known) => known.number === number);
  if (group === undefined) {
    throw new UnknownGroupError(
      `No group ${formatGroupId(config.prefix, number)} on this board. Run \`lif tree --all\` to see the groups.`,
    );
  }
  return group;
};

const levelIndex = (config: Config, level: string): number =>
  config.levels.findIndex(({ name }) => name === level);

export const isOutermost = (config: Config, level: string): boolean =>
  levelIndex(config, level) === 0;

/** The level a parent of a group of `level` has, or `null` when such a group has no parent. */
export const parentLevel = (config: Config, level: string): string | null =>
  config.levels[levelIndex(config, level) - 1]?.name ?? null;

export const fitOf = (config: Config, level: string, parent: StoredGroup | null): Fit => {
  if (levelIndex(config, level) === -1) {
    return 'unknown-level';
  }
  return (parent?.level ?? null) === parentLevel(config, level) ? 'fits' : 'wrong-parent';
};

/** Refuses a level the config does not define, naming the ones it does. */
export const requireLevel = (config: Config, level: string): void => {
  if (levelIndex(config, level) !== -1) {
    return;
  }
  if (config.levels.length === 0) {
    throw new UnknownLevelError(
      'The config defines no group levels, so this board has no groups to add to. List the levels under `groups` in .lif/config.yaml.',
    );
  }
  throw new UnknownLevelError(
    `No level is named "${escapeControlCharacters(level)}". Use one of: ${config.levels.map(({ name }) => name).join(', ')}.`,
  );
};

/** Refuses a parent that a group of `level`, which the config defines, cannot sit under. */
export const requireParent = (config: Config, level: string, parent: StoredGroup | null): void => {
  if (fitOf(config, level, parent) === 'fits') {
    return;
  }
  const needed = parentLevel(config, level);
  if (needed === null) {
    throw new NestingError(
      `A group of level ${level} is outermost and has no parent. Leave out --in.`,
    );
  }
  const given =
    parent === null
      ? 'Name one with --in.'
      : `${formatGroupId(config.prefix, parent.number)} is of level ${escapeControlCharacters(parent.level)}.`;
  throw new NestingError(
    `A group of level ${level} goes under a group of level ${needed}. ${given}`,
  );
};
