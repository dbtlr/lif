/** What `lif init` does about the session-start hook, through the agent hooks plugin's commands. */
import { dirname } from 'node:path';

import type { ActionContext } from '@loomcli/core';
import { confirm } from '@loomcli/prompts';

import { isDirectory } from './files';

type OfferContext = Pick<
  ActionContext<unknown>,
  'host' | 'interactive' | 'invoke' | 'out' | 'style'
> &
  Parameters<typeof confirm>[0];

export type HookRow = {
  readonly agent: string;
  readonly state: string;
  /** The agent's settings file. */
  readonly file: string;
};

const isHookRow = (row: unknown): row is HookRow =>
  typeof row === 'object' &&
  row !== null &&
  'agent' in row &&
  typeof row.agent === 'string' &&
  'state' in row &&
  typeof row.state === 'string' &&
  'file' in row &&
  typeof row.file === 'string';

/**
 * Whether the row is for an agent that is gone. The plugin still reports one when lif added the hook
 * to it earlier, and `lif hooks install` cannot add it again.
 */
const isGone = async ({ file, state }: HookRow): Promise<boolean> =>
  state === 'missing' && !(await isDirectory(dirname(file)));

/**
 * What `lif hooks status` reports, one row for each agent on this machine, or why it cannot say.
 * Answers `undefined` when the run is cancelled.
 */
export const hookStatus = async (
  invoke: OfferContext['invoke'],
): Promise<{ readonly rows: readonly HookRow[] } | { readonly reason: string } | undefined> => {
  const status = await invoke(['hooks', 'status'], {}, { view: 'json' });
  if (status.status === 'failed') {
    return { reason: status.form.message };
  }
  if (status.status === 'cancelled') {
    return undefined;
  }
  const answer: unknown = JSON.parse(status.output);
  const rows = Array.isArray(answer) ? answer.filter(isHookRow) : [];
  const gone = await Promise.all(rows.map(isGone));
  return { rows: rows.filter((_, index) => gone[index] === false) };
};

/** Says why the hook was not added. The board is made by now, so the run goes on. */
const warnNotAdded = async (reason: string, { out, style }: OfferContext): Promise<void> => {
  await out.warn(style.escape(`${reason} Once that is put right, run \`lif hooks install\`.`));
};

/**
 * Offers the session-start hook when an agent on this machine lacks it. A failure here is reported
 * and never fails the run.
 */
export const offerHook = async (context: OfferContext): Promise<void> => {
  const { host, interactive, invoke, out, style } = context;
  // The plugin refuses every `hooks` command there, so there is nothing to offer.
  if (host.platform === 'win32') {
    return;
  }
  const status = await hookStatus(invoke);
  if (status === undefined) {
    return;
  }
  if ('reason' in status) {
    await warnNotAdded(status.reason, context);
    return;
  }
  // No row means that no agent was found.
  if (!status.rows.some(({ state }) => state === 'missing')) {
    return;
  }
  if (!interactive) {
    await out.info(
      "New agent sessions are not taught this project's rules yet. Run `lif hooks install` to teach them.",
    );
    return;
  }
  const yes = await confirm(context, {
    default: true,
    message: "Teach new agent sessions this project's rules?",
  });
  if (!yes) {
    return;
  }
  const installed = await invoke(['hooks', 'install'], {});
  if (installed.status === 'failed') {
    await warnNotAdded(installed.form.message, context);
    return;
  }
  if (installed.status === 'completed') {
    await out.print(style.escape(installed.output.trimEnd()));
    // These lines carry their own marks, so they are written to stderr as they are.
    await out.draw(installed.messages, { render: (text) => style.escape(text) });
  }
};
