/** What is wrong with the installation around a board: git, the database's place, and the hook. */
import { dirname } from 'node:path';

import type { ActionContext } from '@loomcli/core';

import {
  CONFIG_FILE,
  configFile,
  hiddenFromGit,
  ignoreFile,
  isIgnoreFileLink,
  isLinkSeenByGit,
  setAsideIgnoreFiles,
  trackedByGit,
} from './board';
import type { BoardHost, FoundBoard } from './board';
import type { Config } from './config';
import { shown } from './findings';
import type { Finding } from './findings';
import { HOOK_LIMIT, hookGuide } from './guide-text';
import { hookStatus } from './hook-offer';
import type { HookRow } from './hook-offer';
import { commandOr, gitCommand, hideLink, linkCheckout, sentence } from './refusals';
import { shellWord } from './shell';

const visibleLink = async (host: BoardHost, board: FoundBoard): Promise<Finding[]> =>
  (await isLinkSeenByGit(host, board))
    ? [
        {
          code: 'visible-to-git',
          fix: shown(hideLink(board)),
          message: `Git can see ${shown(board.directory)}, which is a symbolic link, because its ignore rules do not cover the link.`,
        },
      ]
    : [];

const visibleToGit = async (host: BoardHost, board: FoundBoard): Promise<Finding[]> => {
  // The name the config is first written under, which the rules must cover too.
  const temporary = `${CONFIG_FILE}.${crypto.randomUUID()}`;
  if ((await hiddenFromGit(host, board, temporary)) !== false) {
    return [];
  }
  const file = shown(ignoreFile(board));
  return [
    {
      code: 'visible-to-git',
      fix: (await isIgnoreFileLink(board))
        ? `Replace the symbolic link ${file}, which git does not read, with a file that holds only *.`
        : `Add a last line that holds only * to ${file}.`,
      message: `Git can see the board's files in ${shown(board.directory)}, because its ignore rules do not cover them.`,
    },
  ];
};

const tracked = async (host: BoardHost, board: FoundBoard): Promise<Finding[]> => {
  const found = await trackedByGit(host, board);
  if (found === undefined) {
    return [];
  }
  const { checkout, files, gitDirectory, roots } = found;
  // Git does not find this repository from inside such a checkout, so it is told where it is.
  const repository =
    board.checkoutFault?.kind === 'unlinked'
      ? ` --git-dir ${shellWord(gitDirectory)} --work-tree ${shellWord(checkout)}`
      : '';
  // Without `-f`, git keeps a staged version that is nowhere else, and says so. `--sparse` covers a
  // sparse checkout that leaves the board directory out. `--literal-pathspecs` keeps git from reading
  // a folder's name as a pattern, and so from untracking another file.
  const command = gitCommand(
    host,
    `-C ${shellWord(checkout)}${repository} --literal-pathspecs rm -r --cached --sparse -- ${roots.map(shellWord).join(' ')}`,
  );
  const advice = commandOr(
    [checkout, gitDirectory, ...roots],
    command,
    `in ${shown(checkout)}, run \`${gitCommand(host, '--literal-pathspecs rm -r --cached --sparse')}\` on the board directory`,
  );
  return [
    {
      code: 'tracked-by-git',
      fix: `${sentence(advice)}, which keeps them on disk. If git refuses because a staged version differs, save what you need from it, then run the command again with \`-f\`.`,
      message: `Git already tracks these files of the board: ${files.map(shown).join(', ')}.`,
    },
  ];
};

/** The faults of what git can see of the board. Outside git there is none. */
export const gitFaults = async (host: BoardHost, board: FoundBoard): Promise<Finding[]> => [
  ...(await visibleLink(host, board)),
  ...(await visibleToGit(host, board)),
  ...(await tracked(host, board)),
];

const AGENT_NAMES: Readonly<Record<string, string>> = { claude: 'Claude Code', codex: 'Codex' };

const stateAdvice = ({ agent, file, state }: HookRow): Finding[] => {
  const name = AGENT_NAMES[agent] ?? shown(agent);
  const install = '`lif hooks install`';
  if (state === 'missing') {
    return [
      {
        code: 'hook-missing',
        fix: `Run ${install}.`,
        message: `${name} has no lif hook, so new sessions are not taught this project's rules.`,
      },
    ];
  }
  if (state === 'stale') {
    return [
      {
        code: 'hook-outdated',
        fix: `Run ${install} to bring it up to date.`,
        message: `${name} has an outdated lif hook.`,
      },
    ];
  }
  if (state === 'modified') {
    return [
      {
        code: 'hook-modified',
        fix: `Remove it from ${shown(file)}, then run ${install}.`,
        message: `The lif hook of ${name} was edited by hand, so lif leaves it as it is.`,
      },
    ];
  }
  return [];
};

const approvalAdvice = (rows: readonly HookRow[]): Finding[] =>
  rows.some(({ agent, state }) => agent === 'codex' && state !== 'missing')
    ? [
        {
          code: 'hook-approval',
          fix: 'If you have not, start `codex`, open `/hooks`, and approve it.',
          message:
            'Codex runs the lif hook only after you approve it once, and lif cannot check this.',
        },
      ]
    : [];

/**
 * The advice on the session-start hook. `approval` is the reminder for Codex, which the list gives
 * after the advice on the sizes.
 */
export const hookAdvice = async ({
  host,
  invoke,
}: Pick<ActionContext<unknown>, 'host' | 'invoke'>): Promise<{
  readonly states: Finding[];
  readonly approval: Finding[];
}> => {
  // The plugin refuses every `hooks` command there.
  const status = host.platform === 'win32' ? undefined : await hookStatus(invoke);
  if (status === undefined) {
    return { approval: [], states: [] };
  }
  if ('reason' in status) {
    const unknown = {
      code: 'hook-unknown',
      fix: shown(status.reason),
      message: 'lif cannot tell whether your agents have its hook.',
    };
    return { approval: [], states: [unknown] };
  }
  return {
    approval: approvalAdvice(status.rows),
    states: status.rows.flatMap((row) => stateAdvice(row)),
  };
};

/** The advice on a database that is left in the board directory. */
export const leftBehindAdvice = async (board: FoundBoard): Promise<Finding[]> => {
  if (
    board.database === board.databaseHome ||
    board.logAlone ||
    // `lif init` stops for it, and does not relocate the database.
    board.logBesideLink !== undefined
  ) {
    return [];
  }
  const code = 'database-left-behind';
  const where = `The board's database is still in ${shown(dirname(board.database))}`;
  if (board.checkoutFault?.kind === 'unlinked') {
    // Relocated, it would be out of reach of the checkout it was recorded in.
    const reason = await linkCheckout(board, board.checkoutFault.setting);
    return [{ code, fix: sentence(reason), message: `${where}, and lif cannot relocate it yet.` }];
  }
  return [
    {
      code,
      fix: 'Run `lif init` to relocate it.',
      message: `${where}, where a sandboxed agent in a linked worktree cannot write it.`,
    },
  ];
};

/** The advice on a guide that is too long for a hook to print whole. */
export const sizeAdvice = (
  board: FoundBoard,
  config: Config,
  direction: string | null,
): Finding[] => {
  const { isShortened, rulesPassLimit } = hookGuide(config, direction);
  const limit = HOOK_LIMIT.toLocaleString('en-US');
  if (rulesPassLimit) {
    return [
      {
        code: 'rules-too-long',
        fix: `Shorten the meanings in ${shown(configFile(board))}.`,
        message: `The rules alone pass ${limit} characters, so an agent can cut or lose part of the hook's output.`,
      },
    ];
  }
  return isShortened
    ? [
        {
          code: 'direction-shortened',
          fix: 'Give a shorter one with `lif direction TEXT`.',
          message: `The direction is shortened in the hook's output, which holds ${limit} characters.`,
        },
      ]
    : [];
};

export const leftoverAdvice = async (board: FoundBoard): Promise<Finding[]> => {
  const files = await setAsideIgnoreFiles(board);
  return files.map((file) => ({
    code: 'leftover-ignore-file',
    fix: `Move the rules worth keeping into ${shown(ignoreFile(board))}, above its last \`*\` line, and then delete the file.`,
    message: `An ignore file that a killed \`lif init\` set aside is still at ${shown(file)}.`,
  }));
};
