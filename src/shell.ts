/** `word` as a POSIX shell reads it back whole, for a command that a message tells the person to run. */
export const shellWord = (word: string): string =>
  /^[\w./@%+=:,-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;
