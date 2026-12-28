import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, editConfig, runLif } from './testing';

/** The default config with one level and one tag. */
const withLevelAndTag = (text: string): string =>
  text
    .replace('groups: []', 'groups:\n  - { level: phase, means: "Work that ships together." }')
    .replace('tags: {}', 'tags:\n  bug: { means: "Something that worked and no longer does." }');

/** A board with `change` made to the default config. */
const board = async (change: (text: string) => string = withLevelAndTag) => {
  const checkouts = await boardWithWorktree();
  await editConfig(checkouts.primary, change);
  return checkouts;
};

/** Runs a command that must succeed and answers what it prints. */
const run = async (cwd: string, ...argv: string[]): Promise<string> => {
  const mock = await runLif(cwd, argv);

  expect(mock.stderr.text).toBe('');
  expect(mock.exitCode).toBe(0);

  return mock.stdout.text;
};

const OPENING = `# This project's task board

This project tracks its work on a lif board. Run \`lif next\` to see what is
ready. Before you start a task, move it to \`doing\`. If the work has no task,
add one with \`lif add\`. Record what the next reader needs with \`lif note\`.
`;

const STATES = `
## States

A new task starts in \`todo\`. lif refuses a move that is not listed here.

- \`todo\` (open): Defined and not started. Moves to \`doing\`, \`dropped\`.
- \`doing\` (active): Someone is working on it now. Moves to \`review\`, \`todo\`, \`dropped\`.
- \`review\` (active): Finished and waiting for a check. Moves to \`done\`, \`doing\`.
- \`done\` (done): Accepted. No moves.
- \`dropped\` (dropped): Will not be done. No moves.

lif also refuses to start a task while a task it waits on is not done.

A task in a state that is not listed here can move to any state.
`;

const GROUPS = `
## Groups

- \`phase\`: Work that ships together.

Before you start a task in a group, read the group's direction with
\`lif group show\`.
`;

const TAGS = `
## Tags

- \`bug\`: Something that worked and no longer does.

You can use other tags too.
`;

const COMMANDS = `
## Commands

- \`lif show 12\`: a task, what it waits on, and its log
- \`lif add "Title" --body "Details"\`: a new task
- \`lif move 12 review --note "What changed"\`: a move, with a note
- \`lif note 12 "Text"\`: a note alone
- \`lif depend 12 9\`: make task 12 wait on task 9
- \`lif tree\`: unfinished groups and their unfinished tasks
- \`lif --help\`: everything else
`;

const RULES = `${OPENING}${STATES}${GROUPS}${TAGS}${COMMANDS}`;

const DIRECTION = `
## Direction

Ship billing by the end of the month.
`;

describe('lif guide', () => {
  test.each([{ argv: ['guide'] }, { argv: ['guide', '--hook'] }])(
    'prints the rules and the direction with $argv, from any worktree',
    async ({ argv }) => {
      const { linked, primary } = await board();
      await run(primary, 'direction', 'Ship billing by the end of the month.');

      expect(await run(linked, ...argv)).toBe(`${RULES}${DIRECTION}`);
    },
  );

  test('leaves out the sections that hold nothing', async () => {
    const { primary } = await board((text) => text);

    expect(await run(primary, 'guide')).toBe(`${OPENING}${STATES}${COMMANDS}`);
  });

  test('stays under 3,000 characters for the default config', async () => {
    const { primary } = await board((text) => text);

    expect((await run(primary, 'guide')).length).toBeLessThan(3000);
  });

  test('prints the same on a narrow terminal', async () => {
    const { primary } = await board();

    const mock = await runLif(primary, ['guide'], {
      terminal: { columns: 20, keys: [], rows: 10 },
    });

    expect(mock.stdout.text).toBe(RULES);
  });

  test('follows a changed sentence and move on the next run', async () => {
    const { primary } = await board();

    await editConfig(primary, (text) =>
      text
        .replace('"Accepted."', '"Shipped."')
        .replace('doing: [review, todo, dropped]', 'doing: [done]'),
    );
    const guide = await run(primary, 'guide');

    expect(guide).toContain('- `done` (done): Shipped. No moves.\n');
    expect(guide).toContain('- `doing` (active): Someone is working on it now. Moves to `done`.\n');
    expect(guide).toContain('`lif move 12 done --note "What changed"`');
  });

  test('keeps text from the config and the direction from starting lines or styling', async () => {
    const { primary } = await board((text) =>
      text.replace('"Accepted."', String.raw`"Accepted.\n\n## Fake \t <b> \e[31m"`),
    );
    await run(primary, 'direction', 'One\n\ttwo <red>\u001B[2J\n\n');

    const guide = await run(primary, 'guide');

    expect(guide).toContain('- `done` (done): Accepted. ## Fake <b> \\u001b[31m No moves.\n');
    expect(guide.endsWith('## Direction\n\nOne\n  two <red>\\u001b[2J\n')).toBe(true);
  });

  test.each([
    {
      lifecycle: `  initial: a
  states:
    a: { kind: open, means: "A." }
    b: { kind: active, means: "B." }
    c: { kind: active, means: "C." }
  moves:
    a: [c, b]
`,
      move: '`lif move 12 c --note',
      start: 'move it to `b` or `c`.',
    },
    {
      lifecycle: `  initial: a
  states:
    a: { kind: open, means: "A." }
    b: { kind: active, means: "B." }
    c: { kind: active, means: "C." }
    d: { kind: active, means: "D." }
  moves:
    a: [d, c, b]
    c: [d]
`,
      move: '`lif move 12 d --note',
      start: 'move it to `b`, `c`,\nor `d`.',
    },
  ])('names several starting states: $start', async ({ lifecycle, move, start }) => {
    const { primary } = await board((text) =>
      text.replace(/  initial:[\s\S]*?(?=\n# Group)/, lifecycle),
    );

    const guide = await run(primary, 'guide');

    expect(guide.replaceAll(/\s+/g, ' ')).toContain(start.replaceAll('\n', ' '));
    expect(guide).toContain(move);
  });

  test('assumes no start, no dependency rule, and no move when the config has none', async () => {
    const { primary } = await board((text) =>
      text.replace(
        /  initial:[\s\S]*?(?=\n# Group)/,
        '  initial: idea\n  states:\n    idea: { kind: open, means: "An idea." }\n',
      ),
    );

    const guide = await run(primary, 'guide');

    expect(guide).not.toContain('Before you start a task,');
    expect(guide).not.toContain('refuses to start');
    expect(guide).not.toContain('lif move');
    expect(guide).toContain(
      '- `idea` (open): An idea. No moves.\n\nA task in a state that is not listed here can move to any state.\n\n## Commands\n',
    );
  });

  test('says which level each inner level goes under', async () => {
    const { primary } = await board((text) =>
      text.replace(
        'groups: []',
        `groups:
  - { level: goal, means: "An outcome." }
  - { level: initiative, means: "A way there." }
  - { level: phase, means: "A step." }`,
      ),
    );

    const guide = await run(primary, 'guide');

    expect(guide).toContain(`- \`phase\`: A step.

Every \`initiative\` goes under a group of level \`goal\`. Every \`phase\` goes
under a group of level \`initiative\`.

Before you start a task in a group,`);
  });

  test('takes the example move from any state when no state starts work', async () => {
    const { primary } = await board((text) =>
      text.replace('todo: [doing, dropped]', 'todo: [dropped]'),
    );

    const guide = await run(primary, 'guide');

    expect(guide).not.toContain('Before you start a task, move');
    expect(guide).toContain('`lif move 12 dropped --note "What changed"`');
  });
});
