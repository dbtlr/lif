import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { join, relative } from 'node:path';

import { processHandle } from '@loomcli/core';
import { mockProcess } from '@loomcli/testing';

import { lif } from './application';
import { findGit } from './git-program';

const host = processHandle();

/**
 * A mock's `git` that runs the real one, cut off from the machine's git configuration and from any
 * repository that encloses the temporary directory.
 */
const git = async ({
  args,
  cwd,
  env,
}: {
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
}) => {
  const exit = await host.spawn(GIT, args, {
    cwd,
    env: {
      ...env,
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_AUTHOR_NAME: 't',
      GIT_CEILING_DIRECTORIES: host.tmpdir,
      GIT_COMMITTER_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      // Without this, a commit can leave maintenance running, which changes files that a test reads.
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_KEY_0: 'maintenance.auto',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_VALUE_0: 'false',
      PATH: host.env.PATH,
    },
  }).exited;
  if (exit.kind !== 'exited') {
    throw new Error('git did not run');
  }
  return { code: exit.code, stderr: exit.stderr.text, stdout: exit.stdout.text };
};

/** The `git` of this machine, by the absolute path that lif finds on the `PATH` of a test. */
export const GIT = (await findGit({ cwd: host.tmpdir, env: host.env })) ?? 'git';

/** The `PATH` a test's lif has unless the test names one. */
export const PATH = host.env.PATH ?? '';

export const programs = { [GIT]: git };

/** A mock process in `cwd` with this machine's `PATH` and temporary folder, whose child `git` is real. */
export const mockIn = (cwd: string, fields: Parameters<typeof mockProcess>[0] = {}) =>
  mockProcess({ cwd, programs, ...fields, env: { PATH, TMPDIR: host.tmpdir, ...fields.env } });

/** An executable `git` in `folder` that does nothing and fails, as a project could plant one. */
export const plantGit = async (folder: string): Promise<string> => {
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'git');
  await writeFile(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  return file;
};

/** Runs `git` in `cwd` and answers its stdout, failing the test when git fails. */
export const runGit = async (cwd: string, ...args: string[]): Promise<string> => {
  const answer = await git({ args, cwd, env: {} });
  if (answer.code !== 0) {
    throw new Error(answer.stderr);
  }
  return answer.stdout;
};

const temporary: string[] = [];

/**
 * Removes every temporary directory made since the last call. `src/testing.preload.ts` runs it
 * after each test in every file.
 */
export const removeTemporaryDirectories = async (): Promise<void> => {
  await Promise.all(
    temporary.splice(0).map((directory) => rm(directory, { force: true, recursive: true })),
  );
};

/** A new temporary directory in `parent` by its real path, removed when the test ends. */
export const temporaryDirectory = async (parent: string = host.tmpdir): Promise<string> => {
  const prefix = join(parent, 'lif-');
  const made = await mkdtemp(prefix);
  const directory = await realpath(made);
  temporary.push(directory);
  return directory;
};

/** A repository at `<root>/<name>` with one commit and a linked worktree at `<root>/linked`. */
export const repositoryWithWorktree = async (name = 'main') => {
  const root = await temporaryDirectory();
  const primary = join(root, name);
  const linked = join(root, 'linked');
  await runGit(root, 'init', '-q', primary);
  await runGit(primary, 'commit', '-q', '--allow-empty', '-m', 'init');
  await runGit(primary, 'worktree', 'add', '-q', linked);
  return { linked, primary, root };
};

/**
 * A primary checkout whose git directory is the separate folder `store/.git`, with one commit and a
 * linked worktree. The default name of the checkout needs quoting in a shell.
 */
export const separateGitDirectory = async (name = "it's here") => {
  const root = await temporaryDirectory();
  const primary = join(root, name);
  const linked = join(root, 'linked');
  const gitDirectory = join(root, 'store', '.git');
  await mkdir(join(root, 'store'));
  await runGit(root, 'init', '-q', `--separate-git-dir=${gitDirectory}`, primary);
  await runGit(primary, 'commit', '-q', '--allow-empty', '-m', 'init');
  await runGit(primary, 'worktree', 'add', '-q', linked);
  return { gitDirectory, linked, primary };
};

/** Every file under `directory` with its content and modification time, to show nothing changed. */
export const snapshot = async (directory: string): Promise<string[]> => {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  const files = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async (entry) => {
        const path = join(entry.parentPath, entry.name);
        const { mtimeMs } = await stat(path);
        const content = await readFile(path, 'base64');
        return `${relative(directory, path)} ${mtimeMs} ${content}`;
      }),
  );
  return files.toSorted();
};

/** Runs lif in `cwd` with `argv`, and answers the mock that recorded the run. */
export const runLif = async (
  cwd: string,
  argv: string[],
  fields: Parameters<typeof mockProcess>[0] = {},
) => {
  const mock = mockIn(cwd, { ...fields, argv });
  await lif.run({ process: mock });
  return mock;
};

/**
 * Runs the command that a message gives between backquotes and that starts with `start`, and fails
 * the test when the command fails. `env` is added to the environment of this process.
 */
export const runPrinted = async (
  cwd: string,
  message: string,
  start: string,
  env: Readonly<Record<string, string>> = {},
): Promise<void> => {
  const command = message.split('`').find((part) => part.startsWith(start));
  if (command === undefined) {
    throw new Error(`No command starts with ${start} in: ${message}`);
  }
  const ran = Bun.spawn(['/bin/sh', '-c', command], { cwd, env: { ...host.env, ...env } });
  if ((await ran.exited) !== 0) {
    throw new Error(`The command failed: ${command}`);
  }
};

/** Keeps a symbolic link at `.lif` in `checkout` out of git, with the rule that lif advises. */
export const ignoreBoardLink = (checkout: string): Promise<void> =>
  appendFile(join(checkout, '.git', 'info', 'exclude'), '/.lif\n');

/** The variables with which a shell points git at the repository in `checkout`. */
export const pointingGitAt = (checkout: string) => ({
  GIT_COMMON_DIR: join(checkout, '.git'),
  GIT_CONFIG: join(checkout, '.git', 'config'),
  GIT_DIR: join(checkout, '.git'),
  GIT_INDEX_FILE: join(checkout, '.git', 'index'),
  GIT_WORK_TREE: checkout,
});

/** A repository with a linked worktree and a board whose ID prefix is `lif`. */
export const boardWithWorktree = async () => {
  const checkouts = await repositoryWithWorktree();
  await runLif(checkouts.primary, ['init', '--prefix', 'lif']);
  return checkouts;
};

/**
 * A board with one task, made outside git in a folder that then became a repository, so its
 * database is left behind in `.lif/`.
 */
export const boardLeftBehind = async () => {
  const root = await temporaryDirectory();
  await runLif(root, ['init', '--prefix', 'lif']);
  await runLif(root, ['add', 'Made outside git']);
  await runGit(root, 'init', '-q');
  const from = join(root, '.lif', 'lif.db');
  const to = join(root, '.git', 'lif', 'lif.db');
  return { from, marker: join(root, '.lif', 'keep-database-here'), root, to };
};

/**
 * A board with one task, made outside git in `<root>/inner`, where `root` then became a repository
 * without a board.
 */
export const boardBelowRepository = async () => {
  const root = await temporaryDirectory();
  const inner = join(root, 'inner');
  await mkdir(inner);
  await runLif(inner, ['init', '--prefix', 'app']);
  await runLif(inner, ['add', 'Made outside git']);
  await runGit(root, 'init', '-q');
  return { inner, root };
};

/** The titles of the tasks that lif lists in `cwd`. */
export const titles = async (cwd: string): Promise<string[]> => {
  const mock = await runLif(cwd, ['list', '--format', 'json']);
  return JSON.parse(mock.stdout.text).map((task: { title: string }) => task.title);
};

/**
 * Dates the database long before now. lif waits a moment before it stops for a second database when
 * the first was just written, because a relocation can be under way.
 */
export const age = (database: string): Promise<void> => utimes(database, 1, 1);

/**
 * A primary checkout with a board made before it was a repository, whose git directory is the
 * separate folder `store/.git`, where lif then ran in a linked worktree. Git did not lead it to the
 * checkout, so it has a second config, in `store/.lif/`, and a second database.
 */
export const secondDatabase = async () => {
  const { gitDirectory, linked, primary } = await separateGitDirectory();
  const outside = await temporaryDirectory();
  await runLif(outside, ['init', '--prefix', 'one']);
  await runLif(outside, ['add', 'In the checkout']);
  await rename(join(outside, '.lif'), join(primary, '.lif'));
  await runLif(linked, ['init', '--prefix', 'two']);
  await runLif(linked, ['add', 'In the worktree']);
  const beside = join(primary, '.lif', 'lif.db');
  const home = join(gitDirectory, 'lif', 'lif.db');
  await age(home);
  return { beside, gitDirectory, home, linked, primary };
};

/** A terminal to run lif on, wide enough that no message wraps, where `keys` answer its questions. */
export const onTerminal = (...keys: string[]) => ({ terminal: { columns: 2000, keys, rows: 24 } });

/** Rewrites the config of the board in `root`. */
export const editConfig = async (root: string, change: (text: string) => string): Promise<void> => {
  const file = join(root, '.lif', 'config.yaml');
  const text = await readFile(file, 'utf8');
  await writeFile(file, change(text));
};

/** The size of the header of the index of a log (`lif.db-shm`), with its second copy. */
const INDEX_HEADER_BYTES = 96;

/**
 * Runs `work`, which commits to the database at `file`, and then sets the index of the log back. The log
 * is then as a writer leaves it that is killed before SQLite counts its commit. Another connection must
 * have the database open.
 */
export const withoutCounting = async (file: string, work: () => void): Promise<void> => {
  const before = await readFile(`${file}-shm`);
  work();
  const index = await open(`${file}-shm`, 'r+');
  try {
    await index.write(before, 0, INDEX_HEADER_BYTES, 0);
  } finally {
    await index.close();
  }
};
