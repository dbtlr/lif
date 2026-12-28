import { describe, expect, test } from 'bun:test';

import { isolatedProgram } from './program';

describe('the words that start lif again', () => {
  const isolated = [
    '/opt/bun',
    '--no-env-file',
    '--config=/dev/null',
    '--tsconfig-override=/dev/null',
    '/srv/lif/main.js',
  ];

  test.each([
    ['a run from source', ['/opt/bun', '/srv/lif/main.js']],
    [
      "a bundle, which holds Loom's own options",
      ['/opt/bun', '--no-env-file', '--config=/dev/null', '/srv/lif/main.js'],
    ],
  ])('hold each option once for %s', (_, program) => {
    expect(isolatedProgram(program)).toEqual(isolated);
  });

  test('are the binary alone when lif is compiled', () => {
    expect(isolatedProgram(['/usr/local/bin/lif'])).toEqual(['/usr/local/bin/lif']);
  });
});
