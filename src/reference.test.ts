import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { lif } from './application';

const REFERENCE = join(import.meta.dir, '..', 'docs', 'reference', 'commands.md');

/** The options that many commands share, which the reference explains once for all of them. */
const SHARED = new Set(['format', 'fields']);

type Command = ReturnType<typeof lif.inspect>['root'];

/** The long spellings that help shows for `options`. */
const spellings = (options: Command['options']): string[] =>
  options
    .filter(({ hidden }) => !hidden)
    .flatMap((option) => [option.long, 'negative' in option ? option.negative : null])
    .filter((spelling) => spelling !== null);

/** `command` and every command under it, without the hidden ones. */
const visible = (command: Command): Command[] =>
  command.hidden ? [] : [command, ...command.children.flatMap(visible)];

/** Whether `text` holds `word` and not merely a longer word that starts with it. */
const holds = (text: string, word: string): boolean =>
  new RegExp(`${word}(?![\\w-])`, 'u').test(text);

test('each section of the command reference names the commands and options that help shows for it', async () => {
  const reference = await readFile(REFERENCE, 'utf8');
  const sections = reference.split(/^## /mu).map((section) => {
    const [heading = '', ...body] = section.split('\n');
    return { body: body.join('\n'), names: heading.split(/,? and |, /u) };
  });
  const { globals, root } = lif.inspect();

  const missing = root.children.flatMap(visible).flatMap(({ options, path }) => {
    const section = sections.find(({ names }) => names.includes(path[0] ?? ''));
    const own = options.filter(({ name }) => !SHARED.has(name));
    return [`lif ${path.join(' ')}`, ...spellings(own)]
      .filter((word) => !holds(section?.body ?? '', word))
      .map((word) => `${path.join(' ')}: ${word}`);
  });
  const missingEverywhere = [
    ...[...SHARED].map((name) => `--${name}`),
    ...spellings(globals),
  ].filter((word) => !holds(reference, word));

  expect([...missing, ...missingEverywhere]).toEqual([]);
});
