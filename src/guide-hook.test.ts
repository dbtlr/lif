import { describe, expect, test } from 'bun:test';
import { chmod, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { defaultConfig, parseConfig } from './config';
import { HOOK_LIMIT, hookGuide } from './guide-text';
import {
  boardBelowRepository,
  boardLeftBehind,
  boardWithWorktree,
  editConfig,
  onTerminal,
  PATH,
  plantGit,
  runGit,
  runLif,
  secondDatabase,
  snapshot,
  temporaryDirectory,
} from './testing';

const NOTICE = 'The direction continues. Run `lif direction` to read all of it.';

/** Runs the hook, which always succeeds and writes nothing on stderr. */
const hook = async (cwd: string, fields: Parameters<typeof runLif>[2] = {}): Promise<string> => {
  const mock = await runLif(cwd, ['guide', '--hook'], fields);

  expect(mock.stderr.text).toBe('');
  expect(mock.exitCode).toBe(0);

  return mock.stdout.text;
};

const board = async () => {
  const { primary } = await boardWithWorktree();
  return primary;
};

const explanation = (problem: string, detail: string): string =>
  `This project tracks its work on a lif board, but lif ${problem}, so lif commands will not work yet.\n\n${detail}\n\nTell the user, and do not guess at the rules.\n`;

describe('a long direction', () => {
  test('is cut to the limit, with a line that says it continues', async () => {
    const cwd = await board();
    const rules = await hook(cwd);
    await runLif(cwd, ['direction', 'x'.repeat(10_000)]);
    const around = `${rules}\n## Direction\n\n\n\n${NOTICE}\n`;
    const fill = 'x'.repeat(8000 - around.length);

    const text = await hook(cwd);

    expect(text).toBe(`${rules}\n## Direction\n\n${fill}\n\n${NOTICE}\n`);
    expect(text).toHaveLength(8000);
  });

  test('is printed whole without --hook', async () => {
    const cwd = await board();
    await runLif(cwd, ['direction', 'x'.repeat(10_000)]);

    const mock = await runLif(cwd, ['guide']);

    expect(mock.stdout.text).toEndWith(`\n## Direction\n\n${'x'.repeat(10_000)}\n`);
  });

  test('is cut between words', async () => {
    const cwd = await board();
    await runLif(cwd, ['direction', 'word '.repeat(3000)]);

    const text = await hook(cwd);

    expect(text).toEndWith(`word word\n\n${NOTICE}\n`);
    expect(text.length).toBeLessThanOrEqual(8000);
    expect(text.length).toBeGreaterThan(7990);
  });

  test.each(['', 'x'])('is never cut inside a surrogate pair, after "%s"', async (start) => {
    const cwd = await board();
    await runLif(cwd, ['direction', `${start}${'😀'.repeat(5000)}`]);

    const text = await hook(cwd);

    expect(text.isWellFormed()).toBe(true);
    expect(text).toEndWith(`😀\n\n${NOTICE}\n`);
    expect(text.length).toBeLessThanOrEqual(8000);
  });

  test('leaves every rule when the rules alone pass the limit', async () => {
    const cwd = await board();
    const long = 'm'.repeat(9000);
    await editConfig(cwd, (text) => text.replace('"Accepted."', `"${long}"`));
    const rules = await hook(cwd);
    await runLif(cwd, ['direction', 'Ship it']);

    expect(rules).toContain(long);
    expect(await hook(cwd)).toBe(`${rules}\n## Direction\n\n${NOTICE}\n`);
  });

  test('is never left out in silence when the rules leave no room for the notice', async () => {
    const cwd = await board();
    const rules = await hook(cwd);
    const long = 'm'.repeat(HOOK_LIMIT - rules.length);
    await editConfig(cwd, (text) => text.replace('"Accepted."', `"Accepted.${long}"`));
    await runLif(cwd, ['direction', 'Ship it']);

    const text = await hook(cwd);

    expect(text).toContain(long);
    expect(text).toEndWith(`\n## Direction\n\n${NOTICE}\n`);
  });

  test('is reported by the function that shortens it', async () => {
    const parsed = parseConfig(defaultConfig('lif'));
    if (!('config' in parsed)) {
      throw new Error('The default config did not parse.');
    }
    const { config } = parsed;

    expect(hookGuide(config, 'Ship it')).toMatchObject({
      isShortened: false,
      rulesPassLimit: false,
    });
    expect(hookGuide(config, 'x'.repeat(HOOK_LIMIT))).toMatchObject({
      isShortened: true,
      rulesPassLimit: false,
    });
  });
});

describe('a board that cannot be used', () => {
  test('gives each fault of its config with the file and line', async () => {
    const cwd = await board();
    await editConfig(cwd, (text) => text.replace('review: { kind: active, ', 'review: { '));
    const file = join(cwd, '.lif', 'config.yaml');

    expect(await hook(cwd)).toBe(
      explanation(
        'cannot read its config',
        `${file}, line 9: State "review" has no kind. Set "kind" to one of: open, active, done, dropped.`,
      ),
    );
  });

  test('lists the faults that fit and counts the rest', async () => {
    const cwd = await board();
    const unknown = Array.from({ length: 500 }, (_, index) => `k${index}: 1\n`).join('');
    await editConfig(cwd, (text) => `${text}${unknown}`);

    const text = await hook(cwd);
    const listed = text.split('\n').filter((line) => line.includes(', line ')).length;

    expect(text.length).toBeLessThanOrEqual(8000);
    expect(text).toContain(`\nAnd ${500 - listed} more faults.\n\nTell the user`);
  });

  test('says that the config is missing', async () => {
    const cwd = await board();
    await runLif(cwd, ['list']);
    await rm(join(cwd, '.lif', 'config.yaml'));

    const text = await hook(cwd);

    expect(text).toStartWith(
      'This project tracks its work on a lif board, but lif cannot read its config,',
    );
    expect(text).toContain('there is no config at');
  });

  test.each([
    ['is a link that leads nowhere', (file: string) => symlink('/nowhere/config.yaml', file)],
    ['is a directory', (file: string) => mkdir(file)],
  ])('says so when its config %s, before it has a database', async (_, replace) => {
    const cwd = await board();
    const file = join(cwd, '.lif', 'config.yaml');
    await rm(file);
    await replace(file);

    expect(await hook(cwd)).toContain('but lif cannot read its config,');
  });

  test('says so when its folder cannot be entered', async () => {
    const cwd = await temporaryDirectory();
    await runLif(cwd, ['init', '--prefix', 'lif']);
    await chmod(join(cwd, '.lif'), 0o000);

    const text = await hook(cwd);
    await chmod(join(cwd, '.lif'), 0o700);

    expect(text).toContain('but lif cannot read its config,');
  });

  test('says why its database cannot be used, and fails the command without --hook', async () => {
    const cwd = await board();
    await mkdir(join(cwd, '.git', 'lif'), { recursive: true });
    await writeFile(join(cwd, '.git', 'lif', 'lif.db'), 'not a database, '.repeat(100));

    const text = await hook(cwd);
    const failed = await runLif(cwd, ['guide']);

    expect(failed.exitCode).toBe(1);
    expect(text).toContain('but lif cannot use it,');
    expect(text).toContain(failed.stderr.text.replace(/^lif: /, '').trim());
  });

  test.each([{ own: false }, { own: true }])(
    'says that a board is below the top folder, when the repository has its own: $own',
    async ({ own }) => {
      const { inner, root } = await boardBelowRepository();
      if (own) {
        await runLif(root, ['init', '--prefix', 'top']);
      }

      const text = await hook(inner);
      const failed = await runLif(inner, ['guide']);

      expect(failed.exitCode).toBe(1);
      expect(text).toBe(
        explanation('cannot use it', failed.stderr.text.replace(/^lif: /, '').trimEnd()),
      );
    },
  );
});

test('the hook says that there are two databases, and both files stay as they are', async () => {
  const { primary } = await secondDatabase();
  const before = await snapshot(primary);

  const text = await hook(primary);
  const failed = await runLif(primary, ['guide']);

  expect(failed.exitCode).toBe(1);
  expect(text).toBe(
    explanation('cannot use it', failed.stderr.text.replace(/^lif: /, '').trimEnd()),
  );
  expect(await snapshot(primary)).toEqual(before);
});

describe('where there is no board', () => {
  test('prints nothing outside git, and fails without --hook', async () => {
    const cwd = await temporaryDirectory();

    expect(await hook(cwd)).toBe('');
    expect((await runLif(cwd, ['guide'])).exitCode).toBe(1);
  });

  test('prints nothing in a repository, and creates nothing', async () => {
    const cwd = await temporaryDirectory();
    await runGit(cwd, 'init', '-q');
    const before = await snapshot(cwd);

    expect(await hook(cwd)).toBe('');
    expect(await snapshot(cwd)).toEqual(before);
  });

  test('prints nothing for an empty board directory', async () => {
    const cwd = await temporaryDirectory();
    await mkdir(join(cwd, '.lif'));

    expect(await hook(cwd)).toBe('');
    expect(await snapshot(cwd)).toEqual([]);
  });

  test('prints nothing in a bare repository', async () => {
    const cwd = await temporaryDirectory();
    await runGit(cwd, 'init', '-q', '--bare');

    expect(await hook(cwd)).toBe('');
  });

  test('prints nothing when git is missing', async () => {
    const cwd = await board();

    expect(await hook(cwd, { programs: {} })).toBe('');
  });
});

test('the hook passes over a git of the project, and still prints the guide', async () => {
  const cwd = await board();
  const bin = join(cwd, 'node_modules', '.bin');
  await plantGit(bin);
  const guide = await hook(cwd);

  expect(await hook(cwd, { env: { PATH: `${bin}:${PATH}` } })).toBe(guide);
  expect(guide).not.toBe('');
});

test('the hook prints nothing when the project has the only git', async () => {
  const cwd = await board();
  const bin = join(cwd, 'node_modules', '.bin');
  await plantGit(bin);

  expect(await hook(cwd, { env: { PATH: bin } })).toBe('');
});

test('the hook uses a database left behind where it is, and says nothing about it', async () => {
  const { from, root, to } = await boardLeftBehind();
  await runLif(root, ['direction', 'Ship it']);

  const text = await hook(root, onTerminal());

  expect(text).toEndWith('## Direction\n\nShip it\n');
  expect(await Bun.file(from).exists()).toBe(true);
  expect(await Bun.file(to).exists()).toBe(false);
});
