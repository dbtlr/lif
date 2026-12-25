import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';

import { processHandle } from '@loomcli/core';

import { boardWithWorktree, editConfig, runLif, temporaryDirectory } from './testing';

const host = processHandle();

const showJson = async (cwd: string, id: string) => {
  const mock = await runLif(cwd, ['show', id, '--format', 'json']);
  return JSON.parse(mock.stdout.text);
};

describe('lif add', () => {
  test('creates a task in the initial state and says its ID', async () => {
    const { primary } = await boardWithWorktree();

    const mock = await runLif(primary, ['add', '  Write the store  ']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toBe('Created lif-1\n');
    expect(await showJson(primary, 'lif-1')).toMatchObject({
      body: '',
      kind: 'open',
      state: 'todo',
      title: 'Write the store',
    });
  });

  test('takes the initial state from the config', async () => {
    const { primary } = await boardWithWorktree();
    await editConfig(primary, (text) => text.replace('initial: todo', 'initial: doing'));

    await runLif(primary, ['add', 'First']);

    expect(await showJson(primary, '1')).toMatchObject({ kind: 'active', state: 'doing' });
  });

  test('numbers tasks in turn and places each at the end of the order', async () => {
    const { primary } = await boardWithWorktree();

    await runLif(primary, ['add', 'First']);
    const second = await runLif(primary, ['add', 'Second', '--format', 'json']);

    expect(JSON.parse(second.stdout.text)).toEqual({
      body: '',
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
      group: null,
      id: 'lif-2',
      kind: 'open',
      number: 2,
      position: 2,
      state: 'todo',
      tags: [],
      title: 'Second',
    });
  });

  test('stores the tags of --tag with the task', async () => {
    const { primary } = await boardWithWorktree();

    const mock = await runLif(primary, ['add', 'First', '--tag', 'p1', '--tag', 'bug']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stderr.text).toBe('');
    expect(await showJson(primary, '1')).toMatchObject({ tags: ['bug', 'p1'] });
  });

  test('refuses a --tag value that is not a tag, and creates nothing', async () => {
    const { primary } = await boardWithWorktree();

    const mock = await runLif(primary, ['add', 'First', '--tag', 'ok', '--tag', 'a,b']);
    const listed = await runLif(primary, ['list', '--all', '--format', 'json']);

    expect(mock.exitCode).toBe(2);
    expect(mock.stderr.text).toContain('A tag is 1 to 64 characters');
    expect(JSON.parse(listed.stdout.text)).toEqual([]);
  });

  test('takes the body from the option, or from stdin with "-"', async () => {
    const { primary } = await boardWithWorktree();

    await runLif(primary, ['add', 'First', '--body', 'Inline.']);
    await runLif(primary, ['add', 'Second', '--body', '-'], { stdin: 'Line one\nLine two\n' });

    expect(await showJson(primary, '1')).toMatchObject({ body: 'Inline.' });
    expect(await showJson(primary, '2')).toMatchObject({ body: 'Line one\nLine two\n' });
  });

  test('creates the task in the initial state of the config as it is once the body on stdin has ended', async () => {
    const { primary, root } = await boardWithWorktree();
    const child = host.spawn(
      process.execPath,
      [join(import.meta.dir, 'main.ts'), 'add', 'Piped', '--body', '-'],
      {
        cwd: primary,
        env: {
          GIT_CEILING_DIRECTORIES: root,
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
          PATH: host.env.PATH,
        },
        stdin: 'pipe',
      },
    );
    // Long enough for the command to start and wait on its stdin.
    await Bun.sleep(1000);
    await editConfig(primary, (config) => config.replace('initial: todo', 'initial: doing'));
    await child.stdin?.write('The body.');
    await child.stdin?.end();

    expect(await child.exited).toMatchObject({ code: 0, kind: 'exited' });
    expect(await showJson(primary, '1')).toMatchObject({ body: 'The body.', state: 'doing' });
  }, 20_000);

  test('refuses a body on stdin that is not UTF-8, and creates nothing', async () => {
    const { primary } = await boardWithWorktree();

    // "café" in Latin-1.
    const mock = await runLif(primary, ['add', 'First', '--body', '-'], {
      stdin: new Uint8Array([99, 97, 102, 233]),
    });
    const listed = await runLif(primary, ['list', '--all', '--format', 'json']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('not valid UTF-8');
    expect(JSON.parse(listed.stdout.text)).toEqual([]);
  });

  test('refuses "--body -" when stdin is a terminal', async () => {
    const { primary } = await boardWithWorktree();

    const mock = await runLif(primary, ['add', 'First', '--body', '-'], {
      terminal: { columns: 80, keys: [], rows: 24 },
    });

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('stdin is a terminal');
  });

  test.each([
    ['   ', 'Expected a title that is not empty.'],
    ['one\ntwo', 'Expected a title of one line.'],
  ])('refuses the title %j', async (title, message) => {
    const { primary } = await boardWithWorktree();

    const mock = await runLif(primary, ['add', title]);

    expect(mock.exitCode).toBe(2);
    expect(mock.stderr.text).toContain(message);
  });

  test('refuses to run without a board', async () => {
    const mock = await runLif(await temporaryDirectory(), ['add', 'First']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('`lif init`');
  });

  // Real processes, so that they contend for the database as separate agents do.
  test('succeeds in every one of many processes that start on a new board', async () => {
    const { linked, primary, root } = await boardWithWorktree();
    const main = join(import.meta.dir, 'main.ts');

    const exits = await Promise.all(
      Array.from(
        { length: 8 },
        (_, index) =>
          host.spawn(process.execPath, [main, 'add', `Task ${index}`], {
            cwd: index % 2 === 0 ? primary : linked,
            env: {
              GIT_CEILING_DIRECTORIES: root,
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
              PATH: host.env.PATH,
            },
          }).exited,
      ),
    );

    expect(
      exits.map((exit) => (exit.kind === 'exited' ? [exit.code, exit.stderr.text] : exit.kind)),
    ).toEqual(exits.map(() => [0, '']));

    const listed = await runLif(primary, ['list', '--format', 'json']);
    const numbers = JSON.parse(listed.stdout.text).map((task: { number: number }) => task.number);

    expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  }, 30_000);
});
