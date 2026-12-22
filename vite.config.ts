import { defineConfig } from 'vite-plus';

// Build output, lockfiles, generated sources, and agent folders, which neither tool reads.
const ignorePatterns = [
  'dist/**',
  'build/**',
  '.turbo/**',
  '.vite/**',
  'coverage/**',
  'node_modules',
  'pnpm-lock.yaml',
  'bun.lock',
  '**/*.gen.{js,ts}',
  '**/*.generated.{js,ts}',
  '.claude/**',
  '.codex/**',
  '.superpowers/**',
  'docs/superpowers/**',
];

export default defineConfig({
  fmt: {
    ignorePatterns: ['**/*.{md,mdx,markdown}', ...ignorePatterns],
    singleQuote: true,
    sortImports: { ignoreCase: true },
  },
  lint: {
    categories: {
      correctness: 'error',
      nursery: 'off',
      pedantic: 'off',
      perf: 'error',
      restriction: 'off',
      style: 'warn',
      suspicious: 'error',
    },
    ignorePatterns,
    jsPlugins: ['@loomcli/eslint-plugin'],
    options: { denyWarnings: true, typeAware: true, typeCheck: true },
    overrides: [
      {
        files: ['tests/**/*.ts', '**/*.test.ts', '**/*.spec.ts'],
        plugins: ['vitest'],
        // The vitest plugin also checks `bun:test` files. These are its rules that do not fit.
        rules: {
          'max-statements': 'off',
          'unicorn/max-nested-calls': 'off',
          'vitest/max-expects': 'off',
          'vitest/no-hooks': 'off',
          'vitest/no-importing-vitest-globals': 'off',
          'vitest/prefer-called-exactly-once-with': 'off',
          'vitest/prefer-called-once': 'off',
          'vitest/prefer-called-times': 'off',
          'vitest/prefer-called-with': 'off',
          'vitest/prefer-describe-function-title': 'off',
          'vitest/prefer-expect-assertions': 'off',
          'vitest/prefer-import-in-mock': 'off',
          'vitest/prefer-importing-vitest-globals': 'off',
          'vitest/prefer-lowercase-title': 'off',
          'vitest/prefer-strict-boolean-matchers': 'off',
          'vitest/prefer-strict-equal': 'off',
          'vitest/prefer-to-be': 'off',
          'vitest/prefer-to-be-falsy': 'off',
          'vitest/prefer-to-be-truthy': 'off',
          'vitest/prefer-todo': 'off',
          'vitest/require-hook': 'off',
          'vitest/require-mock-type-parameters': 'off',
          'vitest/require-top-level-describe': 'off',
        },
      },
    ],
    plugins: ['typescript', 'import', 'eslint', 'unicorn', 'oxc', 'promise', 'node'],
    rules: {
      '@loomcli/discarded-declaration': 'error',
      '@loomcli/host-bypass': 'error',
      '@loomcli/name-shape': 'error',
      '@loomcli/strict-configuration-schema': 'error',
      '@loomcli/undescribed': 'error',
      '@loomcli/unrooted-configuration': 'warn',
      'capitalized-comments': 'off',
      'func-style': 'off',
      'id-length': 'off',
      'import/exports-last': 'off',
      'import/group-exports': 'off',
      'import/no-named-export': 'off',
      // lif runs on Bun, so `node:` built-ins are expected.
      'import/no-nodejs-modules': 'off',
      'import/prefer-default-export': 'off',
      'init-declarations': 'off',
      'max-params': 'off',
      'max-statements': 'off',
      'no-continue': 'off',
      'no-duplicate-imports': ['warn', { allowSeparateTypeImports: true }],
      'no-magic-numbers': 'off',
      'no-ternary': 'off',
      'no-underscore-dangle': 'off',
      // A `style` rule that asks for one combined declaration per scope.
      'one-var': 'off',
      'prefer-destructuring': 'off',
      'prefer-named-capture-group': 'off',
      // The formatter sorts imports.
      'sort-imports': 'off',
      'typescript/consistent-type-definitions': ['warn', 'type'],
      'unicorn/catch-error-name': 'off',
      'unicorn/no-await-expression-member': 'off',
      'unicorn/no-null': 'off',
      'unicorn/numeric-separators-style': 'off',
      'unicorn/prefer-ternary': 'off',
    },
  },
  // The hook checks staged files and never fixes them. A file with both staged and unstaged
  // edits is rewritten while the hook runs and restored afterward; if the hook is killed in
  // between, the unstaged edits are in a patch under `.git/lint-staged/`.
  //
  // With the default backup stash and `--fix`, a commit could drop another worktree's stash
  // entry, erase a file saved while the hook ran, or commit a file that was never staged.
  staged: { '*': 'vp check --no-error-on-unmatched-pattern' },
});
