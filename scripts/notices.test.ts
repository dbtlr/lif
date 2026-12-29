import { expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { temporaryDirectory } from '../src/testing';
import { NOTICES, notices } from './notices';

const ROOT = join(import.meta.dir, '..');

test('the committed notices cover exactly the code that is compiled into lif', async () => {
  // When this fails, `bun run notices` writes the file again.
  expect(await readFile(NOTICES, 'utf8')).toBe(await notices());
});

test('the notices hold the license of each package and every notice it carries', async () => {
  const text = await notices();
  const carried = await Promise.all(
    [
      'node_modules/@loomcli/core/NOTICE',
      'node_modules/@loomcli/core/licenses/unicode-LICENSE.txt',
      'node_modules/@loomcli/plugins/licenses/cobra-LICENSE.txt',
      'node_modules/valibot/LICENSE.md',
      'node_modules/yaml/LICENSE',
    ].map((file) => readFile(join(ROOT, file), 'utf8')),
  );

  for (const notice of carried) {
    expect(text).toContain(notice.trim());
  }

  expect(text).toContain('Bun itself is MIT-licensed.');
});

test('the notices list each version of a package that is compiled in twice', async () => {
  const root = await temporaryDirectory();
  const addPackage = async (folder: string, version: string, code: string) => {
    await mkdir(join(root, folder), { recursive: true });
    await writeFile(
      join(root, folder, 'package.json'),
      JSON.stringify({ main: 'index.js', version }),
    );
    await writeFile(join(root, folder, 'index.js'), code);
    await writeFile(join(root, folder, 'LICENSE'), `The license of ${folder}`);
  };
  await addPackage('node_modules/twice', '1.0.0', 'export const one = "one";');
  await addPackage('node_modules/outer', '3.0.0', 'export { two } from "twice";');
  await addPackage('node_modules/outer/node_modules/twice', '2.0.0', 'export const two = "two";');
  await mkdir(join(root, 'src'));
  await writeFile(
    join(root, 'src', 'main.ts'),
    'import { two } from "outer"; import { one } from "twice"; console.log(one, two);',
  );

  const text = await notices(root);

  expect(text.match(/^(?:outer|twice) .*$/gm)).toEqual([
    'outer 3.0.0',
    'twice 2.0.0',
    'twice 1.0.0',
  ]);
  expect(text).toContain('The license of node_modules/twice\n');
  expect(text).toContain('The license of node_modules/outer/node_modules/twice\n');
});
