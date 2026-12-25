import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { onTerminal, runLif, temporaryDirectory } from './testing';

/** A hook that someone else put in an agent's file, which lif must leave where it is. */
const OTHER = { hooks: [{ command: 'echo other', type: 'command' }], matcher: 'startup' };

const AGENTS = { claude: '.claude/settings.json', codex: '.codex/hooks.json' };
type Agent = keyof typeof AGENTS;

/** An agent's folder under `home`, and a file there that holds another hook. */
const addAgent = async (home: string, agent: Agent): Promise<void> => {
  const file = join(home, AGENTS[agent]);
  await mkdir(join(file, '..'));
  await writeFile(file, `${JSON.stringify({ hooks: { SessionStart: [OTHER] } }, null, 4)}\n`);
};

/** A home folder of its own with each agent named. */
const homeWith = async (...agents: Agent[]) => {
  const home = await temporaryDirectory();
  await Promise.all(agents.map((agent) => addAgent(home, agent)));
  return home;
};

const fileOf = (home: string, agent: Agent): Promise<string> =>
  readFile(join(home, AGENTS[agent]), 'utf8');

type Entry = {
  readonly matcher?: string;
  readonly hooks: readonly { readonly command: string }[];
};

/** The `SessionStart` entries of an agent's file. */
const entriesOf = async (home: string, agent: Agent): Promise<Entry[]> => {
  const settings: { hooks: { SessionStart: Entry[] } } = JSON.parse(await fileOf(home, agent));
  return settings.hooks.SessionStart;
};

const lif = async (home: string, argv: string[], fields: Parameters<typeof runLif>[2] = {}) =>
  runLif(await temporaryDirectory(), argv, { env: { HOME: home }, ...fields });

const states = async (home: string) => {
  const mock = await lif(home, ['hooks', 'status', '--format', 'json']);
  const rows: { agent: string; state: string }[] = JSON.parse(mock.stdout.text);
  return rows.map(({ agent, state }) => `${agent} ${state}`);
};

describe('lif hooks', () => {
  test('install adds one hook that runs guide --hook, beside the hooks already there', async () => {
    const home = await homeWith('claude', 'codex');

    const mock = await lif(home, ['hooks', 'install']);

    expect(mock.exitCode).toBe(0);

    const installed = await Promise.all(
      (['claude', 'codex'] as const).map((agent) => entriesOf(home, agent)),
    );
    for (const [other, ours, ...rest] of installed) {
      expect(rest).toEqual([]);
      expect(other).toEqual(OTHER);
      expect(ours?.matcher).toBe('startup|clear|compact');
      expect(ours?.hooks).toHaveLength(1);
      expect(ours?.hooks[0]?.command).toEndWith(' guide --hook');
    }
  });

  test('a second install changes nothing', async () => {
    const home = await homeWith('claude', 'codex');
    await lif(home, ['hooks', 'install']);
    const before = [await fileOf(home, 'claude'), await fileOf(home, 'codex')];

    const mock = await lif(home, ['hooks', 'install']);

    expect(mock.exitCode).toBe(0);
    expect([await fileOf(home, 'claude'), await fileOf(home, 'codex')]).toEqual(before);
  });

  test('status reports the hook before and after install, and after uninstall', async () => {
    const home = await homeWith('claude', 'codex');

    expect(await states(home)).toEqual(['claude missing', 'codex missing']);

    await lif(home, ['hooks', 'install']);

    expect(await states(home)).toEqual(['claude current', 'codex current']);

    const mock = await lif(home, ['hooks', 'uninstall']);

    expect(mock.exitCode).toBe(0);
    expect(await states(home)).toEqual(['claude missing', 'codex missing']);
    expect(await entriesOf(home, 'claude')).toEqual([OTHER]);
    expect(await entriesOf(home, 'codex')).toEqual([OTHER]);
  });
});

const QUESTION = "Teach new agent sessions this project's rules?";
const NOT_TAUGHT =
  "New agent sessions are not taught this project's rules yet. Run `lif hooks install` to teach them.";

/** Runs `lif init` in a new folder, and answers the mock and the folder. */
const init = async (home: string, fields: Parameters<typeof runLif>[2] = {}, ...args: string[]) => {
  const root = await temporaryDirectory();
  const mock = await runLif(root, ['init', '--prefix', 'demo', ...args], {
    env: { HOME: home },
    ...fields,
  });
  return { mock, root };
};

const hasBoard = async (root: string): Promise<boolean> =>
  (await stat(join(root, '.lif', 'config.yaml'))).isFile();

describe('lif init and the session-start hook', () => {
  test.each(['y\r', '\r'])('asks at a terminal, and installs on %j', async (keys) => {
    const home = await homeWith('claude', 'codex');

    const { mock } = await init(home, onTerminal(keys));

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toContain(QUESTION);
    expect(mock.stdout.text).toStartWith("Created the board's config at ");
    expect(mock.stdout.text).toContain(join(home, AGENTS.claude));
    expect(mock.stdout.text).toContain(join(home, AGENTS.codex));
    expect(mock.stderr.text).toContain(
      'Codex runs a new or changed hook only after you review it.',
    );
    // The plugin's lines keep their one mark each.
    expect(mock.stderr.text).not.toContain('ℹ ℹ');
    expect(await states(home)).toEqual(['claude current', 'codex current']);
  });

  test('changes no agent file on no, and says nothing more', async () => {
    const home = await homeWith('claude', 'codex');
    const before = [await fileOf(home, 'claude'), await fileOf(home, 'codex')];

    const { mock, root } = await init(home, onTerminal('n\r'));

    expect(mock.exitCode).toBe(0);
    expect(await hasBoard(root)).toBe(true);
    expect([await fileOf(home, 'claude'), await fileOf(home, 'codex')]).toEqual(before);
    expect(mock.stderr.text).not.toContain('lif hooks install');
  });

  test.each([
    ['without a terminal', {}, []],
    ['with --no-input', onTerminal(), ['--no-input']],
  ])('%s names the command and changes no agent file', async (_, fields, args) => {
    const home = await homeWith('claude', 'codex');
    const before = [await fileOf(home, 'claude'), await fileOf(home, 'codex')];

    const { mock } = await init(home, fields, ...args);

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toContain(NOT_TAUGHT);
    expect(mock.stderr.text).not.toContain(QUESTION);
    expect(mock.stdout.text).not.toContain('hook');
    expect([await fileOf(home, 'claude'), await fileOf(home, 'codex')]).toEqual(before);
  });

  test('asks when one agent of two lacks the hook', async () => {
    const home = await homeWith('claude', 'codex');
    await lif(home, ['hooks', 'install', '--agent', 'claude']);

    const { mock } = await init(home, onTerminal('\r'));

    expect(mock.stderr.text).toContain(QUESTION);
    expect(await states(home)).toEqual(['claude current', 'codex current']);
  });

  test.each([
    ['the hook is there', (home: string) => lif(home, ['hooks', 'install'])],
    [
      'the operator changed the hook',
      async (home: string) => {
        await lif(home, ['hooks', 'install']);
        const file = join(home, AGENTS.claude);
        await writeFile(file, (await fileOf(home, 'claude')).replace('--hook', '--hook --x'));
      },
    ],
  ])('says nothing about hooks when %s', async (_, arrange) => {
    const home = await homeWith('claude');
    await arrange(home);
    const before = await fileOf(home, 'claude');

    const { mock } = await init(home, onTerminal());

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
    expect(await fileOf(home, 'claude')).toBe(before);
  });

  test.each([
    ['at a terminal', onTerminal()],
    ['without one', {}],
  ])('says nothing %s on a machine with no agent', async (_, fields) => {
    const home = await homeWith();

    const { mock } = await init(home, fields);

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
  });

  test.each([
    ['at a terminal', onTerminal()],
    ['without one', {}],
  ])('says nothing %s when the agent it was installed for is gone', async (_, fields) => {
    const home = await homeWith('claude');
    await lif(home, ['hooks', 'install']);
    await rename(join(home, '.claude'), join(home, 'moved'));

    const { mock } = await init(home, fields);

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
  });

  test('offers nothing when the board is already there', async () => {
    const home = await homeWith('claude');
    const { root } = await init(home);

    const again = await runLif(root, ['init'], { env: { HOME: home }, ...onTerminal() });

    expect(again.stderr.text).toBe('');
    expect(await entriesOf(home, 'claude')).toEqual([OTHER]);
  });

  test.each([
    ['at a terminal', onTerminal()],
    ['without one', {}],
  ])('keeps the board and warns %s when the state cannot be read', async (_, fields) => {
    const home = await homeWith('claude');
    await writeFile(join(home, AGENTS.claude), '{ not json');

    const { mock, root } = await init(home, fields);

    expect(mock.exitCode).toBe(0);
    expect(await hasBoard(root)).toBe(true);
    expect(mock.stderr.text).toContain(`${join(home, AGENTS.claude)} is not valid JSON`);
    expect(mock.stderr.text).toContain('run `lif hooks install`');
    expect(mock.stderr.text).not.toContain(QUESTION);
    expect(await fileOf(home, 'claude')).toBe('{ not json');
  });

  test('keeps the board and warns when the install fails', async () => {
    const home = await homeWith('claude');
    const before = await fileOf(home, 'claude');
    await chmod(join(home, '.claude'), 0o500);

    const { mock, root } = await init(home, onTerminal('\r'));
    await chmod(join(home, '.claude'), 0o700);

    expect(mock.exitCode).toBe(0);
    expect(await hasBoard(root)).toBe(true);
    expect(mock.stderr.text).toContain(join(home, '.claude'));
    expect(mock.stderr.text).toContain('run `lif hooks install`');
    expect(await fileOf(home, 'claude')).toBe(before);
  });

  test('keeps the board when the question is cancelled', async () => {
    const home = await homeWith('claude');
    const before = await fileOf(home, 'claude');

    const { mock, root } = await init(home, onTerminal('\u0003'));

    expect(mock.stderr.text).toContain(QUESTION);
    expect(await hasBoard(root)).toBe(true);
    expect(await fileOf(home, 'claude')).toBe(before);
  });

  test('says nothing on Windows, where the plugin does not work', async () => {
    const home = await homeWith('claude');

    const { mock } = await init(home, { platform: 'win32' });

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
  });
});
