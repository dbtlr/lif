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
