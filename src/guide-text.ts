/**
 * The text of the guide: Markdown rendered from the config and the project's direction. It is plain
 * text, safe to print once it is escaped for Loom's markup, and its length is the printed length.
 */
import type { Config, State } from './config';
import { parentLevel } from './group-rule';
import { plainLine } from './task';

/** The most a hook may print. Agents cut or replace longer hook output. */
export const HOOK_LIMIT = 8000;

// The width that gives the approved line breaks for the default config.
const WRAP_WIDTH = 78;

const CUT_NOTICE = 'The direction continues. Run `lif direction` to read all of it.';

/** Text from the config as part of one line, so that it cannot start a line of its own. */
const sentenceText = (text: string): string => plainLine(text.replaceAll(/\s+/g, ' '));

const code = (text: string): string => `\`${plainLine(text)}\``;

/** Fills lines up to the wrap width. A code span stays whole. */
const wrapped = (paragraph: string): string => {
  const words = paragraph.match(/(?:`[^`]*`|[^ `])+/g) ?? [];
  const lines: string[] = [];
  for (const word of words) {
    const line = lines.at(-1);
    if (line === undefined || line.length + 1 + word.length > WRAP_WIDTH) {
      lines.push(word);
    } else {
      lines[lines.length - 1] = `${line} ${word}`;
    }
  }
  return lines.join('\n');
};

/** The states of kind `active` that a state of kind `open` can move to, in file order. */
const startingStates = ({ moves, states }: Config): readonly State[] => {
  const targets = new Set(
    [...states.values()]
      .filter(({ kind }) => kind === 'open')
      .flatMap(({ name }) => moves.get(name) ?? []),
  );
  return [...states.values()].filter(({ kind, name }) => kind === 'active' && targets.has(name));
};

/** `a`, `a or b`, or `a, b, or c`. */
const either = (words: readonly string[]): string => {
  if (words.length < 3) {
    return words.join(' or ');
  }
  return `${words.slice(0, -1).join(', ')}, or ${words.at(-1)}`;
};

const opening = (config: Config): string => {
  const starting = startingStates(config).map(({ name }) => code(name));
  const sentences = [
    'This project tracks its work on a lif board.',
    'Run `lif next` to see what is ready.',
    ...(starting.length === 0 ? [] : [`Before you start a task, move it to ${either(starting)}.`]),
    'If the work has no task, add one with `lif add`.',
    'Record what the next reader needs with `lif note`.',
  ];
  return `# This project's task board\n\n${wrapped(sentences.join(' '))}`;
};

const stateLine = ({ moves }: Config, { kind, means, name }: State): string => {
  const targets = (moves.get(name) ?? []).map((target) => code(target));
  const allowed = targets.length === 0 ? 'No moves.' : `Moves to ${targets.join(', ')}.`;
  return `- ${code(name)} (${kind}): ${sentenceText(means)} ${allowed}`;
};

const statesSection = (config: Config): string => {
  const states = [...config.states.values()];
  const dependencyRule = states.some(({ kind }) => kind === 'active')
    ? ['lif also refuses to start a task while a task it waits on is not done.']
    : [];
  return [
    '## States',
    `A new task starts in ${code(config.initial)}. lif refuses a move that is not listed here.`,
    states.map((state) => stateLine(config, state)).join('\n'),
    ...dependencyRule,
    'A task in a state that is not listed here can move to any state.',
  ].join('\n\n');
};

const meaningList = (words: Iterable<{ readonly name: string; readonly means: string }>): string =>
  [...words].map(({ means, name }) => `- ${code(name)}: ${sentenceText(means)}`).join('\n');

/** Which level each level but the outermost goes under, one sentence for each. */
const nestingRule = (config: Config): string[] => {
  const sentences = config.levels.flatMap(({ name }) => {
    const parent = parentLevel(config, name);
    return parent === null
      ? []
      : [`Every ${code(name)} goes under a group of level ${code(parent)}.`];
  });
  return sentences.length === 0 ? [] : [wrapped(sentences.join(' '))];
};

const groupsSection = (config: Config): string[] =>
  config.levels.length === 0
    ? []
    : [
        '## Groups',
        meaningList(config.levels),
        ...nestingRule(config),
        "Before you start a task in a group, read the group's direction with\n`lif group show`.",
      ];

const tagsSection = ({ tags }: Config): string[] =>
  tags.size === 0
    ? []
    : [`## Tags\n\n${meaningList(tags.values())}\n\nYou can use other tags too.`];

/**
 * The state that the example move goes to: the first move from a state that starts work, or else the
 * first move from any state. There is none when the config allows no move.
 */
const exampleTarget = (config: Config): string | undefined =>
  [...startingStates(config), ...config.states.values()].flatMap(
    ({ name }) => config.moves.get(name) ?? [],
  )[0];

const commandsSection = (config: Config): string => {
  const target = exampleTarget(config);
  const move =
    target === undefined
      ? []
      : [`- \`lif move 12 ${plainLine(target)} --note "What changed"\`: a move, with a note`];
  return [
    '## Commands\n',
    '- `lif show 12`: a task, what it waits on, and its log',
    '- `lif add "Title" --body "Details"`: a new task',
    ...move,
    '- `lif note 12 "Text"`: a note alone',
    '- `lif depend 12 9`: make task 12 wait on task 9',
    '- `lif tree`: unfinished groups and their unfinished tasks',
    '- `lif --help`: everything else',
  ].join('\n');
};

/** Every part of the guide but the direction. */
const rulesText = (config: Config): string =>
  `${[
    opening(config),
    statesSection(config),
    ...groupsSection(config),
    ...tagsSection(config),
    commandsSection(config),
  ].join('\n\n')}\n`;

/** The direction's own lines, without the empty ones around it. */
const directionText = (direction: string | null): string =>
  (direction ?? '')
    .split(/\r\n|[\n\r]/)
    .map((line) => plainLine(line))
    .join('\n')
    .replace(/^(?:\s*\n)+/, '')
    .trimEnd();

const directionSection = (body: string): string => `\n## Direction\n\n${body}\n`;

/** The whole guide. A section with nothing in it is left out. */
export const guideText = (config: Config, direction: string | null): string => {
  const text = directionText(direction);
  return `${rulesText(config)}${text === '' ? '' : directionSection(text)}`;
};

/**
 * At most `length` code units from the start of `text`, ending at a line or word boundary unless
 * that would give up more than half. A surrogate pair stays whole.
 */
const startOf = (text: string, length: number): string => {
  if (length <= 0) {
    return '';
  }
  const boundary = text.slice(0, length + 1).search(/\s\S*$/);
  const end = boundary >= length / 2 ? boundary : length;
  return text
    .slice(0, end)
    .replace(/[\uD800-\uDBFF]$/, '')
    .trimEnd();
};

export type HookGuide = {
  readonly text: string;
  /** Whether the direction is shortened to stay within the limit. */
  readonly isShortened: boolean;
  /** Whether the rules alone pass the limit. They are printed whole all the same. */
  readonly rulesPassLimit: boolean;
};

/**
 * The guide as the hook prints it: within `HOOK_LIMIT` by shortening the direction only. Rules that
 * leave no room for the notice still get it, so a missing direction is never silent.
 */
export const hookGuide = (config: Config, direction: string | null): HookGuide => {
  const rules = rulesText(config);
  const rulesPassLimit = rules.length > HOOK_LIMIT;
  const whole = guideText(config, direction);
  if (whole.length <= HOOK_LIMIT || whole === rules) {
    return { isShortened: false, rulesPassLimit, text: whole };
  }
  const around = directionSection(`\n\n${CUT_NOTICE}`).length;
  const start = startOf(directionText(direction), HOOK_LIMIT - rules.length - around);
  const body = start === '' ? CUT_NOTICE : `${start}\n\n${CUT_NOTICE}`;
  return { isShortened: true, rulesPassLimit, text: `${rules}${directionSection(body)}` };
};
