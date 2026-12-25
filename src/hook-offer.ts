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

/**
 * Whether a row of `lif hooks status` is for an agent on this machine that lacks the hook. The
 * plugin also reports an agent that is gone, when lif added the hook to it earlier.
 */
const lacksHook = async (row: unknown): Promise<boolean> =>
  typeof row === 'object' &&
  row !== null &&
  'state' in row &&
  row.state === 'missing' &&
  'file' in row &&
  typeof row.file === 'string' &&
  (await isDirectory(dirname(row.file)));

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
  const status = await invoke(['hooks', 'status'], {}, { view: 'json' });
  if (status.status === 'failed') {
    await warnNotAdded(status.form.message, context);
    return;
  }
  if (status.status === 'cancelled') {
    return;
  }
  // No row means that no agent was found.
  const rows: unknown = JSON.parse(status.output);
  const lacking = await Promise.all(Array.isArray(rows) ? rows.map(lacksHook) : []);
  if (!lacking.includes(true)) {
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
