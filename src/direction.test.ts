import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, editConfig, runLif } from './testing';

const LEVELS = `groups:
  - { level: initiative, means: "An outcome." }
  - { level: phase, means: "A step toward it." }`;

/** A board with `g1` Launch and `g2` Billing in it. */
const board = async () => {
  const { primary } = await boardWithWorktree();
  await editConfig(primary, (text) => text.replace('groups: []', LEVELS));
  await runLif(primary, ['group', 'add', 'Launch', '--level', 'initiative']);
  await runLif(primary, ['group', 'add', 'Billing', '--level', 'phase', '--in', 'g1']);
  return primary;
};

/** Runs a command that must succeed and answers what it prints. */
const run = async (cwd: string, ...argv: string[]): Promise<string> => {
  const mock = await runLif(cwd, argv);

  expect(mock.stderr.text).toBe('');
  expect(mock.exitCode).toBe(0);

  return mock.stdout.text;
};

const answer = async (cwd: string, ...argv: string[]) =>
  JSON.parse(await run(cwd, ...argv, '--format', 'json'));

/** Runs a command that must be refused and answers what it says. */
const refusal = async (cwd: string, ...argv: string[]): Promise<string> => {
  const mock = await runLif(cwd, argv);

  expect(mock.exitCode).not.toBe(0);

  return mock.stderr.text;
};

describe('lif direction', () => {
  test.each([
    { id: null, target: [] },
    { id: 'lif-g2', target: ['g2'] },
    { id: 'lif-g2', target: ['lif-g2'] },
  ])('sets, replaces, and clears the direction of $target', async ({ id, target }) => {
    const cwd = await board();

    expect(await answer(cwd, 'direction', ...target)).toEqual({ direction: null, group: id });

    await run(cwd, 'direction', ...target, 'Ship it');

    expect(await run(cwd, 'direction', ...target)).toBe('Ship it\n');

    await run(cwd, 'direction', ...target, ' Refunds first. ');

    expect(await answer(cwd, 'direction', ...target)).toEqual({
      direction: ' Refunds first. ',
      group: id,
    });

    await run(cwd, 'direction', ...target, '--clear');

    expect(await answer(cwd, 'direction', ...target)).toEqual({ direction: null, group: id });
  });

  test('keeps the project and each group apart', async () => {
    const cwd = await board();

    await run(cwd, 'direction', 'Project');
    await run(cwd, 'direction', 'g1', 'One');

    expect(await answer(cwd, 'direction')).toMatchObject({ direction: 'Project' });
    expect(await answer(cwd, 'direction', 'g1')).toMatchObject({ direction: 'One' });
    expect(await answer(cwd, 'direction', 'g2')).toMatchObject({ direction: null });
  });

  test.each(['Line one\n\n  Line two', 'Line one\nLine two\n'])(
    'reads several lines back exactly as written: %j',
    async (text) => {
      const cwd = await board();

      await run(cwd, 'direction', text);

      expect(await answer(cwd, 'direction')).toMatchObject({ direction: text });
      expect(await run(cwd, 'direction')).toBe(text.endsWith('\n') ? text : `${text}\n`);
    },
  );

  test.each([[[]], [['g2']]])('reads the text from stdin with "-" for %j', async (target) => {
    const cwd = await board();

    await runLif(cwd, ['direction', ...target, '-'], { stdin: 'Piped\ntext\n' });

    expect(await answer(cwd, 'direction', ...target)).toMatchObject({
      direction: 'Piped\ntext\n',
    });
  });

  test('keeps a byte order mark at the start of piped text', async () => {
    const cwd = await board();
    const text = `${String.fromCodePoint(65_279)}Ship it\n`;

    await runLif(cwd, ['direction', '-'], { stdin: text });

    expect(await answer(cwd, 'direction')).toMatchObject({ direction: text });
  });

  test('refuses stdin that is not UTF-8 or is a terminal, and keeps the text', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'Kept');

    const bytes = await runLif(cwd, ['direction', '-'], {
      stdin: new Uint8Array([99, 97, 102, 233]),
    });
    const terminal = await runLif(cwd, ['direction', '-'], {
      terminal: { columns: 200, keys: [], rows: 24 },
    });

    expect(bytes.stderr.text).toContain('not valid UTF-8');
    expect(terminal.stderr.text).toContain('stdin is a terminal');
    expect(await run(cwd, 'direction')).toBe('Kept\n');
  });

  test.each(['', '  \n\t '])('refuses the empty text %j and names --clear', async (text) => {
    const cwd = await board();
    await run(cwd, 'direction', 'Kept');
    await run(cwd, 'direction', 'g2', 'Kept too');

    expect(await refusal(cwd, 'direction', text)).toContain('lif direction --clear');
    expect(await refusal(cwd, 'direction', 'g2', text)).toContain('lif direction lif-g2 --clear');
    expect(await run(cwd, 'direction')).toBe('Kept\n');
    expect(await run(cwd, 'direction', 'g2')).toBe('Kept too\n');
  });

  test('says when there is no direction to print or to clear', async () => {
    const cwd = await board();

    expect(await run(cwd, 'direction')).toBe('The project has no direction.\n');
    expect(await run(cwd, 'direction', '--clear')).toBe(
      'The project has no direction. Nothing changed.\n',
    );
    expect(await run(cwd, 'direction', 'g2', '--clear')).toBe(
      'lif-g2 has no direction. Nothing changed.\n',
    );
  });

  test('says what it changed', async () => {
    const cwd = await board();

    expect(await run(cwd, 'direction', 'Ship')).toBe('Set the direction of the project\n');
    expect(await run(cwd, 'direction', 'g2', '--clear')).toContain('Nothing changed');
    expect(await run(cwd, 'direction', '--clear')).toBe('Cleared the direction of the project\n');
  });

  test('refuses --clear with a text, a group it does not have, and a text in its place', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'Kept');

    expect(await refusal(cwd, 'direction', 'g2', 'New', '--clear')).toContain('--clear');
    // What is named with --clear is meant as a group. To leave it out would clear the project's.
    expect(await refusal(cwd, 'direction', 'Billing', '--clear')).toContain('not a group ID');
    expect(await refusal(cwd, 'direction', '-', '--clear')).toContain('not a group ID');
    expect(await refusal(cwd, 'direction', 'g9')).toContain('No group lif-g9');
    expect(await refusal(cwd, 'direction', 'g9', 'New')).toContain('No group lif-g9');
    expect(await refusal(cwd, 'direction', 'g9', '--clear')).toContain('No group lif-g9');
    expect(await refusal(cwd, 'direction', 'Billing', 'New')).toContain('not a group ID');
    expect(await refusal(cwd, 'direction', 'g1', 'New', 'more')).not.toBe('');
    expect(await run(cwd, 'direction')).toBe('Kept\n');
  });

  test.each(['g99999999999999999999999', 'lif-g99999999999999999999999'])(
    'refuses the group ID %s, whose number is too large, and keeps the text',
    async (id) => {
      const cwd = await board();
      await run(cwd, 'direction', 'Kept');

      expect(await refusal(cwd, 'direction', id)).toContain(`"${id}" is not a group ID`);
      expect(await run(cwd, 'direction')).toBe('Kept\n');
    },
  );

  test('takes a text that only starts like a group ID as the text', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'g99999999999999999999999 is a large number');

    expect(await run(cwd, 'direction')).toBe('g99999999999999999999999 is a large number\n');
  });

  test('refuses a group ID from before the prefix was edited, and keeps the text', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'Kept');
    await editConfig(cwd, (text) => text.replace('prefix: lif', 'prefix: web'));

    expect(await refusal(cwd, 'direction', 'lif-g1')).toContain('Write it as web-g12');
    expect(await run(cwd, 'direction')).toBe('Kept\n');

    await runLif(cwd, ['direction', '-'], { stdin: 'lif-g1' });

    expect(await run(cwd, 'direction')).toBe('lif-g1\n');
  });

  test.each(['lif-1', '1', 'lif-99', '99'])(
    'refuses the task ID %s in place of the text, and keeps the text',
    async (id) => {
      const cwd = await board();
      await run(cwd, 'add', 'Refund API');
      await run(cwd, 'direction', 'Kept');

      const said = await refusal(cwd, 'direction', id);

      expect(said).toContain(`${id} names a task`);
      expect(said).toContain('lif-g2');
      expect(await run(cwd, 'direction')).toBe('Kept\n');
    },
  );

  test('takes a task ID as the text from stdin', async () => {
    const cwd = await board();

    await runLif(cwd, ['direction', '-'], { stdin: 'lif-1' });

    expect(await run(cwd, 'direction')).toBe('lif-1\n');
  });

  test.each(['covid-19', 'web-1', 'lif-1 first', '1.5', 'lif-x1'])(
    'takes %s, which is no task ID here, as the text',
    async (text) => {
      const cwd = await board();

      await run(cwd, 'direction', text);

      expect(await run(cwd, 'direction')).toBe(`${text}\n`);
    },
  );

  test('asks for a group ID when a task ID is given with a text or --clear', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'Kept');

    expect(await refusal(cwd, 'direction', 'lif-1', 'New')).toContain('not a group ID');
    expect(await refusal(cwd, 'direction', 'lif-1', '--clear')).toContain('not a group ID');
    expect(await run(cwd, 'direction')).toBe('Kept\n');
  });

  test('goes with its group when the group is removed', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'g2', 'Gone soon');

    await run(cwd, 'group', 'remove', 'g2');
    await run(cwd, 'group', 'add', 'Again', '--level', 'phase', '--in', 'g1');

    expect(await refusal(cwd, 'direction', 'g2')).toContain('No group lif-g2');
    expect(await answer(cwd, 'direction', 'g3')).toMatchObject({ direction: null });
  });
});

describe('a group’s direction', () => {
  test('shows its first line with text in the tree, under the group', async () => {
    const cwd = await board();
    await run(cwd, 'add', 'Refund API', '--group', 'g2');
    await run(cwd, 'direction', 'g2', '\n  \nRefunds block the launch.\nEmail can slip.');

    expect(await run(cwd, 'tree')).toBe(
      [
        'lif-g1  Launch (initiative)   1 open',
        '  lif-g2  Billing (phase)     1 open',
        '          > Refunds block the launch.',
        '    lif-1  todo  Refund API',
        '',
      ].join('\n'),
    );
  });

  test('is whole in the JSON of the tree and of the group, and in the record', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'g2', 'First.\nSecond.');

    expect(await answer(cwd, 'tree')).toMatchObject({
      groups: [{ direction: null, groups: [{ direction: 'First.\nSecond.' }] }],
    });
    expect(await answer(cwd, 'group', 'show', 'g2')).toMatchObject({
      direction: 'First.\nSecond.',
    });

    const shown = await run(cwd, 'group', 'show', 'g2');

    expect(shown).toContain('direction');
    expect(shown).toContain('Second.');
    expect(await run(cwd, 'group', 'show', 'g1')).not.toContain('direction');
  });

  test('cannot send a terminal sequence to a person', async () => {
    const cwd = await board();
    await run(cwd, 'direction', 'g1', 'Red \u001B[31malert');

    for (const argv of [['direction', 'g1'], ['tree'], ['group', 'show', 'g1']]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One run at a time on one board.
      expect(await run(cwd, ...argv)).not.toContain('\u001B');
    }
  });
});
