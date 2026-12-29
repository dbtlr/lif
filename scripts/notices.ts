import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import Package from '../package.json';

const ROOT = join(import.meta.dir, '..');

/** The file that holds the notices of the code compiled into lif. */
export const NOTICES = join(ROOT, 'THIRD_PARTY_NOTICES.txt');

const INTRODUCTION = `lif is under the MIT License in LICENSE. The lif binary also holds the code named
below, which stays under its own licenses.

\`bun run notices\` writes this file.
`;

const heading = (name: string): string => `${'='.repeat(80)}\n${name}\n${'='.repeat(80)}\n`;

/**
 * The folder and name of each package that the build puts into the program, in order. Two versions of
 * one package are in two folders.
 */
const bundledPackages = async (root: string): Promise<[folder: string, name: string][]> => {
  const { metafile } = await Bun.build({
    entrypoints: [join(root, 'src', 'main.ts')],
    metafile: true,
    root,
    target: 'bun',
  });
  if (metafile === undefined) {
    throw new Error('Bun did not say which files it bundled.');
  }
  const folders = new Map<string, string>();
  for (const { inputs } of Object.values(metafile.outputs)) {
    for (const file of Object.keys(inputs)) {
      const [folder, name] = /^.*node_modules\/((?:@[^/]+\/)?[^/]+)/u.exec(file) ?? [];
      if (folder !== undefined && name !== undefined) {
        // Bun names the files from the working directory.
        folders.set(resolve(folder), name);
      }
    }
  }
  return [...folders].toSorted(([a, one], [b, other]) =>
    (one === other ? a < b : one < other) ? -1 : 1,
  );
};

/** The license and notice files of the package in `folder`, with those it keeps in `licenses/`. */
const noticeFiles = async (folder: string): Promise<string[]> => {
  const entries = await readdir(folder);
  const own = entries.filter((entry) => /^(?:licen[cs]e|notice)(?:\.|$)/iu.test(entry)).toSorted();
  if (own.length === 0) {
    throw new Error(`${folder} has no license file. Add its license to the notices by hand.`);
  }
  const carried = entries.includes('licenses') ? await readdir(join(folder, 'licenses')) : [];
  return [...own, ...carried.toSorted().map((entry) => join('licenses', entry))];
};

const packageNotices = async (name: string, folder: string): Promise<string> => {
  const { version }: { version: string } = JSON.parse(
    await readFile(join(folder, 'package.json'), 'utf8'),
  );
  const files = await noticeFiles(folder);
  const texts = await Promise.all(
    files.map(async (file) => {
      const text = await readFile(join(folder, file), 'utf8');
      return `--- ${file} ---\n\n${text.trim()}\n`;
    }),
  );
  return [heading(`${name} ${version}`), ...texts].join('\n');
};

/** Bun's own license document. Its package has none, so the repository keeps it for each version. */
const bunNotices = async (): Promise<string> => {
  const version = Package.engines.bun;
  const file = join(import.meta.dir, 'notices', `bun-${version}.md`);
  const text = await readFile(file, 'utf8').catch((error: unknown) => {
    throw new Error(
      `${file} is missing. Save https://github.com/oven-sh/bun/blob/bun-v${version}/LICENSE.md there.`,
      { cause: error },
    );
  });
  return `${heading(`Bun ${version}`)}\n${text.trim()}\n`;
};

/** The notices of all the code that the build compiles into the program of the checkout at `root`. */
export const notices = async (root = ROOT): Promise<string> => {
  const packages = await bundledPackages(root);
  const sections = await Promise.all([
    ...packages.map(([folder, name]) => packageNotices(name, folder)),
    bunNotices(),
  ]);
  return [INTRODUCTION, ...sections].join('\n');
};

if (import.meta.main) {
  await writeFile(NOTICES, await notices());
}
