import { describe, expect, test } from 'bun:test';

import { boardWithWorktree, runLif } from './testing';

describe('lif show', () => {
  test('prints the task as a record', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'Write the store', '--body', 'Use SQLite.']);

    const mock = await runLif(primary, ['show', 'lif-1']);

    expect(mock.exitCode).toBe(0);
    expect(mock.stdout.text).toMatch(
      /^id +lif-1\ntitle +Write the store\nstate +todo \(open\)\ncreated +\d{4}-\d\d-\d\dT.*Z\nbody +Use SQLite\.\n$/,
    );
  });

  test('prints the log after the record, oldest first', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'Work']);
    await runLif(primary, ['note', '1', 'First line\nSecond line']);
    await runLif(primary, ['move', '1', 'doing']);
    await runLif(primary, ['move', '1', 'review', '--note', 'Ready for a check.']);

    const mock = await runLif(primary, ['show', '1']);
    const json = await runLif(primary, ['show', '1', '--format', 'json']);

    const at = String.raw`\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z`;

    expect(mock.stdout.text).toMatch(
      new RegExp(
        `\nbody *\n\nlog\n  ${at}\n    First line\n    Second line\n  ${at}  todo -> doing\n  ${at}  doing -> review\n    Ready for a check\\.\n$`,
      ),
    );
    expect(JSON.parse(json.stdout.text).log).toEqual([
      { at: expect.any(String), from: null, note: 'First line\nSecond line', to: null },
      { at: expect.any(String), from: 'todo', note: null, to: 'doing' },
      { at: expect.any(String), from: 'doing', note: 'Ready for a check.', to: 'review' },
    ]);
  });

  test('escapes the control characters of a note', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'Work']);
    await runLif(primary, ['note', '1', 'red \u001B[31m and \u202E reversed']);

    const mock = await runLif(primary, ['show', '1'], {
      terminal: { columns: 80, keys: [], rows: 24 },
    });

    expect(mock.stdout.text).toContain(String.raw`red \u001b[31m and \u202e reversed`);
  });

  test('prints no log section for a task with no entries', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'Work']);

    const mock = await runLif(primary, ['show', '1']);
    const json = await runLif(primary, ['show', '1', '--format', 'json']);

    expect(mock.stdout.text).not.toContain('log');
    expect(JSON.parse(json.stdout.text).log).toEqual([]);
  });

  test('reads a task from any worktree, whichever added it', async () => {
    const { linked, primary } = await boardWithWorktree();
    await runLif(linked, ['add', 'From the worktree']);
    await runLif(primary, ['add', 'From the primary checkout']);

    const inPrimary = await runLif(primary, ['show', '1']);
    const inLinked = await runLif(linked, ['show', '2']);

    expect(inPrimary.stdout.text).toContain('From the worktree');
    expect(inLinked.stdout.text).toContain('From the primary checkout');
  });

  test('refuses an ID with no task, naming the ID', async () => {
    const { primary } = await boardWithWorktree();

    const mock = await runLif(primary, ['show', '9']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('No task lif-9 on this board.');
  });

  test('refuses an ID of another prefix, showing the form of an ID', async () => {
    const { primary } = await boardWithWorktree();

    const mock = await runLif(primary, ['show', 'app-1']);

    expect(mock.exitCode).toBe(1);
    expect(mock.stderr.text).toContain('"app-1" is not a task ID on this board.');
    expect(mock.stderr.text).toContain('lif-12');
  });

  test('prints control characters from a title and a body as text, on a terminal too', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'Safe \u001B[8mhidden\u001B[0m', '--body', '-'], {
      stdin: 'One \u001B]8;;http://example.invalid\u001B\\link\nTwo\tcolumns\n',
    });

    const piped = await runLif(primary, ['show', '1']);
    const onTerminal = await runLif(primary, ['show', '1'], {
      terminal: { columns: 100, rows: 30 },
    });

    for (const mock of [piped, onTerminal]) {
      expect(mock.stdout.text).not.toContain('\u001B[8m');
      expect(mock.stdout.text).not.toContain('\u001B]8');
      expect(mock.stdout.text).toContain(String.raw`Safe \u001b[8mhidden\u001b[0m`);
      expect(mock.stdout.text).toContain(
        String.raw`One \u001b]8;;http://example.invalid\u001b\link`,
      );
      expect(mock.stdout.text).toContain('Two  columns');
    }
  });
});

describe('the tags of a task', () => {
  test('show in the record after the state, sorted, and in JSON', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'First', '--tag', 'p1', '--tag', 'bug']);

    const text = await runLif(primary, ['show', '1']);
    const json = await runLif(primary, ['show', '1', '--format', 'json']);

    expect(text.stdout.text).toMatch(/^state +todo \(open\)\ntags +bug, p1$/m);
    expect(JSON.parse(json.stdout.text).tags).toEqual(['bug', 'p1']);
  });

  test('are left out of the record when there are none', async () => {
    const { primary } = await boardWithWorktree();
    await runLif(primary, ['add', 'First']);

    const text = await runLif(primary, ['show', '1']);
    const json = await runLif(primary, ['show', '1', '--format', 'json']);

    expect(text.stdout.text).not.toContain('tags');
    expect(JSON.parse(json.stdout.text).tags).toEqual([]);
  });
});
