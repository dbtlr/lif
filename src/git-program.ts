/**
 * Which `git` lif runs. A project can put its own on the `PATH`, as `node_modules/.bin` does, and lif
 * runs on its own when an agent session starts, so it takes none that the project supplies.
 */
import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { access, lstat, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';

import type { Host } from '@loomcli/core';

import { isDirectory, isFile, isTaken } from './files';

/** More links than a path has that the system could follow. It ends a loop made since then. */
const MOST_LINKS = 40;

/** Where to look when there is no `PATH`. */
const SYSTEM_PATH = '/usr/bin:/bin';

/** The nearest folder at or above `folder` that holds something, if there is one. */
export type FolderAbove = (folder: string) => Promise<string | undefined>;

/** The nearest folder at or above `folder` that holds `.git`. */
const holdingGit: FolderAbove = async (folder) => {
  if (await isTaken(join(folder, '.git'))) {
    return folder;
  }
  const parent = dirname(folder);
  return parent === folder ? undefined : holdingGit(parent);
};

/** The text of a regular file, without the line break that ends it. */
const textOf = async (file: string): Promise<string | undefined> => {
  // Reading a named pipe would wait for a writer.
  if (!(await isFile(file))) {
    return undefined;
  }
  try {
    const text = await readFile(file, 'utf8');
    return text.replace(/\n$/, '');
  } catch {
    return undefined;
  }
};

/**
 * The primary checkout, when `folder` is a linked worktree. It is read from the files that git keeps,
 * and only for a git directory in the usual place, because nothing here can ask git.
 */
const primaryCheckoutOf = async (folder: string): Promise<string | undefined> => {
  const link = await textOf(join(folder, '.git'));
  if (link?.startsWith('gitdir: ') !== true) {
    return undefined;
  }
  const own = resolve(folder, link.slice('gitdir: '.length));
  const common = await textOf(join(own, 'commondir'));
  const shared = common === undefined ? own : resolve(own, common);
  return basename(shared) === '.git' && (await isDirectory(shared)) ? dirname(shared) : undefined;
};

const realHome = async (home: string | undefined): Promise<string> => {
  try {
    return await realpath(home ?? '/');
  } catch {
    return '/';
  }
};

/**
 * The folders of the project that the working directory is in, found without git. The home folder is
 * the person's own, and so is any folder above it, so neither is ever a project.
 */
const projectFolders = async (
  { cwd, env }: Pick<Host, 'cwd' | 'env'>,
  boardAbove: FolderAbove,
): Promise<string[]> => {
  const folder = await realpath(cwd);
  const home = await realHome(env.HOME);
  const isPersonal = (path: string) => `${home}/`.startsWith(path === '/' ? path : `${path}/`);
  const found = [await holdingGit(folder), await boardAbove(folder), folder];
  const top = found.find((path) => path !== undefined && !isPersonal(path));
  if (top === undefined) {
    return [];
  }
  const primary = await primaryCheckoutOf(top);
  return primary === undefined || isPersonal(primary) ? [top] : [top, primary];
};

/**
 * Whether the way from `reached` along `ahead` goes into a folder of `project`, one link at a time,
 * because the project decides where a link of its own leads. Folders are compared as files, so no
 * other spelling of one passes. Rejects when the way leads nowhere.
 */
const passesThrough = async (
  project: readonly BigIntStats[],
  reached: string,
  [step, ...ahead]: readonly string[],
  links = 0,
): Promise<boolean> => {
  if (step === undefined) {
    return false;
  }
  const next = join(reached, step);
  const found = await lstat(next, { bigint: true });
  if (project.some(({ dev, ino }) => dev === found.dev && ino === found.ino)) {
    return true;
  }
  if (!found.isSymbolicLink()) {
    return passesThrough(project, next, ahead, links);
  }
  if (links === MOST_LINKS) {
    throw new Error(`Too many links at ${next}`);
  }
  const target = await readlink(next);
  const from = isAbsolute(target) ? parse(target).root : reached;
  return passesThrough(project, from, [...target.split(sep), ...ahead], links + 1);
};

/** Whether `file` is a program that can be run, and that the project has no say in. */
const isTrusted = async (file: string, project: readonly BigIntStats[]): Promise<boolean> => {
  try {
    const found = await stat(file);
    if (!found.isFile()) {
      return false;
    }
    await access(file, constants.X_OK);
    return !(await passesThrough(project, parse(file).root, file.split(sep)));
  } catch {
    return false;
  }
};

const firstTrusted = async (
  [file, ...others]: readonly string[],
  project: readonly BigIntStats[],
): Promise<string | undefined> => {
  if (file === undefined || (await isTrusted(file, project))) {
    return file;
  }
  return firstTrusted(others, project);
};

const lookUp = async (
  host: Pick<Host, 'cwd' | 'env'>,
  boardAbove: FolderAbove,
): Promise<string | undefined> => {
  // A relative entry, and an empty one, would be read from the working directory.
  const entries = (host.env.PATH ?? SYSTEM_PATH).split(':').filter((folder) => isAbsolute(folder));
  // Not `join`, which drops a `..` that the system would follow from where a link leads.
  const files = entries.map((entry) => `${entry}/git`);
  const folders = await projectFolders(host, boardAbove);
  return firstTrusted(
    files,
    await Promise.all(folders.map((folder) => stat(folder, { bigint: true }))),
  );
};

const lookedUp = new WeakMap<object, Promise<string | undefined>>();

/**
 * The absolute path of the first `git` on the `PATH` that is not the project's, or `undefined` when
 * there is none. `boardAbove` finds the project outside git. The path is looked up once for each
 * host, which lasts as long as its run.
 */
export const findGit = (
  host: Pick<Host, 'cwd' | 'env'>,
  boardAbove: FolderAbove = () => Promise.resolve(undefined),
): Promise<string | undefined> => {
  const found = lookedUp.get(host) ?? lookUp(host, boardAbove);
  lookedUp.set(host, found);
  return found;
};
