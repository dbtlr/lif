import { describe, expect, test } from 'bun:test';

import { formatId, parseId } from './id';

describe('a task ID', () => {
  test('is the prefix and the number, and reads back', () => {
    expect(formatId('lif', 12)).toBe('lif-12');
    expect(parseId('lif', formatId('lif', 12))).toBe(12);
  });

  test('may be written as the number alone', () => {
    expect(parseId('lif', '12')).toBe(12);
  });

  test.each([
    'app-12',
    'LIF-12',
    'lif12',
    'lif-',
    'lif-1a',
    'lif--1',
    '-1',
    '1.5',
    '',
    ' 1',
    '99999999999999999999',
  ])('refuses %j and shows the form of an ID on this board', (text) => {
    expect(() => parseId('lif', text)).toThrow('Write it as lif-12, or as 12.');
  });
});
