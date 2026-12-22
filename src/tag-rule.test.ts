import { describe, expect, test } from 'bun:test';

import { isTag } from './tag-rule';

describe('the tag rule', () => {
  test.each(['bug', 'Bug', 'p1', 'needs-review', 'area:cli', 'überfällig', 'x'.repeat(64)])(
    'accepts %j',
    (text) => {
      expect(isTag(text)).toBe(true);
    },
  );

  test('counts characters, not UTF-16 units', () => {
    expect(isTag('𝒳'.repeat(64))).toBe(true);
    expect(isTag('𝒳'.repeat(65))).toBe(false);
  });

  test.each([
    '',
    'two words',
    'a\tb',
    'a,b',
    'a\nb',
    'a\u00A0b',
    '\u001B[8m',
    'a\u0000',
    'x'.repeat(65),
  ])('refuses %j', (text) => {
    expect(isTag(text)).toBe(false);
  });
});
