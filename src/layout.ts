/** What text views share to line their columns up, and to cut a text down to one line. */
import { escapeControlCharacters } from '@loomcli/core';

/** The columns a line of text takes, as `printedLine` shows it and before any style. */
export const widthOf = (text: string): number =>
  Bun.stringWidth(escapeControlCharacters(text.replaceAll('\t', '  ')));

export const widest = (texts: readonly string[]): number =>
  texts.reduce((width, text) => Math.max(width, widthOf(text)), 0);

/** The spaces that take `text` to `width` columns. */
export const padding = (text: string, width: number): string =>
  ' '.repeat(Math.max(0, width - widthOf(text)));

/** The first line of a text that has something in it, or `undefined` when none does. */
export const firstLineOf = (text: string): string | undefined =>
  text.split(/\r\n|[\n\r]/).find((line) => line.trim() !== '');
