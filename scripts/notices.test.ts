import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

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
