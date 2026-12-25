import { arrayBuffer } from 'node:stream/consumers';

import { FatalError } from '@loomcli/core';
import type { Host } from '@loomcli/core';

/** The body that `--body` names: the value itself, or all of stdin for `-`. */
export const bodyFrom = async (
  value: string,
  { stdin, terminal }: Pick<Host, 'stdin' | 'terminal'>,
): Promise<string> => {
  if (value !== '-') {
    return value;
  }
  if (terminal.stdin.isTTY) {
    throw new FatalError(
      '`--body -` reads the body from stdin, and stdin is a terminal. Pipe the body in, or give the text as the value of --body.',
    );
  }
  const bytes = await arrayBuffer(stdin);
  try {
    // `ignoreBOM` keeps a byte order mark, which the decoder would otherwise drop.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    // Decoding it anyway would store a replacement character for each byte that is not UTF-8.
    throw new FatalError(
      'The text on stdin is not valid UTF-8, so lif stored nothing. Convert it to UTF-8, then run the command again.',
    );
  }
};
