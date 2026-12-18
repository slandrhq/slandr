// ESLint (0.9.1): the rules CONTRIBUTING.md promises, over every package.
// Type-aware rules are left out so `pnpm lint` stays quick; `pnpm typecheck`
// covers types.
import { existsSync, readFileSync } from 'node:fs'
import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import globals from 'globals'

// A checkout's own folders that aren't Slandr's code, from the optional .private-paths beside this file (one a line;
// one marked "linted" is code held to these rules, so it is read)
const own = new URL('.private-paths', import.meta.url)
const ownFolders = !existsSync(own) ? [] : readFileSync(own, 'utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter(([l, flag]) => l && !l.startsWith('#') && flag !== 'linted').map(([l]) => `${l.replace(/\/$/, '')}/**`)

export default tseslint.config(
  {
    ignores: ['**/dist/**', '.semgrep/**', '**/node_modules/**', 'apps/server/src/db/migrations/**', 'apps/client/public/**', 'apps/client/dev-dist/**', 'docs/.vitepress/cache/**', ...ownFolders, 'apps/server/test/integration/screenshots/**',
      // Test fixtures are pictures, videos and archives, never code (0.9.19: MPEG-TS videos are .mts)
      'apps/server/test/integration/fixtures/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // An unused argument or variable is a mistake, unless named _something.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }],
    },
  },
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      // Explained by `unknown` and type guards (CONTRIBUTING.md).
      '@typescript-eslint/no-explicit-any': 'error',
      // `while (true)` loops and `!` assertions are idiomatic here.
      'no-constant-condition': ['error', { checkLoops: false }],
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  {
    files: ['apps/client/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    languageOptions: { globals: globals.browser },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // The React Compiler's rules (v7) want a different shape of component
      // than this app has (state set in effects after loads, refs read while
      // rendering). Off until the app is written for the compiler.
      'react-hooks/set-state-in-effect': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/purity': 'off',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
  {
    files: ['apps/server/**/*.ts', 'packages/**/*.ts'],
    languageOptions: { globals: globals.node },
  },
  {
    // The suites, scripts and configs: plain JavaScript for Node.
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
    rules: { 'no-empty': ['error', { allowEmptyCatch: true }] },
  },
)
