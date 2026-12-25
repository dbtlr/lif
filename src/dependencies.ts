/**
 * The dependencies of tasks: which task waits on which. Only the pairs are stored. Whether one is
 * met, and so whether a task is ready, is computed when read from the state of the other task.
 */
import type { Database } from 'bun:sqlite';

import { FatalError } from '@loomcli/core';

import type { Config, Kind } from './config';
import { formatId } from './id';
import { write } from './store';
import { found } from './task';
import type { Task } from './task';
import { readTask } from './tasks';

/** Why a dependency is not met. Only a state of kind `done` meets one. */
export type Unmet = 'not-done' | 'dropped' | 'unknown-state';

/** A task that another one depends on, as the commands answer it. */
export type Dependency = {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  /** `null` when the config no longer defines the state. */
  readonly kind: Kind | null;
  /** `null` when it is met. */
  readonly unmet: Unmet | null;
};

export class SelfDependencyError extends FatalError {
  static override readonly code: string = 'depends-on-itself';
  override name = 'SelfDependencyError';
}

export class DependencyCycleError extends FatalError {
  static override readonly code: string = 'dependency-cycle';
  override name = 'DependencyCycleError';
}

const unmetOf = (kind: Kind | null): Unmet | null => {
  if (kind === 'done') {
    return null;
  }
  if (kind === null) {
    return 'unknown-state';
  }
  return kind === 'dropped' ? 'dropped' : 'not-done';
};

type Row = {
  readonly task: number;
  readonly number: number;
  readonly title: string;
  readonly state: string;
};

/**
 * The dependencies of every task that has any, or of the one task named, each list in the order of
 * the board. It reads the stored pairs once, so it ends on any data.
 */
export const readDependencies = (
  database: Database,
  config: Config,
  task?: number,
): ReadonlyMap<number, readonly Dependency[]> => {
  const rows = database
    .query<Row, [number | null, number | null]>(
      `SELECT dependency.task, on_task.number, on_task.title, on_task.state
       FROM dependency JOIN task AS on_task ON on_task.number = dependency.on_task
       WHERE ? IS NULL OR dependency.task = ?
       ORDER BY on_task.position, on_task.number`,
    )
    .all(task ?? null, task ?? null);
  const byTask = new Map<number, Dependency[]>();
  for (const { number, state, task: waiting, title } of rows) {
    const kind = config.states.get(state)?.kind ?? null;
    const list = byTask.get(waiting) ?? [];
    list.push({ id: formatId(config.prefix, number), kind, state, title, unmet: unmetOf(kind) });
    byTask.set(waiting, list);
  }
  return byTask;
};

/** The dependencies in `list` that are not met. */
export const unmetIn = (list: readonly Dependency[] = []): Dependency[] =>
  list.filter(({ unmet }) => unmet !== null);

/** What a task waits on, as one phrase of a line: `waits on app-9, app-12`. */
export const waitsOnText = (dependencies: readonly string[]): string =>
  `waits on ${dependencies.join(', ')}`;

/**
 * Pure: the shortest chain of tasks from `from` to `to`, each depending on the next, both ends
 * included, or `undefined` when there is none. Ends on any data.
 */
const chainBetween = (
  pairs: readonly { readonly task: number; readonly on: number }[],
  from: number,
  to: number,
): number[] | undefined => {
  const chains = [[from]];
  const seen = new Set([from]);
  // The list grows while it is walked, so shorter chains are tried first.
  for (const chain of chains) {
    const last = chain.at(-1);
    if (last === to) {
      return chain;
    }
    for (const { on, task } of pairs) {
      if (task === last && !seen.has(on)) {
        seen.add(on);
        chains.push([...chain, on]);
      }
    }
  }
  return undefined;
};

/** A task with every one of its dependencies. */
export type DependentTask = Task & { readonly dependencies: readonly Dependency[] };

/** Both tasks of a pair, which must be on the board, read under the caller's write lock. */
const readPair = (database: Database, config: Config, number: number, on: number) => {
  const read = (wanted: number) => found(config, wanted, readTask(database, wanted));
  return { other: read(on), task: read(number) };
};

const withDependencies = (database: Database, config: Config, task: Task): DependentTask => ({
  ...task,
  dependencies: readDependencies(database, config, task.number).get(task.number) ?? [],
});

/**
 * Makes task `number` depend on task `on`, unless it does already. The check for a cycle and the
 * write share one transaction, so two runs at once cannot close one together.
 */
export const addDependency = (
  database: Database,
  config: Config,
  number: number,
  on: number,
): DependentTask =>
  write(database, () => {
    const { other, task } = readPair(database, config, number, on);
    if (number === on) {
      throw new SelfDependencyError(`${task.id} cannot depend on itself. Nothing was written.`);
    }
    const pairs = database
      .query<{ task: number; on: number }, []>(
        `SELECT task, on_task AS "on" FROM dependency ORDER BY task, on_task`,
      )
      .all();
    if (!pairs.some((pair) => pair.task === number && pair.on === on)) {
      const chain = chainBetween(pairs, on, number);
      if (chain !== undefined) {
        const cycle = [number, ...chain].map((link) => formatId(config.prefix, link)).join(' -> ');
        throw new DependencyCycleError(
          `${task.id} cannot depend on ${other.id}, because that would close a cycle: ${cycle}, where each waits on the next. Nothing was written. If ${task.id} should wait on ${other.id}, first remove a dependency in that chain that no longer holds, with \`lif undepend TASK ON\`.`,
        );
      }
      database.query(`INSERT INTO dependency (task, on_task) VALUES (?, ?)`).run(number, on);
    }
    return withDependencies(database, config, task);
  });

/** Takes away the dependency of task `number` on task `on`, when there is one. */
export const removeDependency = (
  database: Database,
  config: Config,
  number: number,
  on: number,
): DependentTask =>
  write(database, () => {
    const { task } = readPair(database, config, number, on);
    database.query(`DELETE FROM dependency WHERE task = ? AND on_task = ?`).run(number, on);
    return withDependencies(database, config, task);
  });
