import { describe, expect, test } from 'bun:test';

import { assertAssembles, mockProcess } from '@loomcli/testing';

import Package from '../package.json';
import { lif } from './application';

describe('lif', () => {
  // Keep this test. A fault that only the assembled application reveals fails CI here
  // rather than on an operator's first run.
  test('assembles', () => {
    expect(() => assertAssembles(lif)).not.toThrow();
  });

  test('shows help when run with no arguments', async () => {
    const bare = mockProcess({ argv: [] });
    const asked = mockProcess({ argv: ['--help'] });

    await lif.run({ process: bare });
    await lif.run({ process: asked });

    expect(bare.stdout.text).toBe(asked.stdout.text);

    for (const name of [
      'init',
      'add',
      'show',
      'list',
      'edit',
      'move',
      'note',
      'tag',
      'untag',
      'depend',
      'undepend',
      'tags',
      'group',
      'tree',
      'direction',
      'guide',
      'doctor',
      'self-update',
    ]) {
      expect(bare.stdout.text).toContain(name);
    }

    expect(bare.exitCode).toBe(0);
  });

  test('prints the version of the package', async () => {
    const asked = mockProcess({ argv: ['--version'] });

    await lif.run({ process: asked });

    expect(asked.stdout.text).toBe(`lif v${Package.version}\n`);
    expect(asked.exitCode).toBe(0);
  });

  test('refuses to update a copy that is not a release', async () => {
    const asked = mockProcess({ argv: ['self-update'], release: { build: 'distributed' } });

    await lif.run({ process: asked });

    expect(asked.stderr.text).toContain('was not built as a release binary');
    expect(asked.exitCode).toBe(1);
  });
});
